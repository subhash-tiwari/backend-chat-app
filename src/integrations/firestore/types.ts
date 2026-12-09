import type { FieldValue, Timestamp } from 'firebase-admin/firestore';

export interface FirestoreMessageDocument {
  senderId: string;
  text: string;
  createdAt: Timestamp;
  updatedAt: Timestamp | null;
  deletedAt: Timestamp | null;
}

export interface FirestoreMessageWriteDocument {
  senderId: string;
  text: string;
  createdAt: FieldValue | Timestamp;
  updatedAt: Timestamp | null;
  deletedAt: Timestamp | null;
}

export interface FirestoreReadReceiptDocument {
  messageId: string;
  userId: string;
  readAt: Timestamp;
}

export interface FirestoreReadReceiptWriteDocument {
  messageId: string;
  userId: string;
  readAt: FieldValue | Timestamp;
}

export interface FirestoreLastSeenDocument {
  lastSeenMessageId: string;
  updatedAt: Timestamp;
}

export interface FirestoreLastSeenWriteDocument {
  lastSeenMessageId: string;
  updatedAt: FieldValue | Timestamp;
}

