import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate';
import {
  deleteMessage,
  editMessage,
  getMessages,
  markMessageAsRead,
  sendMessage,
  updateLastSeen,
} from './message.controller';

const messageRouter = Router();

messageRouter.post('/:chatId/message/send', authenticate, sendMessage);
messageRouter.get('/:chatId/messages', authenticate, getMessages);
messageRouter.patch('/:chatId/message/:messageId', authenticate, editMessage);
messageRouter.delete(
  '/:chatId/message/:messageId',
  authenticate,
  deleteMessage,
);
messageRouter.post(
  '/:chatId/message/:messageId/read',
  authenticate,
  markMessageAsRead,
);
messageRouter.post('/:chatId/lastseen', authenticate, updateLastSeen);

export default messageRouter;

