const express = require('express');

const messageController = require('../controllers/messageController');

const router = express.Router();

router.get('/', messageController.getLatestMessages);
router.get('/:userId', messageController.getMessagesByUserId);
router.post('/', messageController.createMessage);

module.exports = router;
