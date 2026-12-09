export interface SafeUser {
  id: string;
  name: string;
  email: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface AuthLoginResult {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: string | number;
  user: SafeUser;
}

