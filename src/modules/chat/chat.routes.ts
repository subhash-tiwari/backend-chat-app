import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate';
import {
  addGroupMember,
  createDirectChat,
  createGroupChat,
  getUserChats,
  removeGroupMember,
} from './chat.controller';

const chatRouter = Router();

chatRouter.post('/chat/create', authenticate, createDirectChat);
chatRouter.post('/chat/group/create', authenticate, createGroupChat);
chatRouter.post('/chat/:chatId/members', authenticate, addGroupMember);
chatRouter.delete(
  '/chat/:chatId/members/:userId',
  authenticate,
  removeGroupMember,
);
chatRouter.get('/user/:userId/chats', authenticate, getUserChats);

export default chatRouter;

