import type { RequestHandler } from 'express';
import { User } from '../database/models/user.model';
import { ApiError } from '../utils/ApiError';
import { verifyAccessToken } from '../utils/jwt';

const extractBearerToken = (authorizationHeader: unknown): string => {
  if (typeof authorizationHeader !== 'string') {
    throw ApiError.unauthorized('Authentication required');
  }

  const parts = authorizationHeader.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1]) {
    throw ApiError.unauthorized('Invalid or expired authentication token');
  }

  return parts[1];
};

export const authenticate: RequestHandler = async (req, _res, next) => {
  try {
    const token = extractBearerToken(req.headers.authorization);
    const { sub } = verifyAccessToken(token);

    const user = await User.findByPk(sub, {
      attributes: ['id', 'name', 'email', 'createdAt', 'updatedAt'],
    });

    if (!user) {
      throw ApiError.unauthorized('Authentication required');
    }

    req.user = {
      id: user.id,
      name: user.name,
      email: user.email,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };

    next();
  } catch (error) {
    next(error);
  }
};

