import {
  FieldPath,
  FieldValue,
  Timestamp,
  type WithFieldValue,
} from 'firebase-admin/firestore';
import { FirebaseConfigurationError } from '../../config/firebase';
import { Chat, initDatabase } from '../../database';
import {
  type FirestoreLastSeenDocument,
  type FirestoreMessageDocument,
  type FirestoreReadReceiptDocument,
  buildReadReceiptId,
  getFirestoreDb,
  getLastSeenDoc,
  getMessageDoc,
  getMessagesCollection,
  getReadReceiptDoc,
} from '../../integrations/firestore';
import { ApiError } from '../../utils/ApiError';
import type {
  DeleteMessageResult,
  GetMessagesResult,
  MarkMessageReadResult,
  SafeMessage,
  UpdateLastSeenResult,
} from './message.types';

const serializeTimestamp = (value: unknown): string | null => {
  if (value === null || value === undefined) {
    return null;
  }

  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }

  if (
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate: unknown }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  return null;
};

const toSafeMessage = (
  id: string,
  chatId: string,
  data: FirestoreMessageDocument,
): SafeMessage => {
  const deletedAtIso = serializeTimestamp(data.deletedAt);
  const isDeleted = deletedAtIso !== null;

  return {
    id,
    chatId,
    senderId: data.senderId,
    text: isDeleted ? null : data.text,
    isDeleted,
    createdAt: serializeTimestamp(data.createdAt) ?? new Date(0).toISOString(),
    updatedAt: serializeTimestamp(data.updatedAt),
    deletedAt: deletedAtIso,
  };
};

const assertChatMember = async (
  chatId: string,
  authenticatedUserId: string,
): Promise<void> => {
  initDatabase();

  const chat = await Chat.findByPk(chatId, {
    attributes: ['id'],
    include: [
      {
        association: 'chatMembers',
        where: { userId: authenticatedUserId },
        attributes: ['id'],
        required: false,
      },
    ],
  });

  if (!chat) {
    throw ApiError.notFound('Chat not found');
  }

  if (!chat.chatMembers || chat.chatMembers.length === 0) {
    throw ApiError.forbidden('You are not a member of this chat');
  }
};

export const sendMessage = async (
  authenticatedUserId: string,
  chatId: string,
  text: string,
): Promise<SafeMessage> => {
  await assertChatMember(chatId, authenticatedUserId);

  try {
    const messagesCollection = getMessagesCollection(chatId);
    const docRef = messagesCollection.doc();

    const payload: WithFieldValue<FirestoreMessageDocument> = {
      senderId: authenticatedUserId,
      text,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: null,
      deletedAt: null,
    };

    const writeResult = await docRef.set(payload);
    const snapshot = await docRef.get();
    const stored = snapshot.data();

    const createdAtIso =
      serializeTimestamp(stored?.createdAt) ??
      serializeTimestamp(writeResult.writeTime) ??
      new Date().toISOString();

    const deletedAtIso = serializeTimestamp(stored?.deletedAt ?? null);
    const isDeleted = deletedAtIso !== null;

    return {
      id: docRef.id,
      chatId,
      senderId: stored?.senderId ?? authenticatedUserId,
      text: isDeleted ? null : (stored?.text ?? text),
      isDeleted,
      createdAt: createdAtIso,
      updatedAt: serializeTimestamp(stored?.updatedAt ?? null),
      deletedAt: deletedAtIso,
    };
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    if (error instanceof FirebaseConfigurationError) {
      throw ApiError.internal('Messaging service is not configured');
    }

    throw ApiError.internal('Unable to send message');
  }
};

export const getMessages = async (
  authenticatedUserId: string,
  chatId: string,
  limit: number,
  cursor?: string,
): Promise<GetMessagesResult> => {
  await assertChatMember(chatId, authenticatedUserId);

  try {
    const messagesCollection = getMessagesCollection(chatId);
    let query = messagesCollection
      .orderBy('createdAt', 'desc')
      .orderBy(FieldPath.documentId(), 'desc');

    if (cursor !== undefined) {
      const cursorSnapshot = await getMessageDoc(chatId, cursor).get();
      const cursorData = cursorSnapshot.data();

      if (!cursorSnapshot.exists || !cursorData?.createdAt) {
        throw ApiError.badRequest('Invalid pagination cursor');
      }

      query = query.startAfter(cursorSnapshot);
    }

    const snapshot = await query.limit(limit + 1).get();
    const docs = snapshot.docs;
    const hasMore = docs.length > limit;
    const pageDocsDesc = hasMore ? docs.slice(0, limit) : docs;

    const oldestReturnedDoc =
      pageDocsDesc.length > 0 ? pageDocsDesc[pageDocsDesc.length - 1] : null;
    const nextCursor =
      hasMore && oldestReturnedDoc ? oldestReturnedDoc.id : null;

    const messages = [...pageDocsDesc]
      .reverse()
      .map((doc) => toSafeMessage(doc.id, chatId, doc.data()));

    return {
      messages,
      pagination: {
        limit,
        nextCursor,
        hasMore,
      },
    };
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    if (error instanceof FirebaseConfigurationError) {
      throw ApiError.internal('Messaging service is not configured');
    }

    throw ApiError.internal('Unable to retrieve messages');
  }
};

const compareDocumentIdsOrdinal = (aId: string, bId: string): number =>
  Buffer.compare(Buffer.from(aId, 'utf8'), Buffer.from(bId, 'utf8'));

export const compareMessageOrder = (
  aCreatedAt: Timestamp,
  aId: string,
  bCreatedAt: Timestamp,
  bId: string,
): number => {
  if (
    typeof aCreatedAt.seconds === 'number' &&
    typeof bCreatedAt.seconds === 'number'
  ) {
    const secDiff = aCreatedAt.seconds - bCreatedAt.seconds;
    if (secDiff !== 0) {
      return secDiff;
    }

    const nanoDiff =
      (aCreatedAt.nanoseconds ?? 0) - (bCreatedAt.nanoseconds ?? 0);
    if (nanoDiff !== 0) {
      return nanoDiff;
    }
  } else {
    const msDiff = aCreatedAt.toMillis() - bCreatedAt.toMillis();
    if (msDiff !== 0) {
      return msDiff;
    }
  }

  return compareDocumentIdsOrdinal(aId, bId);
};

export const markMessageAsRead = async (
  authenticatedUserId: string,
  chatId: string,
  messageId: string,
): Promise<MarkMessageReadResult> => {
  await assertChatMember(chatId, authenticatedUserId);

  try {
    const db = getFirestoreDb();
    const messageRef = getMessageDoc(chatId, messageId);
    const receiptRef = getReadReceiptDoc(chatId, messageId, authenticatedUserId);
    const receiptId = buildReadReceiptId(messageId, authenticatedUserId);

    const created = await db.runTransaction(async (tx) => {
      const [messageSnap, receiptSnap] = await Promise.all([
        tx.get(messageRef),
        tx.get(receiptRef),
      ]);

      if (!messageSnap.exists) {
        throw ApiError.notFound('Message not found');
      }

      if (receiptSnap.exists) {
        return false;
      }

      const payload: WithFieldValue<FirestoreReadReceiptDocument> = {
        messageId,
        userId: authenticatedUserId,
        readAt: FieldValue.serverTimestamp(),
      };

      tx.create(receiptRef, payload);
      return true;
    });

    const finalReceiptSnap = await receiptRef.get();
    const stored = finalReceiptSnap.data();

    return {
      readReceipt: {
        id: receiptId,
        chatId,
        messageId: stored?.messageId ?? messageId,
        userId: stored?.userId ?? authenticatedUserId,
        readAt: serializeTimestamp(stored?.readAt) ?? new Date().toISOString(),
      },
      created,
    };
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    if (error instanceof FirebaseConfigurationError) {
      throw ApiError.internal('Messaging service is not configured');
    }

    throw ApiError.internal('Unable to mark message as read');
  }
};

export const updateLastSeen = async (
  authenticatedUserId: string,
  chatId: string,
  lastSeenMessageId: string,
): Promise<UpdateLastSeenResult> => {
  await assertChatMember(chatId, authenticatedUserId);

  try {
    const db = getFirestoreDb();
    const targetMessageRef = getMessageDoc(chatId, lastSeenMessageId);
    const lastSeenRef = getLastSeenDoc(chatId, authenticatedUserId);

    const txResult = await db.runTransaction(async (tx) => {
      const [targetMsgSnap, currentLastSeenSnap] = await Promise.all([
        tx.get(targetMessageRef),
        tx.get(lastSeenRef),
      ]);

      const targetMsgData = targetMsgSnap.data();
      if (!targetMsgSnap.exists || !targetMsgData?.createdAt) {
        throw ApiError.notFound('Message not found');
      }

      const currentData = currentLastSeenSnap.data();

      if (
        currentLastSeenSnap.exists &&
        currentData?.lastSeenMessageId &&
        currentData.lastSeenMessageId !== lastSeenMessageId
      ) {
        const currentMsgSnap = await tx.get(
          getMessageDoc(chatId, currentData.lastSeenMessageId),
        );
        const currentMsgData = currentMsgSnap.data();

        if (currentMsgSnap.exists && currentMsgData?.createdAt) {
          const orderDiff = compareMessageOrder(
            targetMsgData.createdAt,
            lastSeenMessageId,
            currentMsgData.createdAt,
            currentData.lastSeenMessageId,
          );

          if (orderDiff < 0) {
            return {
              updated: false,
              effectiveLastSeenMessageId: currentData.lastSeenMessageId,
            };
          }
        }
      }

      const payload: WithFieldValue<FirestoreLastSeenDocument> = {
        lastSeenMessageId,
        updatedAt: FieldValue.serverTimestamp(),
      };

      tx.set(lastSeenRef, payload);

      return {
        updated: true,
        effectiveLastSeenMessageId: lastSeenMessageId,
      };
    });

    const finalSnap = await lastSeenRef.get();
    const stored = finalSnap.data();

    return {
      lastSeen: {
        chatId,
        userId: authenticatedUserId,
        lastSeenMessageId:
          stored?.lastSeenMessageId ?? txResult.effectiveLastSeenMessageId,
        updatedAt:
          serializeTimestamp(stored?.updatedAt) ?? new Date().toISOString(),
      },
      updated: txResult.updated,
    };
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    if (error instanceof FirebaseConfigurationError) {
      throw ApiError.internal('Messaging service is not configured');
    }

    throw ApiError.internal('Unable to update last seen');
  }
};

export const editMessage = async (
  authenticatedUserId: string,
  chatId: string,
  messageId: string,
  text: string,
): Promise<SafeMessage> => {
  await assertChatMember(chatId, authenticatedUserId);

  try {
    const db = getFirestoreDb();
    const messageRef = getMessageDoc(chatId, messageId);

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(messageRef);
      const data = snap.data();

      if (!snap.exists || !data) {
        throw ApiError.notFound('Message not found');
      }

      if (data.senderId !== authenticatedUserId) {
        throw ApiError.forbidden('You can only edit your own messages');
      }

      if (data.deletedAt !== null && data.deletedAt !== undefined) {
        throw ApiError.conflict('Deleted messages cannot be edited');
      }

      tx.update(messageRef, {
        text,
        updatedAt: FieldValue.serverTimestamp(),
      });
    });

    const updatedSnap = await messageRef.get();
    const updatedData = updatedSnap.data();

    if (!updatedSnap.exists || !updatedData) {
      throw ApiError.notFound('Message not found');
    }

    return toSafeMessage(messageRef.id, chatId, updatedData);
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    if (error instanceof FirebaseConfigurationError) {
      throw ApiError.internal('Messaging service is not configured');
    }

    throw ApiError.internal('Unable to edit message');
  }
};

export const deleteMessage = async (
  authenticatedUserId: string,
  chatId: string,
  messageId: string,
): Promise<DeleteMessageResult> => {
  await assertChatMember(chatId, authenticatedUserId);

  try {
    const db = getFirestoreDb();
    const messageRef = getMessageDoc(chatId, messageId);

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(messageRef);
      const data = snap.data();

      if (!snap.exists || !data) {
        throw ApiError.notFound('Message not found');
      }

      if (data.senderId !== authenticatedUserId) {
        throw ApiError.forbidden('You can only delete your own messages');
      }

      if (data.deletedAt !== null && data.deletedAt !== undefined) {
        return;
      }

      tx.update(messageRef, {
        deletedAt: FieldValue.serverTimestamp(),
      });
    });

    const finalSnap = await messageRef.get();
    const finalData = finalSnap.data();

    if (!finalSnap.exists || !finalData) {
      throw ApiError.notFound('Message not found');
    }

    return {
      message: toSafeMessage(messageRef.id, chatId, finalData),
      deleted: true,
    };
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    if (error instanceof FirebaseConfigurationError) {
      throw ApiError.internal('Messaging service is not configured');
    }

    throw ApiError.internal('Unable to delete message');
  }
};

