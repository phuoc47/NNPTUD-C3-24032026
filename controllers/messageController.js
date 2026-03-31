const mongoose = require('mongoose');

const Message = require('../models/Message');
const User = require('../models/User');

const USER_FIELDS = 'username email fullName avatarUrl status role';

function isValidObjectId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

async function findUser(userId) {
  return User.findOne({
    _id: userId,
    deleted: false,
  }).select(USER_FIELDS);
}

async function getCurrentUser(req, res) {
  const currentUserId = String(req.headers['x-user-id'] || '').trim();

  if (!currentUserId) {
    res.status(400).json({ message: 'x-user-id header is required' });
    return null;
  }

  if (!isValidObjectId(currentUserId)) {
    res.status(400).json({ message: 'Invalid current user id' });
    return null;
  }

  const currentUser = await findUser(currentUserId);
  if (!currentUser) {
    res.status(404).json({ message: 'Current user not found' });
    return null;
  }

  return currentUser;
}

function formatUser(user) {
  return {
    _id: user._id,
    username: user.username,
    email: user.email,
    fullName: user.fullName,
    avatarUrl: user.avatarUrl,
    status: user.status,
    role: user.role,
  };
}

function formatMessage(message) {
  return {
    id: message._id,
    from: formatUser(message.from),
    to: formatUser(message.to),
    messageContent: {
      type: message.messageContent.type,
      text: message.messageContent.text,
    },
    createdAt: message.createdAt,
    updatedAt: message.updatedAt,
  };
}

exports.getMessagesByUserId = async function getMessagesByUserId(req, res, next) {
  try {
    const currentUser = await getCurrentUser(req, res);
    if (!currentUser) {
      return;
    }

    const userId = String(req.params.userId || '').trim();
    if (!isValidObjectId(userId)) {
      return res.status(400).json({ message: 'Invalid user id' });
    }

    const otherUser = await findUser(userId);
    if (!otherUser) {
      return res.status(404).json({ message: 'User not found' });
    }

    const messages = await Message.find({
      $or: [
        { from: currentUser._id, to: otherUser._id },
        { from: otherUser._id, to: currentUser._id },
      ],
    })
      .populate('from', USER_FIELDS)
      .populate('to', USER_FIELDS)
      .sort({ createdAt: 1, _id: 1 });

    return res.status(200).json({
      data: messages.map(formatMessage),
    });
  } catch (error) {
    return next(error);
  }
};

exports.createMessage = async function createMessage(req, res, next) {
  try {
    const currentUser = await getCurrentUser(req, res);
    if (!currentUser) {
      return;
    }

    const bodyKeys = Object.keys(req.body || {});
    const allowedKeys = ['to', 'messageContent'];
    const unknownFields = bodyKeys.filter((key) => !allowedKeys.includes(key));
    if (unknownFields.length > 0) {
      return res.status(400).json({
        message: 'Unknown field(s) in request body',
        details: { unknownFields },
      });
    }

    const to = String(req.body.to || '').trim();
    if (!to) {
      return res.status(400).json({ message: 'to is required' });
    }

    if (!isValidObjectId(to)) {
      return res.status(400).json({ message: 'Invalid user id' });
    }

    const otherUser = await findUser(to);
    if (!otherUser) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (!req.body.messageContent || typeof req.body.messageContent !== 'object') {
      return res.status(400).json({ message: 'messageContent is required' });
    }

    const contentKeys = Object.keys(req.body.messageContent || {});
    const allowedContentKeys = ['type', 'text'];
    const unknownContentFields = contentKeys.filter(
      (key) => !allowedContentKeys.includes(key)
    );
    if (unknownContentFields.length > 0) {
      return res.status(400).json({
        message: 'Unknown field(s) in messageContent',
        details: { unknownFields: unknownContentFields },
      });
    }

    const type = String(req.body.messageContent.type || '').trim().toLowerCase();
    const text = String(req.body.messageContent.text || '').trim();

    if (type !== 'text' && type !== 'file') {
      return res.status(400).json({
        message: 'messageContent.type must be either file or text',
      });
    }

    if (!text) {
      return res.status(400).json({ message: 'messageContent.text is required' });
    }

    const createdMessage = await Message.create({
      from: currentUser._id,
      to: otherUser._id,
      messageContent: {
        type,
        text,
      },
    });

    const message = await Message.findById(createdMessage._id)
      .populate('from', USER_FIELDS)
      .populate('to', USER_FIELDS);

    return res.status(201).json({
      message: 'Message sent successfully',
      data: formatMessage(message),
    });
  } catch (error) {
    return next(error);
  }
};

exports.getLatestMessages = async function getLatestMessages(req, res, next) {
  try {
    const currentUser = await getCurrentUser(req, res);
    if (!currentUser) {
      return;
    }

    const messages = await Message.find({
      $or: [{ from: currentUser._id }, { to: currentUser._id }],
    })
      .populate('from', USER_FIELDS)
      .populate('to', USER_FIELDS)
      .sort({ createdAt: -1, _id: -1 });

    const seenUsers = new Set();
    const result = [];

    for (const message of messages) {
      const partner =
        String(message.from._id) === String(currentUser._id) ? message.to : message.from;
      const partnerId = String(partner._id);

      if (seenUsers.has(partnerId)) {
        continue;
      }

      seenUsers.add(partnerId);
      result.push({
        user: formatUser(partner),
        lastMessage: formatMessage(message),
      });
    }

    return res.status(200).json({ data: result });
  } catch (error) {
    return next(error);
  }
};
