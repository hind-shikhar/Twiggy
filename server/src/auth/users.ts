import { randomBytes } from 'node:crypto';
import { prisma, parseList, stringifyList } from '../db.js';
import { ToolError, type Diet, DIETS, ALLERGENS } from '../domain/types.js';
import { centroidFor } from '../domain/geo.js';
import { hashPassword, signAccessToken, verifyPassword } from './tokens.js';

export interface ResolvedProfile {
  userId: string;
  diet: Diet;
  allergens: string[];
  defaultBudget: number;
  addressLine: string;
  city: string;
  lat: number;
  lng: number;
  notes: string;
}

/** Normalises whatever a caller sent into vocabulary the domain layer understands. */
export function normaliseDiet(input: unknown): Diet {
  const raw = String(input ?? '').trim().toLowerCase();
  const aliases: Record<string, Diet> = {
    veg: 'veg',
    vegetarian: 'veg',
    jain: 'jain',
    eggetarian: 'eggetarian',
    egg: 'eggetarian',
    eggitarian: 'eggetarian',
    nonveg: 'nonveg',
    'non-veg': 'nonveg',
    'non veg': 'nonveg',
    nonvegetarian: 'nonveg',
    'non-vegetarian': 'nonveg',
  };
  const hit = aliases[raw];
  if (hit) return hit;
  if ((DIETS as readonly string[]).includes(raw)) return raw as Diet;
  return 'nonveg';
}

/** Keeps only allergens we actually model, so a typo cannot silently disable protection. */
export function normaliseAllergens(input: unknown): string[] {
  const list = Array.isArray(input) ? input : [];
  const aliases: Record<string, string> = {
    milk: 'dairy',
    lactose: 'dairy',
    nuts: 'tree_nut',
    treenut: 'tree_nut',
    'tree nut': 'tree_nut',
    'tree-nut': 'tree_nut',
    groundnut: 'peanut',
    peanuts: 'peanut',
    wheat: 'gluten',
    seafood: 'shellfish',
    prawn: 'shellfish',
    shrimp: 'shellfish',
    eggs: 'egg',
    soya: 'soy',
  };
  const out = new Set<string>();
  const unknown: string[] = [];
  for (const raw of list) {
    const key = String(raw).trim().toLowerCase().replace(/\s+/g, ' ');
    const mapped = aliases[key] ?? key.replace(/\s|-/g, '_');
    if ((ALLERGENS as readonly string[]).includes(mapped)) out.add(mapped);
    else if (key) unknown.push(key);
  }
  if (unknown.length > 0) {
    // Loud, because silently dropping an allergen is the worst failure this system can have.
    console.warn(`[profile] ignoring unmodelled allergen(s): ${unknown.join(', ')}`);
  }
  return [...out];
}

export interface ProfileInput {
  diet?: unknown;
  allergens?: unknown;
  city?: unknown;
  budget?: unknown;
  default_budget?: unknown;
  address_line?: unknown;
  lat?: unknown;
  lng?: unknown;
  notes?: unknown;
}

function profileData(input: ProfileInput) {
  const city = String(input.city ?? 'Bengaluru').trim() || 'Bengaluru';
  const centre = centroidFor(city);
  const budgetRaw = input.default_budget ?? input.budget;
  const budget = Number(budgetRaw);
  return {
    diet: normaliseDiet(input.diet),
    allergens: stringifyList(normaliseAllergens(input.allergens)),
    defaultBudget: Number.isFinite(budget) && budget > 0 ? Math.round(budget) : 500,
    city,
    addressLine:
      String(input.address_line ?? '').trim() || `Flat 101, 1st Main, ${city}`,
    lat: Number.isFinite(Number(input.lat)) && input.lat !== undefined ? Number(input.lat) : centre.lat,
    lng: Number.isFinite(Number(input.lng)) && input.lng !== undefined ? Number(input.lng) : centre.lng,
  };
}

export async function createUser(args: {
  email: string;
  password: string;
  name?: string;
  profile?: ProfileInput;
  isEvalUser?: boolean;
}) {
  const email = args.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw new ToolError('INVALID_INPUT', 'That does not look like an email address.', {}, 400);
  }
  if (args.password.length < 8) {
    throw new ToolError('INVALID_INPUT', 'Password must be at least 8 characters.', {}, 400);
  }
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    throw new ToolError('INVALID_INPUT', 'An account with that email already exists.', {}, 409);
  }

  const user = await prisma.user.create({
    data: {
      email,
      name: args.name?.trim() || email.split('@')[0],
      passwordHash: await hashPassword(args.password),
      isEvalUser: Boolean(args.isEvalUser),
      profile: { create: profileData(args.profile ?? {}) },
    },
    include: { profile: true },
  });
  return user;
}

export async function login(email: string, password: string) {
  const user = await prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
    include: { profile: true },
  });
  // Same error either way: do not leak which emails are registered.
  const fail = () =>
    new ToolError('UNAUTHENTICATED', 'Email or password is incorrect.', {}, 401);
  if (!user) {
    // Burn comparable time so response latency does not reveal account existence.
    await verifyPassword(password, '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv');
    throw fail();
  }
  if (!(await verifyPassword(password, user.passwordHash))) throw fail();
  return user;
}

export async function updateProfile(userId: string, input: ProfileInput) {
  const current = await prisma.profile.findUnique({ where: { userId } });
  if (!current) throw new ToolError('UNAUTHENTICATED', 'No profile for this user.', {}, 404);

  // Partial update: only overwrite what the caller actually sent.
  const data: Record<string, unknown> = {};
  if (input.diet !== undefined) data.diet = normaliseDiet(input.diet);
  if (input.allergens !== undefined) data.allergens = stringifyList(normaliseAllergens(input.allergens));
  const budgetRaw = input.default_budget ?? input.budget;
  if (budgetRaw !== undefined && Number.isFinite(Number(budgetRaw))) {
    data.defaultBudget = Math.max(0, Math.round(Number(budgetRaw)));
  }
  if (input.address_line !== undefined) data.addressLine = String(input.address_line).trim();
  if (input.notes !== undefined) data.notes = String(input.notes).slice(0, 2000);
  if (input.city !== undefined) {
    const city = String(input.city).trim();
    data.city = city;
    const centre = centroidFor(city);
    if (input.lat === undefined) data.lat = centre.lat;
    if (input.lng === undefined) data.lng = centre.lng;
  }
  if (input.lat !== undefined && Number.isFinite(Number(input.lat))) data.lat = Number(input.lat);
  if (input.lng !== undefined && Number.isFinite(Number(input.lng))) data.lng = Number(input.lng);

  return prisma.profile.update({ where: { userId }, data });
}

/**
 * Brief, required contract: POST /api/eval/token must mint a *fresh* user for an arbitrary
 * profile and return a token usable as the MCP bearer. Each call is a clean slate -- no cart, no
 * order history, no cross-contamination between graded tasks.
 */
export async function createEvalUser(profile: ProfileInput) {
  const suffix = randomBytes(6).toString('hex');
  const user = await createUser({
    email: `eval-${suffix}@twiggy.test`,
    password: randomBytes(18).toString('hex'),
    // Shown to friends on a group-order page, so it has to read like a person.
    name: 'Guest',
    profile,
    isEvalUser: true,
  });
  return { user, token: signAccessToken({ sub: user.id, email: user.email, eval: true }) };
}

export async function loadProfile(userId: string): Promise<ResolvedProfile> {
  const p = await prisma.profile.findUnique({ where: { userId } });
  if (!p) throw new ToolError('UNAUTHENTICATED', 'No profile for this user.', {}, 404);
  return {
    userId,
    diet: normaliseDiet(p.diet),
    allergens: parseList(p.allergens),
    defaultBudget: p.defaultBudget,
    addressLine: p.addressLine,
    city: p.city,
    lat: p.lat,
    lng: p.lng,
    notes: p.notes,
  };
}

export function publicProfile(p: ResolvedProfile) {
  return {
    diet: p.diet,
    allergens: p.allergens,
    city: p.city,
    address_line: p.addressLine,
    default_budget: p.defaultBudget,
    lat: p.lat,
    lng: p.lng,
  };
}
