import type {
  CollectionReference,
  DocumentReference,
  Firestore,
} from 'firebase-admin/firestore';
import { getFirestoreClient } from '../../config/firebase';
import {
  FIRESTORE_COLLECTIONS,
  buildReadReceiptId,
  getChatCollectionPath,
  getLastSeenCollectionPath,
  getLastSeenDocPath,
  getMessageDocPath,
  getMessagesCollectionPath,
  getReadReceiptDocPath,
  getReadReceiptsCollectionPath,
} from './collections';
import type {
  FirestoreLastSeenDocument,
  FirestoreLastSeenWriteDocument,
  FirestoreMessageDocument,
  FirestoreMessageWriteDocument,
  FirestoreReadReceiptDocument,
  FirestoreReadReceiptWriteDocument,
} from './types';

export const getFirestoreDb = (): Firestore => getFirestoreClient();

export const getMessagesCollection = (
  chatId: string,
): CollectionReference<FirestoreMessageDocument> =>
  getFirestoreDb().collection(
    getMessagesCollectionPath(chatId),
  ) as CollectionReference<FirestoreMessageDocument>;

export const getMessageDoc = (
  chatId: string,
  messageId: string,
): DocumentReference<FirestoreMessageDocument> =>
  getFirestoreDb().doc(
    getMessageDocPath(chatId, messageId),
  ) as DocumentReference<FirestoreMessageDocument>;

export const getReadReceiptsCollection = (
  chatId: string,
): CollectionReference<FirestoreReadReceiptDocument> =>
  getFirestoreDb().collection(
    getReadReceiptsCollectionPath(chatId),
  ) as CollectionReference<FirestoreReadReceiptDocument>;

export const getReadReceiptDoc = (
  chatId: string,
  messageId: string,
  userId: string,
): DocumentReference<FirestoreReadReceiptDocument> =>
  getFirestoreDb().doc(
    getReadReceiptDocPath(chatId, messageId, userId),
  ) as DocumentReference<FirestoreReadReceiptDocument>;

export const getLastSeenCollection = (
  chatId: string,
): CollectionReference<FirestoreLastSeenDocument> =>
  getFirestoreDb().collection(
    getLastSeenCollectionPath(chatId),
  ) as CollectionReference<FirestoreLastSeenDocument>;

export const getLastSeenDoc = (
  chatId: string,
  userId: string,
): DocumentReference<FirestoreLastSeenDocument> =>
  getFirestoreDb().doc(
    getLastSeenDocPath(chatId, userId),
  ) as DocumentReference<FirestoreLastSeenDocument>;

export {
  FIRESTORE_COLLECTIONS,
  buildReadReceiptId,
  getChatCollectionPath,
  getMessagesCollectionPath,
  getMessageDocPath,
  getReadReceiptsCollectionPath,
  getReadReceiptDocPath,
  getLastSeenCollectionPath,
  getLastSeenDocPath,
};

export type {
  FirestoreMessageDocument,
  FirestoreMessageWriteDocument,
  FirestoreReadReceiptDocument,
  FirestoreReadReceiptWriteDocument,
  FirestoreLastSeenDocument,
  FirestoreLastSeenWriteDocument,
};

