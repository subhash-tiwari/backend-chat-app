export interface SafeMessage {
  id: string;
  chatId: string;
  senderId: string;
  text: string | null;
  isDeleted: boolean;
  createdAt: string;
  updatedAt: string | null;
  deletedAt: string | null;
}

export interface DeleteMessageResult {
  message: SafeMessage;
  deleted: boolean;
}

export interface MessagesPagination {
  limit: number;
  nextCursor: string | null;
  hasMore: boolean;
}

export interface GetMessagesResult {
  messages: SafeMessage[];
  pagination: MessagesPagination;
}

export interface SafeReadReceipt {
  id: string;
  chatId: string;
  messageId: string;
  userId: string;
  readAt: string;
}

export interface MarkMessageReadResult {
  readReceipt: SafeReadReceipt;
  created: boolean;
}

export interface SafeLastSeen {
  chatId: string;
  userId: string;
  lastSeenMessageId: string;
  updatedAt: string;
}

export interface UpdateLastSeenResult {
  lastSeen: SafeLastSeen;
  updated: boolean;
}

