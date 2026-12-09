import type { RequestHandler } from 'express';
import { ApiError } from '../../utils/ApiError';
import * as chatService from './chat.service';
import {
  validateAddGroupMemberInput,
  validateChatIdParam,
  validateCreateDirectChatInput,
  validateCreateGroupChatInput,
  validateRemoveGroupMemberParams,
  validateUserIdParam,
} from './chat.validation';

export const createDirectChat: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication required');
    }

    const { recipientId } = validateCreateDirectChatInput(req.body);
    const result = await chatService.createOrGetDirectChat(
      req.user.id,
      recipientId,
    );

    res.status(result.created ? 201 : 200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const getUserChats: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication required');
    }

    const { userId } = validateUserIdParam(req.params);

    if (userId.toLowerCase() !== req.user.id.toLowerCase()) {
      throw ApiError.forbidden('You are not allowed to access another user\'s chats');
    }

    const chats = await chatService.getUserChats(req.user.id);

    res.status(200).json({
      success: true,
      data: {
        chats,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const createGroupChat: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication required');
    }

    const { memberIds } = validateCreateGroupChatInput(req.body);
    const chat = await chatService.createGroupChat(req.user.id, memberIds);

    res.status(201).json({
      success: true,
      data: {
        chat,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const addGroupMember: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication required');
    }

    const { chatId } = validateChatIdParam(req.params);
    const { userId } = validateAddGroupMemberInput(req.body);
    const result = await chatService.addGroupMember(
      req.user.id,
      chatId,
      userId,
    );

    res.status(201).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const removeGroupMember: RequestHandler = async (req, res, next) => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication required');
    }

    const { chatId, userId } = validateRemoveGroupMemberParams(req.params);
    const result = await chatService.removeGroupMember(
      req.user.id,
      chatId,
      userId,
    );

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

