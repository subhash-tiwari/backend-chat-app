import {
  Association,
  CreationOptional,
  DataTypes,
  ForeignKey,
  InferAttributes,
  InferCreationAttributes,
  Model,
  NonAttribute,
} from 'sequelize';
import { sequelize } from '../../config/database';
import type { Chat } from './chat.model';
import type { User } from './user.model';

export const CHAT_MEMBER_ROLES = ['admin', 'member'] as const;
export type ChatMemberRole = (typeof CHAT_MEMBER_ROLES)[number];

export type ChatMemberAttributes = InferAttributes<ChatMember>;
export type ChatMemberCreationAttributes = InferCreationAttributes<ChatMember>;

export class ChatMember extends Model<
  ChatMemberAttributes,
  ChatMemberCreationAttributes
> {
  declare id: CreationOptional<string>;
  declare chatId: ForeignKey<Chat['id']>;
  declare userId: ForeignKey<User['id']>;
  declare role: CreationOptional<ChatMemberRole>;
  declare joinedAt: CreationOptional<Date>;

  declare chat?: NonAttribute<Chat>;
  declare user?: NonAttribute<User>;

  declare static associations: {
    chat: Association<ChatMember, Chat>;
    user: Association<ChatMember, User>;
  };
}

ChatMember.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
      allowNull: false,
    },
    chatId: {
      type: DataTypes.UUID,
      allowNull: false,
      field: 'chat_id',
      references: {
        model: 'chats',
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: false,
      field: 'user_id',
      references: {
        model: 'users',
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    role: {
      type: DataTypes.ENUM(...CHAT_MEMBER_ROLES),
      allowNull: false,
      defaultValue: 'member',
    },
    joinedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: 'joined_at',
    },
  },
  {
    sequelize,
    modelName: 'ChatMember',
    tableName: 'chat_members',
    timestamps: false,
    underscored: true,
    indexes: [
      {
        unique: true,
        fields: ['chat_id', 'user_id'],
        name: 'chat_members_chat_id_user_id_unique',
      },
      {
        fields: ['chat_id'],
        name: 'chat_members_chat_id_idx',
      },
      {
        fields: ['user_id'],
        name: 'chat_members_user_id_idx',
      },
      {
        fields: ['chat_id', 'role'],
        name: 'chat_members_chat_id_role_idx',
      },
    ],
  },
);

