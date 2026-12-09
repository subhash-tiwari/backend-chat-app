export const FIRESTORE_COLLECTIONS = Object.freeze({
  CHATS: 'chats',
  MESSAGES: 'messages',
  READ_RECEIPTS: 'readReceipts',
  LAST_SEEN: 'lastSeen',
});

const assertValidSegment = (value: string, name: string): string => {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('/')) {
    throw new Error(`Invalid Firestore path segment for ${name}`);
  }
  return trimmed;
};

export const buildReadReceiptId = (
  messageId: string,
  userId: string,
): string => {
  const safeMessageId = assertValidSegment(messageId, 'messageId');
  const safeUserId = assertValidSegment(userId, 'userId');
  return `${safeMessageId}_${safeUserId}`;
};

export const getChatCollectionPath = (): string =>
  FIRESTORE_COLLECTIONS.CHATS;

export const getMessagesCollectionPath = (chatId: string): string => {
  const safeChatId = assertValidSegment(chatId, 'chatId');
  return `${FIRESTORE_COLLECTIONS.CHATS}/${safeChatId}/${FIRESTORE_COLLECTIONS.MESSAGES}`;
};

export const getMessageDocPath = (
  chatId: string,
  messageId: string,
): string => {
  const safeMessageId = assertValidSegment(messageId, 'messageId');
  return `${getMessagesCollectionPath(chatId)}/${safeMessageId}`;
};

export const getReadReceiptsCollectionPath = (chatId: string): string => {
  const safeChatId = assertValidSegment(chatId, 'chatId');
  return `${FIRESTORE_COLLECTIONS.CHATS}/${safeChatId}/${FIRESTORE_COLLECTIONS.READ_RECEIPTS}`;
};

export const getReadReceiptDocPath = (
  chatId: string,
  messageId: string,
  userId: string,
): string =>
  `${getReadReceiptsCollectionPath(chatId)}/${buildReadReceiptId(messageId, userId)}`;

export const getLastSeenCollectionPath = (chatId: string): string => {
  const safeChatId = assertValidSegment(chatId, 'chatId');
  return `${FIRESTORE_COLLECTIONS.CHATS}/${safeChatId}/${FIRESTORE_COLLECTIONS.LAST_SEEN}`;
};

export const getLastSeenDocPath = (chatId: string, userId: string): string => {
  const safeUserId = assertValidSegment(userId, 'userId');
  return `${getLastSeenCollectionPath(chatId)}/${safeUserId}`;
};

