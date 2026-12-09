import type { RequestHandler } from 'express';
import { ApiError } from '../utils/ApiError';

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(
    new ApiError(404, `Route ${req.method} ${req.path} not found`, {
      code: 'NOT_FOUND',
    }),
  );
};

