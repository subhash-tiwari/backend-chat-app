import type { RequestHandler } from 'express';
import { ApiError } from '../../utils/ApiError';
import * as authService from './auth.service';
import {
  validateLoginInput,
  validateRegisterInput,
} from './auth.validation';

export const register: RequestHandler = async (req, res, next) => {
  try {
    const payload = validateRegisterInput(req.body);
    const user = await authService.register(payload);

    res.status(201).json({
      success: true,
      data: {
        user,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const login: RequestHandler = async (req, res, next) => {
  try {
    const payload = validateLoginInput(req.body);
    const result = await authService.login(payload);

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const getMe: RequestHandler = (req, res, next) => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication required');
    }

    res.status(200).json({
      success: true,
      data: {
        user: req.user,
      },
    });
  } catch (error) {
    next(error);
  }
};
