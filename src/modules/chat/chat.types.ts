import type { ChatType } from '../../database/models/chat.model';
import type { ChatMemberRole } from '../../database/models/chatMember.model';

export interface ChatParticipant {
  id: string;
  name: string;
  email: string;
  role?: ChatMemberRole;
}

export interface SafeChat {
  id: string;
  type: ChatType;
  createdAt: Date;
  members: ChatParticipant[];
}

export interface CreateDirectChatResult {
  chat: SafeChat;
  created: boolean;
}

export interface AddGroupMemberResult {
  chat: SafeChat;
  member: ChatParticipant;
}

export interface RemoveGroupMemberResult {
  chatId: string;
  removedUserId: string;
}

