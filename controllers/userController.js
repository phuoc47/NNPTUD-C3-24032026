const mongoose = require('mongoose');
const Role = require('../models/Role');
const User = require('../models/User');
const { importUsersFromFile } = require('../services/userImportService');

const allowedFields = [
  'username',
  'password',
  'email',
  'fullName',
  'avatarUrl',
  'status',
  'role',
  'loginCount',
];

function isValidObjectId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

function getUnknownFields(body) {
  return Object.keys(body || {}).filter((key) => !allowedFields.includes(key));
}

function normalizeUserData(data) {
  const result = { ...data };

  if (result.email !== undefined) {
    result.email = String(result.email).trim().toLowerCase();
  }

  if (result.username !== undefined) {
    result.username = String(result.username).trim();
  }

  if (result.deleted !== undefined) {
    delete result.deleted;
  }

  return result;
}

async function checkRole(roleId) {
  if (roleId === undefined || roleId === null) {
    return;
  }

  if (!isValidObjectId(roleId)) {
    const error = new Error('Invalid role id');
    error.status = 400;
    throw error;
  }

  const role = await Role.findById(roleId);
  if (!role) {
    const error = new Error('Role not found');
    error.status = 404;
    throw error;
  }
}

async function updateStatus(req, res, next, status) {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const username = String(req.body.username || '').trim();

    if (!email || !username) {
      return res.status(400).json({ message: 'email and username are required' });
    }

    const user = await User.findOneAndUpdate(
      {
        email,
        username,
        deleted: false,
      },
      { status },
      { new: true, runValidators: true }
    ).populate('role');

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    return res.status(200).json({ data: user });
  } catch (error) {
    return next(error);
  }
}

exports.createUser = async function createUser(req, res, next) {
  try {
    const unknownFields = getUnknownFields(req.body);
    if (unknownFields.length > 0) {
      return res.status(400).json({
        message: 'Unknown field(s) in request body',
        details: { unknownFields },
      });
    }

    const payload = normalizeUserData(req.body);

    await checkRole(payload.role);

    const newUser = await User.create(payload);
    const user = await User.findById(newUser._id).populate('role');

    return res.status(201).json({ data: user });
  } catch (error) {
    return next(error);
  }
};

exports.getAllUsers = async function getAllUsers(req, res, next) {
  try {
    const users = await User.find({ deleted: false })
      .populate('role')
      .sort({ createdAt: -1 });

    return res.status(200).json({ data: users });
  } catch (error) {
    return next(error);
  }
};

exports.getUserById = async function getUserById(req, res, next) {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ message: 'Invalid user id' });
    }

    const user = await User.findOne({
      _id: id,
      deleted: false,
    }).populate('role');

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    return res.status(200).json({ data: user });
  } catch (error) {
    return next(error);
  }
};

exports.updateUser = async function updateUser(req, res, next) {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ message: 'Invalid user id' });
    }

    const unknownFields = getUnknownFields(req.body);
    if (unknownFields.length > 0) {
      return res.status(400).json({
        message: 'Unknown field(s) in request body',
        details: { unknownFields },
      });
    }

    const updates = normalizeUserData(req.body);

    await checkRole(updates.role);

    const user = await User.findOneAndUpdate(
      { _id: id, deleted: false },
      updates,
      { new: true, runValidators: true }
    ).populate('role');

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    return res.status(200).json({ data: user });
  } catch (error) {
    return next(error);
  }
};

exports.softDeleteUser = async function softDeleteUser(req, res, next) {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ message: 'Invalid user id' });
    }

    const user = await User.findOneAndUpdate(
      { _id: id, deleted: false },
      { deleted: true },
      { new: true, runValidators: true }
    ).populate('role');

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    return res.status(200).json({
      message: 'User deleted successfully',
      data: user,
    });
  } catch (error) {
    return next(error);
  }
};

exports.enableUser = async function enableUser(req, res, next) {
  return updateStatus(req, res, next, true);
};

exports.disableUser = async function disableUser(req, res, next) {
  return updateStatus(req, res, next, false);
};

exports.importUsers = async function importUsers(req, res, next) {
  try {
    const result = await importUsersFromFile(req.body.filePath);

    return res.status(200).json({
      message: 'Users import completed',
      data: result,
    });
  } catch (error) {
    return next(error);
  }
};
