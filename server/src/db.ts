import { PrismaClient } from '@prisma/client';
import { env } from './env.js';

/**
 * Single Prisma instance. `globalThis` cache keeps tsx --watch from opening a new pool on
 * every reload.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: env.isProd ? ['warn', 'error'] : ['warn', 'error'],
  });

if (!env.isProd) globalForPrisma.prisma = prisma;

/** SQLite has no array columns, so list fields are stored as JSON text. */
export function parseList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function stringifyList(list: readonly string[]): string {
  return JSON.stringify([...new Set(list.map((s) => s.trim().toLowerCase()).filter(Boolean))]);
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
