import { Op, UniqueConstraintError } from 'sequelize';
import {
  Chat,
  ChatMember,
  type ChatMemberRole,
  User,
  initDatabase,
  sequelize,
} from '../../database';
import { ApiError } from '../../utils/ApiError';
import type {
  AddGroupMemberResult,
  ChatParticipant,
  CreateDirectChatResult,
  RemoveGroupMemberResult,
  SafeChat,
} from './chat.types';

const DIRECT_KEY_CONSTRAINT = 'chats_direct_key_unique';
const CHAT_MEMBER_UNIQUE_CONSTRAINT = 'chat_members_chat_id_user_id_unique';

const buildDirectKey = (userIdA: string, userIdB: string): string =>
  [userIdA.toLowerCase(), userIdB.toLowerCase()].sort().join('_');

type UserWithMembership = User & {
  ChatMember?: {
    role?: ChatMemberRole;
  };
};

const toSafeChat = (chat: Chat): SafeChat => {
  const members: ChatParticipant[] = (chat.members ?? [])
    .map((member) => {
      const role = (member as UserWithMembership).ChatMember?.role;
      return {
        id: member.id,
        name: member.name,
        email: member.email,
        ...(chat.type === 'group' && role ? { role } : {}),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  return {
    id: chat.id,
    type: chat.type,
    createdAt: chat.createdAt,
    members,
  };
};

const isChatMemberUniqueConstraintError = (error: unknown): boolean => {
  if (!(error instanceof UniqueConstraintError)) {
    return false;
  }

  const parent = error.parent as { constraint?: unknown } | undefined;
  if (parent?.constraint === CHAT_MEMBER_UNIQUE_CONSTRAINT) {
    return true;
  }

  if (
    error.fields &&
    typeof error.fields === 'object' &&
    'chat_id' in error.fields &&
    'user_id' in error.fields
  ) {
    return true;
  }

  return error.errors.some(
    (item) => item.path === 'chat_id' || item.path === 'user_id',
  );
};

const isDirectKeyUniqueConstraintError = (error: unknown): boolean => {
  if (!(error instanceof UniqueConstraintError)) {
    return false;
  }

  const parent = error.parent as { constraint?: unknown } | undefined;
  if (parent?.constraint === DIRECT_KEY_CONSTRAINT) {
    return true;
  }

  if (
    error.fields &&
    typeof error.fields === 'object' &&
    'direct_key' in error.fields
  ) {
    return true;
  }

  return error.errors.some(
    (item) => item.path === 'direct_key' || item.path === 'directKey',
  );
};

const findDirectChatByKey = async (
  directKey: string,
): Promise<SafeChat | null> => {
  const chat = await Chat.findOne({
    where: {
      directKey,
      type: 'direct',
    },
    attributes: ['id', 'type', 'createdAt'],
    include: [
      {
        association: 'members',
        attributes: ['id', 'name', 'email'],
        through: { attributes: [] },
      },
    ],
  });

  return chat ? toSafeChat(chat) : null;
};

const findChatById = async (chatId: string): Promise<SafeChat | null> => {
  const chat = await Chat.findByPk(chatId, {
    attributes: ['id', 'type', 'createdAt'],
    include: [
      {
        association: 'members',
        attributes: ['id', 'name', 'email'],
        through: { attributes: ['role'] },
      },
    ],
  });

  return chat ? toSafeChat(chat) : null;
};

export const createOrGetDirectChat = async (
  authenticatedUserId: string,
  recipientId: string,
): Promise<CreateDirectChatResult> => {
  initDatabase();

  if (authenticatedUserId.toLowerCase() === recipientId.toLowerCase()) {
    throw ApiError.badRequest('Cannot create a direct chat with yourself');
  }

  const recipient = await User.findByPk(recipientId, {
    attributes: ['id'],
  });

  if (!recipient) {
    throw ApiError.notFound('Recipient user not found');
  }

  const directKey = buildDirectKey(authenticatedUserId, recipient.id);
  const existingChat = await findDirectChatByKey(directKey);

  if (existingChat) {
    return {
      chat: existingChat,
      created: false,
    };
  }

  try {
    const createdChatId = await sequelize.transaction(async (transaction) => {
      const chat = await Chat.create(
        {
          type: 'direct',
          directKey,
        },
        { transaction },
      );

      await ChatMember.bulkCreate(
        [
          { chatId: chat.id, userId: authenticatedUserId },
          { chatId: chat.id, userId: recipient.id },
        ],
        { transaction },
      );

      return chat.id;
    });

    const createdChat = await findChatById(createdChatId);
    if (!createdChat) {
      throw ApiError.internal('Unable to load created direct chat');
    }

    return {
      chat: createdChat,
      created: true,
    };
  } catch (error) {
    if (isDirectKeyUniqueConstraintError(error)) {
      const concurrentChat = await findDirectChatByKey(directKey);
      if (concurrentChat) {
        return {
          chat: concurrentChat,
          created: false,
        };
      }
    }

    if (error instanceof ApiError) {
      throw error;
    }

    throw ApiError.internal('Unable to create direct chat');
  }
};

export const getUserChats = async (
  authenticatedUserId: string,
): Promise<SafeChat[]> => {
  initDatabase();

  const memberships = await ChatMember.findAll({
    where: { userId: authenticatedUserId },
    attributes: ['chatId', 'joinedAt'],
    include: [
      {
        association: 'chat',
        attributes: ['id', 'updatedAt'],
        required: true,
      },
    ],
    order: [
      [{ model: Chat, as: 'chat' }, 'updatedAt', 'DESC'],
      ['joinedAt', 'DESC'],
    ],
  });

  if (memberships.length === 0) {
    return [];
  }

  const orderedChatIds = memberships.map((membership) => membership.chatId);

  const chats = await Chat.findAll({
    where: {
      id: {
        [Op.in]: orderedChatIds,
      },
    },
    attributes: ['id', 'type', 'createdAt', 'updatedAt'],
    include: [
      {
        association: 'members',
        attributes: ['id', 'name', 'email'],
        through: { attributes: ['role'] },
      },
    ],
  });

  const chatsById = new Map(chats.map((chat) => [chat.id, toSafeChat(chat)]));

  return orderedChatIds
    .map((chatId) => chatsById.get(chatId))
    .filter((chat): chat is SafeChat => chat !== undefined);
};

export const createGroupChat = async (
  authenticatedUserId: string,
  memberIds: string[],
): Promise<SafeChat> => {
  initDatabase();

  const normalizedCreatorId = authenticatedUserId.toLowerCase();
  if (memberIds.some((id) => id.toLowerCase() === normalizedCreatorId)) {
    throw ApiError.badRequest(
      'memberIds must not include the authenticated creator',
    );
  }

  const foundUsers = await User.findAll({
    where: {
      id: {
        [Op.in]: memberIds,
      },
    },
    attributes: ['id'],
  });

  if (foundUsers.length !== memberIds.length) {
    throw ApiError.notFound('One or more requested users were not found');
  }

  const resolvedMemberIds = foundUsers.map((user) => user.id);

  try {
    const createdChatId = await sequelize.transaction(async (transaction) => {
      const chat = await Chat.create(
        {
          type: 'group',
          directKey: null,
        },
        { transaction },
      );

      await ChatMember.bulkCreate(
        [
          {
            chatId: chat.id,
            userId: authenticatedUserId,
            role: 'admin',
          },
          ...resolvedMemberIds.map((memberId) => ({
            chatId: chat.id,
            userId: memberId,
            role: 'member' as const,
          })),
        ],
        { transaction },
      );

      return chat.id;
    });

    const createdChat = await findChatById(createdChatId);
    if (!createdChat) {
      throw ApiError.internal('Unable to load created group chat');
    }

    return createdChat;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    throw ApiError.internal('Unable to create group chat');
  }
};

export const addGroupMember = async (
  authenticatedUserId: string,
  chatId: string,
  targetUserId: string,
): Promise<AddGroupMemberResult> => {
  initDatabase();

  const chat = await Chat.findByPk(chatId, {
    attributes: ['id', 'type'],
  });

  if (!chat) {
    throw ApiError.notFound('Chat not found');
  }

  if (chat.type !== 'group') {
    throw ApiError.badRequest('Member management is only allowed on group chats');
  }

  const requesterMembership = await ChatMember.findOne({
    where: {
      chatId,
      userId: authenticatedUserId,
    },
    attributes: ['id', 'role'],
  });

  if (!requesterMembership) {
    throw ApiError.forbidden('You are not a member of this chat');
  }

  if (requesterMembership.role !== 'admin') {
    throw ApiError.forbidden('Only group admins can add members');
  }

  const targetUser = await User.findByPk(targetUserId, {
    attributes: ['id', 'name', 'email'],
  });

  if (!targetUser) {
    throw ApiError.notFound('Target user not found');
  }

  const existingMembership = await ChatMember.findOne({
    where: {
      chatId,
      userId: targetUser.id,
    },
    attributes: ['id'],
  });

  if (existingMembership) {
    throw ApiError.conflict('User is already a member of this group');
  }

  try {
    await ChatMember.create({
      chatId,
      userId: targetUser.id,
      role: 'member',
    });
  } catch (error) {
    if (isChatMemberUniqueConstraintError(error)) {
      throw ApiError.conflict('User is already a member of this group');
    }

    throw ApiError.internal('Unable to add group member');
  }

  const updatedChat = await findChatById(chatId);
  if (!updatedChat) {
    throw ApiError.internal('Unable to load updated group chat');
  }

  return {
    chat: updatedChat,
    member: {
      id: targetUser.id,
      name: targetUser.name,
      email: targetUser.email,
      role: 'member',
    },
  };
};

export const removeGroupMember = async (
  authenticatedUserId: string,
  chatId: string,
  targetUserId: string,
): Promise<RemoveGroupMemberResult> => {
  initDatabase();

  await sequelize.transaction(async (transaction) => {
    const chat = await Chat.findByPk(chatId, {
      attributes: ['id', 'type'],
      transaction,
    });

    if (!chat) {
      throw ApiError.notFound('Chat not found');
    }

    if (chat.type !== 'group') {
      throw ApiError.badRequest(
        'Member management is only allowed on group chats',
      );
    }

    const requesterMembership = await ChatMember.findOne({
      where: {
        chatId,
        userId: authenticatedUserId,
      },
      attributes: ['id', 'role'],
      transaction,
    });

    if (!requesterMembership) {
      throw ApiError.forbidden('You are not a member of this chat');
    }

    if (requesterMembership.role !== 'admin') {
      throw ApiError.forbidden('Only group admins can remove members');
    }

    const targetMembership = await ChatMember.findOne({
      where: {
        chatId,
        userId: targetUserId,
      },
      attributes: ['id', 'userId', 'role'],
      transaction,
    });

    if (!targetMembership) {
      throw ApiError.notFound('Target user is not a member of this group');
    }

    if (targetMembership.role === 'admin') {
      const adminRows = await ChatMember.findAll({
        where: {
          chatId,
          role: 'admin',
        },
        attributes: ['id'],
        lock: transaction.LOCK.UPDATE,
        transaction,
      });

      if (adminRows.length <= 1) {
        throw ApiError.badRequest('Cannot remove the last remaining group admin');
      }

      throw ApiError.badRequest('Group admin cannot be removed');
    }

    await targetMembership.destroy({ transaction });
  });

  return {
    chatId,
    removedUserId: targetUserId,
  };
};

