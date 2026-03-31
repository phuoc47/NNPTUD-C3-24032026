const mongoose = require('mongoose');

const Message = require('../models/Message');
const User = require('../models/User');

const ROOT_FIELDS = new Set(['to', 'messageContent']);
const CONTENT_FIELDS = new Set(['type', 'text']);
const USER_PUBLIC_FIELDS = 'username email fullName avatarUrl status role';

function isValidObjectId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

function createHttpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function getUnknownFields(payload, allowedFields) {
  return Object.keys(payload || {}).filter((key) => !allowedFields.has(key));
}

function formatUser(user) {
  if (!user) {
    return null;
  }

  if (typeof user.toObject === 'function') {
    return user.toObject();
  }

  return user;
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

function getPartnerFromMessage(message, currentUserId) {
  const fromId = String(message.from && message.from._id ? message.from._id : message.from);
  const toId = String(message.to && message.to._id ? message.to._id : message.to);
  return fromId === currentUserId ? message.to : message.from;
}

async function ensureExistingUser(userId, label) {
  if (!isValidObjectId(userId)) {
    throw createHttpError(`Invalid ${label} id`, 400);
  }

  const user = await User.findOne({ _id: userId, deleted: false }).select(USER_PUBLIC_FIELDS);
  if (!user) {
    throw createHttpError(`${label} not found`, 404);
  }

  return user;
}

async function getCurrentUser(req) {
  const currentUserId = String(req.headers['x-user-id'] || '').trim();
  if (!currentUserId) {
    throw createHttpError('x-user-id header is required', 400);
  }

  return ensureExistingUser(currentUserId, 'Current user');
}

function normalizeMessageContent(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw createHttpError('messageContent is required', 400);
  }

  const unknownFields = getUnknownFields(payload, CONTENT_FIELDS);
  if (unknownFields.length > 0) {
    throw createHttpError(`Unknown messageContent field(s): ${unknownFields.join(', ')}`, 400);
  }

  const type = String(payload.type || '').trim().toLowerCase();
  const text = String(payload.text || '').trim();

  if (!type) {
    throw createHttpError('messageContent.type is required', 400);
  }

  if (!['file', 'text'].includes(type)) {
    throw createHttpError('messageContent.type must be either file or text', 400);
  }

  if (!text) {
    throw createHttpError('messageContent.text is required', 400);
  }

  return { type, text };
}

async function populateMessages(messages) {
  const populatedMessages = await Message.populate(messages, [
    {
      path: 'from',
      select: USER_PUBLIC_FIELDS,
      match: { deleted: false },
    },
    {
      path: 'to',
      select: USER_PUBLIC_FIELDS,
      match: { deleted: false },
    },
  ]);

  return populatedMessages.filter((message) => message.from && message.to);
}

exports.getMessagesByUserId = async function getMessagesByUserId(req, res, next) {
  try {
    const currentUser = await getCurrentUser(req);
    const targetUser = await ensureExistingUser(req.params.userId, 'User');

    const messages = await Message.find({
      $or: [
        { from: currentUser._id, to: targetUser._id },
        { from: targetUser._id, to: currentUser._id },
      ],
    })
      .populate('from', USER_PUBLIC_FIELDS)
      .populate('to', USER_PUBLIC_FIELDS)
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
    const currentUser = await getCurrentUser(req);
    const unknownFields = getUnknownFields(req.body, ROOT_FIELDS);
    if (unknownFields.length > 0) {
      return res.status(400).json({
        message: 'Unknown field(s) in request body',
        details: { unknownFields },
      });
    }

    if (!req.body.to) {
      return res.status(400).json({ message: 'to is required' });
    }

    const receiver = await ensureExistingUser(req.body.to, 'User');
    const messageContent = normalizeMessageContent(req.body.messageContent);

    const created = await Message.create({
      from: currentUser._id,
      to: receiver._id,
      messageContent,
    });

    const message = await Message.findById(created._id)
      .populate('from', USER_PUBLIC_FIELDS)
      .populate('to', USER_PUBLIC_FIELDS);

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
    const currentUser = await getCurrentUser(req);
    const currentUserObjectId = new mongoose.Types.ObjectId(currentUser._id);
    const currentUserId = String(currentUser._id);

    const latestMessages = await Message.aggregate([
      {
        $match: {
          $or: [{ from: currentUserObjectId }, { to: currentUserObjectId }],
        },
      },
      {
        $addFields: {
          conversationUserId: {
            $cond: [{ $eq: ['$from', currentUserObjectId] }, '$to', '$from'],
          },
        },
      },
      {
        $sort: {
          createdAt: -1,
          _id: -1,
        },
      },
      {
        $group: {
          _id: '$conversationUserId',
          lastMessage: { $first: '$$ROOT' },
        },
      },
      {
        $replaceRoot: {
          newRoot: '$lastMessage',
        },
      },
      {
        $sort: {
          createdAt: -1,
          _id: -1,
        },
      },
    ]);

    const messages = await populateMessages(latestMessages);

    return res.status(200).json({
      data: messages.map((message) => ({
        user: formatUser(getPartnerFromMessage(message, currentUserId)),
        lastMessage: formatMessage(message),
      })),
    });
  } catch (error) {
    return next(error);
  }
};
