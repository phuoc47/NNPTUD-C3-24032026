const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

const Role = require('../models/Role');
const User = require('../models/User');
const { assertMailtrapConfigured, sendNewUserPasswordEmail } = require('./mailtrapService');

const passwordChars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function normalizeUsername(username) {
  return String(username || '').trim();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function makeError(message, status) {
  const error = new Error(message);
  error.status = status || 400;
  return error;
}

function generatePassword(length) {
  let password = '';
  const passwordLength = length || 16;

  for (let i = 0; i < passwordLength; i += 1) {
    const randomIndex = crypto.randomInt(0, passwordChars.length);
    password += passwordChars[randomIndex];
  }

  return password;
}

function getImportFilePath(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    throw makeError('filePath is required');
  }

  const fullPath = path.resolve(filePath.trim());
  if (!fs.existsSync(fullPath)) {
    throw makeError(`Import file not found: ${fullPath}`, 404);
  }

  return fullPath;
}

function readExcelRows(filePath) {
  const workbook = XLSX.readFile(filePath);
  const firstSheetName = workbook.SheetNames[0];

  if (!firstSheetName) {
    throw makeError('Workbook does not contain any sheet');
  }

  const worksheet = workbook.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: '',
    blankrows: false,
    raw: false,
  });

  if (rows.length === 0) {
    throw makeError('Workbook is empty');
  }

  const headers = rows[0].map((item) => String(item || '').trim().toLowerCase());
  const usernameIndex = headers.indexOf('username');
  const emailIndex = headers.indexOf('email');

  if (usernameIndex === -1) {
    throw makeError('Workbook is missing required column: username');
  }

  if (emailIndex === -1) {
    throw makeError('Workbook is missing required column: email');
  }

  return rows.slice(1).map((row, index) => {
    return {
      rowNumber: index + 2,
      username: normalizeUsername(row[usernameIndex]),
      email: normalizeEmail(row[emailIndex]),
    };
  });
}

async function getUserRole() {
  let role = await Role.findOne({
    name: { $regex: /^user$/i },
  });

  if (!role) {
    role = await Role.create({
      name: 'user',
      description: 'Default user role for imported users',
    });
  }

  return role;
}

async function importUsersFromFile(filePath) {
  const fullPath = getImportFilePath(filePath);
  const excelRows = readExcelRows(fullPath);
  const skipped = [];
  const created = [];
  const validRows = [];
  const usernameMap = new Map();
  const emailMap = new Map();

  for (const row of excelRows) {
    if (!row.username && !row.email) {
      continue;
    }

    if (!row.username || !row.email) {
      skipped.push({
        rowNumber: row.rowNumber,
        username: row.username,
        email: row.email,
        reason: 'username and email are required',
      });
      continue;
    }

    if (!isValidEmail(row.email)) {
      skipped.push({
        rowNumber: row.rowNumber,
        username: row.username,
        email: row.email,
        reason: 'email is invalid',
      });
      continue;
    }

    if (usernameMap.has(row.username)) {
      skipped.push({
        rowNumber: row.rowNumber,
        username: row.username,
        email: row.email,
        reason: `username is duplicated in the import file (first seen at row ${usernameMap.get(row.username)})`,
      });
      continue;
    }

    if (emailMap.has(row.email)) {
      skipped.push({
        rowNumber: row.rowNumber,
        username: row.username,
        email: row.email,
        reason: `email is duplicated in the import file (first seen at row ${emailMap.get(row.email)})`,
      });
      continue;
    }

    usernameMap.set(row.username, row.rowNumber);
    emailMap.set(row.email, row.rowNumber);
    validRows.push(row);
  }

  if (validRows.length === 0) {
    return {
      filePath: fullPath,
      summary: {
        totalRows: excelRows.length,
        importedCount: 0,
        skippedCount: skipped.length,
        emailFailedCount: 0,
      },
      created,
      skipped,
    };
  }

  const role = await getUserRole();
  const oldUsers = await User.find({
    $or: [
      { username: { $in: validRows.map((item) => item.username) } },
      { email: { $in: validRows.map((item) => item.email) } },
    ],
  }).select('username email');

  const oldUsernameSet = new Set(oldUsers.map((item) => normalizeUsername(item.username)));
  const oldEmailSet = new Set(oldUsers.map((item) => normalizeEmail(item.email)));
  const rowsCanImport = [];

  for (const row of validRows) {
    const usernameExists = oldUsernameSet.has(row.username);
    const emailExists = oldEmailSet.has(row.email);

    if (usernameExists || emailExists) {
      let reason = 'email already exists';

      if (usernameExists && emailExists) {
        reason = 'username and email already exist';
      } else if (usernameExists) {
        reason = 'username already exists';
      }

      skipped.push({
        rowNumber: row.rowNumber,
        username: row.username,
        email: row.email,
        reason,
      });
      continue;
    }

    rowsCanImport.push(row);
  }

  if (rowsCanImport.length === 0) {
    return {
      filePath: fullPath,
      summary: {
        totalRows: excelRows.length,
        importedCount: 0,
        skippedCount: skipped.length,
        emailFailedCount: 0,
      },
      created,
      skipped,
    };
  }

  assertMailtrapConfigured();

  for (const row of rowsCanImport) {
    const password = generatePassword();
    let user;

    try {
      user = await User.create({
        username: row.username,
        email: row.email,
        password,
        role: role._id,
        status: true,
      });
    } catch (error) {
      skipped.push({
        rowNumber: row.rowNumber,
        username: row.username,
        email: row.email,
        reason:
          error.code === 11000
            ? 'username or email already exists'
            : error.message || 'failed to create user',
      });
      continue;
    }

    let emailSent = true;
    let emailError = null;

    try {
      await sendNewUserPasswordEmail({
        email: row.email,
        username: row.username,
        password,
      });
    } catch (error) {
      emailSent = false;
      emailError = error.message;
    }

    created.push({
      rowNumber: row.rowNumber,
      id: user._id,
      username: user.username,
      email: user.email,
      role: role.name,
      emailSent,
      emailError,
      generatedPassword: emailSent ? undefined : password,
    });
  }

  return {
    filePath: fullPath,
    summary: {
      totalRows: excelRows.length,
      importedCount: created.length,
      skippedCount: skipped.length,
      emailFailedCount: created.filter((item) => !item.emailSent).length,
    },
    created,
    skipped,
  };
}

module.exports = { importUsersFromFile };
