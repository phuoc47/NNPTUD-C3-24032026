const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

const Role = require('../models/Role');
const User = require('../models/User');
const { assertMailtrapConfigured, sendNewUserPasswordEmail } = require('./mailtrapService');

const REQUIRED_HEADERS = new Set(['username', 'email']);
const PASSWORD_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function normalizeUsername(username) {
  return String(username || '').trim();
}

function normalizeHeader(value) {
  return String(value || '').trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function createImportError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function generateRandomPassword(length = 16) {
  let password = '';

  for (let index = 0; index < length; index += 1) {
    password += PASSWORD_CHARSET[crypto.randomInt(0, PASSWORD_CHARSET.length)];
  }

  return password;
}

function resolveImportFilePath(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    throw createImportError('filePath is required');
  }

  const resolvedPath = path.resolve(filePath.trim());
  if (!fs.existsSync(resolvedPath)) {
    throw createImportError(`Import file not found: ${resolvedPath}`, 404);
  }

  return resolvedPath;
}

function readUsersFromWorkbook(filePath) {
  const workbook = XLSX.readFile(filePath);
  const firstSheetName = workbook.SheetNames[0];

  if (!firstSheetName) {
    throw createImportError('Workbook does not contain any sheet');
  }

  const worksheet = workbook.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: '',
    blankrows: false,
    raw: false,
  });

  if (rows.length === 0) {
    throw createImportError('Workbook is empty');
  }

  const headerRow = rows[0].map(normalizeHeader);
  for (const requiredHeader of REQUIRED_HEADERS) {
    if (!headerRow.includes(requiredHeader)) {
      throw createImportError(`Workbook is missing required column: ${requiredHeader}`);
    }
  }

  const usernameIndex = headerRow.indexOf('username');
  const emailIndex = headerRow.indexOf('email');

  return rows.slice(1).map((row, index) => ({
    rowNumber: index + 2,
    username: normalizeUsername(row[usernameIndex]),
    email: normalizeEmail(row[emailIndex]),
  }));
}

async function findOrCreateUserRole() {
  const existingRole = await Role.findOne({
    name: { $regex: /^user$/i },
  });

  if (existingRole) {
    return existingRole;
  }

  return Role.create({
    name: 'user',
    description: 'Default user role for imported users',
  });
}

function buildDuplicateMessage(type, firstRowNumber) {
  return `${type} is duplicated in the import file (first seen at row ${firstRowNumber})`;
}

function buildExistingConflictMessage({ usernameExists, emailExists }) {
  if (usernameExists && emailExists) {
    return 'username and email already exist';
  }

  if (usernameExists) {
    return 'username already exists';
  }

  return 'email already exists';
}

async function importUsersFromFile(filePath) {
  const resolvedPath = resolveImportFilePath(filePath);
  const rawRows = readUsersFromWorkbook(resolvedPath);
  const usernameRows = new Map();
  const emailRows = new Map();
  const validRows = [];
  const skipped = [];
  const created = [];

  for (const row of rawRows) {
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

    if (usernameRows.has(row.username)) {
      skipped.push({
        rowNumber: row.rowNumber,
        username: row.username,
        email: row.email,
        reason: buildDuplicateMessage('username', usernameRows.get(row.username)),
      });
      continue;
    }

    if (emailRows.has(row.email)) {
      skipped.push({
        rowNumber: row.rowNumber,
        username: row.username,
        email: row.email,
        reason: buildDuplicateMessage('email', emailRows.get(row.email)),
      });
      continue;
    }

    usernameRows.set(row.username, row.rowNumber);
    emailRows.set(row.email, row.rowNumber);
    validRows.push(row);
  }

  if (validRows.length === 0) {
    return {
      filePath: resolvedPath,
      summary: {
        totalRows: rawRows.length,
        importedCount: 0,
        skippedCount: skipped.length,
        emailFailedCount: 0,
      },
      created,
      skipped,
    };
  }

  assertMailtrapConfigured();

  const userRole = await findOrCreateUserRole();
  const usernames = validRows.map((row) => row.username);
  const emails = validRows.map((row) => row.email);
  const existingUsers = await User.find({
    $or: [{ username: { $in: usernames } }, { email: { $in: emails } }],
  }).select('username email');

  const existingUsernameSet = new Set(
    existingUsers.map((user) => normalizeUsername(user.username))
  );
  const existingEmailSet = new Set(existingUsers.map((user) => normalizeEmail(user.email)));

  for (const row of validRows) {
    const usernameExists = existingUsernameSet.has(row.username);
    const emailExists = existingEmailSet.has(row.email);

    if (usernameExists || emailExists) {
      skipped.push({
        rowNumber: row.rowNumber,
        username: row.username,
        email: row.email,
        reason: buildExistingConflictMessage({ usernameExists, emailExists }),
      });
      continue;
    }

    const password = generateRandomPassword();
    let user;

    try {
      user = await User.create({
        username: row.username,
        email: row.email,
        password,
        role: userRole._id,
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
      role: userRole.name,
      emailSent,
      emailError,
      generatedPassword: emailSent ? undefined : password,
    });

    existingUsernameSet.add(row.username);
    existingEmailSet.add(row.email);
  }

  return {
    filePath: resolvedPath,
    summary: {
      totalRows: rawRows.length,
      importedCount: created.length,
      skippedCount: skipped.length,
      emailFailedCount: created.filter((item) => !item.emailSent).length,
    },
    created,
    skipped,
  };
}

module.exports = {
  importUsersFromFile,
};
