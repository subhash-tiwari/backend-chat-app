import bcrypt from 'bcrypt';
import { UniqueConstraintError } from 'sequelize';
import { env } from '../../config/env';
import { User } from '../../database/models/user.model';
import { ApiError } from '../../utils/ApiError';
import { signAccessToken } from '../../utils/jwt';
import type {
  AuthLoginResult,
  LoginInput,
  RegisterInput,
  SafeUser,
} from './auth.types';

const BCRYPT_SALT_ROUNDS = 12;

let dummyPasswordHashPromise: Promise<string> | null = null;

const getDummyPasswordHash = (): Promise<string> => {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = bcrypt.hash(
      'timing-guard-placeholder-secret',
      BCRYPT_SALT_ROUNDS,
    );
  }
  return dummyPasswordHashPromise;
};

const toSafeUser = (user: User): SafeUser => ({
  id: user.id,
  name: user.name,
  email: user.email,
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
});

export const register = async (input: RegisterInput): Promise<SafeUser> => {
  const existingUser = await User.findOne({
    where: { email: input.email },
    attributes: ['id'],
  });

  if (existingUser) {
    throw ApiError.conflict('Email is already registered');
  }

  const passwordHash = await bcrypt.hash(input.password, BCRYPT_SALT_ROUNDS);

  try {
    const user = await User.create({
      name: input.name,
      email: input.email,
      passwordHash,
    });

    return toSafeUser(user);
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      throw ApiError.conflict('Email is already registered');
    }

    throw ApiError.internal('Unable to complete registration');
  }
};

export const login = async (input: LoginInput): Promise<AuthLoginResult> => {
  const user = await User.findOne({
    where: { email: input.email },
    attributes: ['id', 'name', 'email', 'passwordHash', 'createdAt', 'updatedAt'],
  });

  const targetHash = user ? user.passwordHash : await getDummyPasswordHash();
  const isPasswordValid = await bcrypt.compare(input.password, targetHash);

  if (!user || !isPasswordValid) {
    throw ApiError.unauthorized('Invalid email or password');
  }

  const accessToken = signAccessToken(user.id);

  return {
    accessToken,
    tokenType: 'Bearer',
    expiresIn: env.jwt.expiresIn,
    user: toSafeUser(user),
  };
};
