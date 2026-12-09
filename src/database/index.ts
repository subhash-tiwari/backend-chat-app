import { sequelize } from '../config/database';
import { registerAssociations } from './associations';
import { Chat, CHAT_TYPES, type ChatType } from './models/chat.model';
import {
  ChatMember,
  CHAT_MEMBER_ROLES,
  type ChatMemberRole,
} from './models/chatMember.model';
import { User } from './models/user.model';

let databaseInitialized = false;

export const initDatabase = (): void => {
  if (databaseInitialized) {
    return;
  }

  registerAssociations();
  databaseInitialized = true;
};

export {
  sequelize,
  initDatabase as initializeDatabase,
  registerAssociations,
  User,
  Chat,
  ChatMember,
  CHAT_MEMBER_ROLES,
  CHAT_TYPES,
  type ChatMemberRole,
  type ChatType,
};

