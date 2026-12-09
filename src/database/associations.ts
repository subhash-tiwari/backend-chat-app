import { Chat } from './models/chat.model';
import { ChatMember } from './models/chatMember.model';
import { User } from './models/user.model';

let associationsRegistered = false;

export const registerAssociations = (): void => {
  if (associationsRegistered) {
    return;
  }

  User.hasMany(ChatMember, {
    foreignKey: 'userId',
    as: 'chatMembers',
    onDelete: 'CASCADE',
  });
  ChatMember.belongsTo(User, {
    foreignKey: 'userId',
    as: 'user',
  });

  Chat.hasMany(ChatMember, {
    foreignKey: 'chatId',
    as: 'chatMembers',
    onDelete: 'CASCADE',
  });
  ChatMember.belongsTo(Chat, {
    foreignKey: 'chatId',
    as: 'chat',
  });

  User.belongsToMany(Chat, {
    through: ChatMember,
    foreignKey: 'userId',
    otherKey: 'chatId',
    as: 'chats',
  });
  Chat.belongsToMany(User, {
    through: ChatMember,
    foreignKey: 'chatId',
    otherKey: 'userId',
    as: 'members',
  });

  associationsRegistered = true;
};

