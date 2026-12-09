import jwt, { type JwtPayload, type SignOptions } from 'jsonwebtoken';
import { env } from '../config/env';
import { ApiError } from './ApiError';

export const JWT_ALGORITHM = 'HS256' as const;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface VerifiedAccessTokenPayload {
  sub: string;
}

export const signAccessToken = (userId: string): string => {
  if (!UUID_REGEX.test(userId)) {
    throw ApiError.internal('Cannot sign token for invalid user identifier');
  }

  const options: SignOptions = {
    algorithm: JWT_ALGORITHM,
    subject: userId,
    expiresIn: env.jwt.expiresIn as SignOptions['expiresIn'],
  };

  return jwt.sign({}, env.jwt.secret, options);
};

export const verifyAccessToken = (
  token: string,
): VerifiedAccessTokenPayload => {
  if (!token || token.trim().length === 0) {
    throw ApiError.unauthorized('Invalid or expired authentication token');
  }

  let decoded: string | JwtPayload;
  try {
    decoded = jwt.verify(token, env.jwt.secret, {
      algorithms: [JWT_ALGORITHM],
    });
  } catch {
    throw ApiError.unauthorized('Invalid or expired authentication token');
  }

  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    typeof decoded.sub !== 'string' ||
    !UUID_REGEX.test(decoded.sub)
  ) {
    throw ApiError.unauthorized('Invalid or expired authentication token');
  }

  return { sub: decoded.sub };
};

