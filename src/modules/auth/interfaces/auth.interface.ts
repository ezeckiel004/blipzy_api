export interface JwtPayload {
  sub: string;
  email: string;
  role: string;
  plan: string;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

export interface UserResponse {
  id: string;
  email: string;
  name: string | null;
  role: string;
  plan: string;
  isEmailVerified: boolean;
  avatarUrl: string | null;
  createdAt: Date;
}
