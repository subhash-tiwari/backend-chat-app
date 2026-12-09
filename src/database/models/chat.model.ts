import {
  Association,
  CreationOptional,
  DataTypes,
  InferAttributes,
  InferCreationAttributes,
  Model,
  NonAttribute,
} from 'sequelize';
import { sequelize } from '../../config/database';
import type { ChatMember } from './chatMember.model';
import type { User } from './user.model';

export const CHAT_TYPES = ['direct', 'group'] as const;
export type ChatType = (typeof CHAT_TYPES)[number];

export type ChatAttributes = InferAttributes<Chat>;
export type ChatCreationAttributes = InferCreationAttributes<Chat>;

export class Chat extends Model<ChatAttributes, ChatCreationAttributes> {
  declare id: CreationOptional<string>;
  declare type: ChatType;
  declare directKey: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  declare chatMembers?: NonAttribute<ChatMember[]>;
  declare members?: NonAttribute<User[]>;

  declare static associations: {
    chatMembers: Association<Chat, ChatMember>;
    members: Association<Chat, User>;
  };
}

Chat.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
      allowNull: false,
    },
    type: {
      type: DataTypes.ENUM(...CHAT_TYPES),
      allowNull: false,
    },
    directKey: {
      type: DataTypes.STRING,
      allowNull: true,
      unique: true,
      field: 'direct_key',
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      field: 'created_at',
    },
    updatedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      field: 'updated_at',
    },
  },
  {
    sequelize,
    modelName: 'Chat',
    tableName: 'chats',
    timestamps: true,
    underscored: true,
    indexes: [
      {
        unique: true,
        fields: ['direct_key'],
        name: 'chats_direct_key_unique',
      },
    ],
  },
);

