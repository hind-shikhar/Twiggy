import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { env } from '../env.js';

const ISSUER = 'twiggy';
const AUDIENCE = 'twiggy-api';
/** 30 days: long enough that a judge's MCP client does not get logged out mid-walkthrough. */
const TOKEN_TTL = '30d';

export interface TokenClaims {
  sub: string;
  email: string;
  eval?: boolean;
}

export function signAccessToken(claims: TokenClaims): string {
  return jwt.sign(claims, env.jwtSecret, {
    expiresIn: TOKEN_TTL,
    issuer: ISSUER,
    audience: AUDIENCE,
  });
}

/** Returns the claims, or null for anything we will not accept. Never throws. */
export function verifyAccessToken(token: string): TokenClaims | null {
  try {
    const decoded = jwt.verify(token, env.jwtSecret, {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ['HS256'],
    });
    if (typeof decoded === 'string' || !decoded.sub) return null;
    return { sub: String(decoded.sub), email: String(decoded.email ?? ''), eval: Boolean((decoded as Record<string, unknown>).eval) };
  } catch {
    return null;
  }
}

/** Accepts "Bearer xyz", "bearer xyz" or a bare token, and tolerates stray whitespace. */
export function extractBearer(header: string | undefined | null): string | null {
  if (!header) return null;
  const value = header.trim();
  const m = /^bearer\s+(.+)$/i.exec(value);
  const token = (m ? m[1] : value).trim();
  return token.length > 0 ? token : null;
}

const BCRYPT_ROUNDS = 10;

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_ROUNDS);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(plain, hash);
  } catch {
    return false;
  }
}
