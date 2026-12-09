import type { RequestHandler } from 'express';
import { ApiError } from '../../utils/ApiError';
import * as messageService from './message.service';
import {
  validateChatAndMessageParams,
  validateChatIdParam,
  validateEditMessageInput,
  validateGetMessagesQuery,
  validateSendMessageInput,
  validateUpdateLastSeenInput,
} from './message.validation';

export const sendMessage: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication required');
    }

    const { chatId } = validateChatIdParam(req.params);
    const { text } = validateSendMessageInput(req.body);
    const message = await messageService.sendMessage(
      req.user.id,
      chatId,
      text,
    );

    res.status(201).json({
      success: true,
      data: {
        message,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const getMessages: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication required');
    }

    const { chatId } = validateChatIdParam(req.params);
    const { limit, cursor } = validateGetMessagesQuery(req.query);
    const result = await messageService.getMessages(
      req.user.id,
      chatId,
      limit,
      cursor,
    );

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const editMessage: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication required');
    }

    const { chatId, messageId } = validateChatAndMessageParams(req.params);
    const { text } = validateEditMessageInput(req.body);
    const message = await messageService.editMessage(
      req.user.id,
      chatId,
      messageId,
      text,
    );

    res.status(200).json({
      success: true,
      data: {
        message,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const deleteMessage: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication required');
    }

    const { chatId, messageId } = validateChatAndMessageParams(req.params);
    const result = await messageService.deleteMessage(
      req.user.id,
      chatId,
      messageId,
    );

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const markMessageAsRead: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication required');
    }

    const { chatId, messageId } = validateChatAndMessageParams(req.params);
    const result = await messageService.markMessageAsRead(
      req.user.id,
      chatId,
      messageId,
    );

    res.status(result.created ? 201 : 200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const updateLastSeen: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication required');
    }

    const { chatId } = validateChatIdParam(req.params);
    const { lastSeenMessageId } = validateUpdateLastSeenInput(req.body);
    const result = await messageService.updateLastSeen(
      req.user.id,
      chatId,
      lastSeenMessageId,
    );

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

