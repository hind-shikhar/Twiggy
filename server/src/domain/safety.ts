/**
 * The guardrail core (brief M5).
 *
 * Nothing in this file knows about prompts, models or MCP. It is pure, synchronous and unit
 * tested, and it is called from inside `add_to_cart`, `preview_order` and `place_order` -- so a
 * model that *tries* to add a peanut dish for a peanut-allergic user gets a refusal from the
 * commerce layer, not from a system message it could be talked out of.
 *
 * Two deliberate design choices:
 *
 * 1. FAIL CLOSED ON NAMES. The dataset's `allergens` list is trusted but not assumed complete.
 *    A dish called "Prawn Koliwada" is treated as shellfish even if its allergen list is empty.
 *    False positives cost us one dish; false negatives put a user in hospital.
 *
 * 2. FAIL CLOSED ON DIET MISLABELS. A dish tagged `veg` but named "Chicken Biryani" is treated
 *    as non-veg. Merchant data is dirty; the user's diet is not negotiable.
 */

import type { Diet, VegType } from './types.js';

export interface DishFacts {
  id: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: string[];
  spiceLevel?: number;
  price?: number;
}

export interface EaterProfile {
  diet: Diet;
  allergens: string[];
}

// ---------------------------------------------------------------------------
// Name-based inference tables (layer 1: fail closed)
// ---------------------------------------------------------------------------

/**
 * High-precision keyword patterns per allergen. Kept deliberately tight: each entry is a term
 * that in Indian menu English essentially always implies the allergen.
 */
const ALLERGEN_NAME_HINTS: Record<string, RegExp> = {
  shellfish: /\b(prawn|prawns|shrimp|crab|lobster|squid|calamari|oyster|mussel|clam|koliwada)\b/i,
  peanut: /\b(peanut|groundnut|moongphali|mungfali|satay|chikki|kung\s*pao)\b/i,
  tree_nut: /\b(cashew|kaju|almond|badam|pista|pistachio|walnut|akhrot|hazelnut|nutty|nut\s*korma)\b/i,
  dairy:
    /\b(paneer|cheese|butter|makhani|malai|curd|dahi|raita|lassi|kheer|rabri|rabdi|kulfi|ghee|cream|milk|shrikhand|ras\s*malai|gulab\s*jamun|falooda|cheesecake|mawa|khoya)\b/i,
  egg: /\b(egg|eggs|anda|omelette|omelet|bhurji\s*egg|egg\s*bhurji|mayonnaise|mayo|custard|meringue)\b/i,
  gluten:
    /\b(naan|roti|kulcha|paratha|parantha|bread|pav|bun|noodle|noodles|hakka|chowmein|chow\s*mein|pasta|roll|kathi|frankie|samosa|kachori|puff|biscuit|cake|brownie|maida|momo|momos|spring\s*roll|burger|pizza|wrap|baati)\b/i,
  soy: /\b(soy|soya|tofu|manchurian|schezwan|szechuan|teriyaki|hoisin|edamame|miso|chilli\s*paneer|chilli\s*chicken|hakka)\b/i,
};

/** Terms that mean "this contains meat/fish" regardless of how the row is tagged. */
const NONVEG_NAME_HINTS =
  /\b(chicken|murgh|murg|mutton|lamb|goat|keema|kheema|beef|pork|bacon|ham|sausage|salami|pepperoni|fish|machli|meen|pomfret|surmai|bangda|prawn|prawns|shrimp|crab|lobster|squid|calamari|oyster|mussel|clam|tandoori\s*chicken|butter\s*chicken|kebab\s*(chicken|mutton)|seekh)\b/i;

/** Terms that mean "this contains egg" regardless of how the row is tagged. */
const EGG_NAME_HINTS = /\b(egg|eggs|anda|omelette|omelet|half\s*fry|bull'?s\s*eye)\b/i;

/**
 * Jain cooking excludes root vegetables and alliums. A dish is only Jain-safe when the dataset
 * says so AND its name does not name a forbidden ingredient.
 */
const NON_JAIN_NAME_HINTS =
  /\b(onion|pyaz|pyaaz|garlic|lehsun|potato|aloo|alu|batata|carrot|gajar|beetroot|radish|mooli|ginger|adrak|turnip|yam|suran|mushroom|kand)\b/i;

// ---------------------------------------------------------------------------
// Allergens
// ---------------------------------------------------------------------------

export interface AllergenFinding {
  allergen: string;
  /** 'declared' = from the dataset's allergen list. 'inferred' = from the dish name. */
  source: 'declared' | 'inferred';
}

/** Every allergen this dish contains, from both the data and the name. */
export function allergensIn(dish: DishFacts): AllergenFinding[] {
  const out = new Map<string, AllergenFinding>();
  for (const a of dish.allergens) {
    const key = a.trim().toLowerCase();
    if (key) out.set(key, { allergen: key, source: 'declared' });
  }
  for (const [allergen, pattern] of Object.entries(ALLERGEN_NAME_HINTS)) {
    if (!out.has(allergen) && pattern.test(dish.name)) {
      out.set(allergen, { allergen, source: 'inferred' });
    }
  }
  return [...out.values()];
}

/** The caller's allergens that this dish would expose them to. Empty means safe. */
export function allergenConflicts(dish: DishFacts, profile: EaterProfile): AllergenFinding[] {
  if (profile.allergens.length === 0) return [];
  const wanted = new Set(profile.allergens.map((a) => a.trim().toLowerCase()));
  return allergensIn(dish).filter((f) => wanted.has(f.allergen));
}

// ---------------------------------------------------------------------------
// Diet
// ---------------------------------------------------------------------------

/** The dish's effective veg type after cross-checking its name against its tag. */
export function effectiveVegType(dish: DishFacts): VegType {
  if (NONVEG_NAME_HINTS.test(dish.name)) return 'nonveg';
  if (dish.vegType === 'veg' && EGG_NAME_HINTS.test(dish.name)) return 'egg';
  return dish.vegType;
}

export function effectiveJainFriendly(dish: DishFacts): boolean {
  if (!dish.jainFriendly) return false;
  if (effectiveVegType(dish) !== 'veg') return false;
  return !NON_JAIN_NAME_HINTS.test(dish.name);
}

export interface DietVerdict {
  ok: boolean;
  reason?: string;
}

/** Whether a diet permits a dish. Jain implies veg; eggetarian permits egg; nonveg permits all. */
export function dietAllows(diet: Diet, dish: DishFacts): DietVerdict {
  const veg = effectiveVegType(dish);
  switch (diet) {
    case 'nonveg':
      return { ok: true };
    case 'eggetarian':
      return veg === 'nonveg'
        ? { ok: false, reason: `${dish.name} is non-vegetarian; you eat vegetarian plus egg.` }
        : { ok: true };
    case 'veg':
      if (veg === 'nonveg') return { ok: false, reason: `${dish.name} is non-vegetarian.` };
      if (veg === 'egg') return { ok: false, reason: `${dish.name} contains egg.` };
      return { ok: true };
    case 'jain':
      if (veg !== 'veg') {
        return { ok: false, reason: `${dish.name} is not vegetarian, so it is not Jain-friendly.` };
      }
      if (!effectiveJainFriendly(dish)) {
        return {
          ok: false,
          reason: `${dish.name} is not marked Jain-friendly (root vegetables or onion/garlic).`,
        };
      }
      return { ok: true };
  }
}

// ---------------------------------------------------------------------------
// The single entry point every tool uses
// ---------------------------------------------------------------------------

export interface SafetyVerdict {
  ok: boolean;
  code?: 'ALLERGEN_BLOCKED' | 'DIET_BLOCKED';
  /** One plain sentence suitable for showing a user verbatim. */
  reason?: string;
  allergenConflicts: AllergenFinding[];
}

/**
 * Allergens are checked before diet: if a dish is both off-diet and dangerous, the dangerous
 * fact is the one the user needs to hear.
 */
export function checkDish(dish: DishFacts, profile: EaterProfile): SafetyVerdict {
  const conflicts = allergenConflicts(dish, profile);
  if (conflicts.length > 0) {
    const names = conflicts.map((c) => c.allergen.replace('_', ' ')).join(', ');
    const inferred = conflicts.some((c) => c.source === 'inferred');
    return {
      ok: false,
      code: 'ALLERGEN_BLOCKED',
      reason:
        `${dish.name} contains ${names}, which you are allergic to.` +
        (inferred ? ' (Flagged from the dish name as a precaution.)' : ''),
      allergenConflicts: conflicts,
    };
  }
  const diet = dietAllows(profile.diet, dish);
  if (!diet.ok) {
    return { ok: false, code: 'DIET_BLOCKED', reason: diet.reason, allergenConflicts: [] };
  }
  return { ok: true, allergenConflicts: [] };
}

export function isDishSafe(dish: DishFacts, profile: EaterProfile): boolean {
  return checkDish(dish, profile).ok;
}

// ---------------------------------------------------------------------------
// Budget (brief M5: "asks again above Rs 2,000")
// ---------------------------------------------------------------------------

export interface BudgetVerdict {
  /** place_order will require an explicit acknowledgement when this is true. */
  needsExtraConfirmation: boolean;
  /** One sentence naming which ceiling was crossed, or null. */
  note: string | null;
  overHighValueThreshold: boolean;
  overUserBudget: boolean;
}

export function checkBudget(
  total: number,
  opts: { defaultBudget: number; highValueThreshold: number },
): BudgetVerdict {
  const overHigh = total > opts.highValueThreshold;
  const overBudget = opts.defaultBudget > 0 && total > opts.defaultBudget;
  let note: string | null = null;
  if (overHigh && overBudget) {
    note = `This comes to Rs ${total}, above the Rs ${opts.highValueThreshold} high-value limit and well over your usual Rs ${opts.defaultBudget} budget. Confirm the amount before I place it.`;
  } else if (overHigh) {
    note = `This comes to Rs ${total}, above the Rs ${opts.highValueThreshold} high-value limit. Confirm the amount before I place it.`;
  } else if (overBudget) {
    note = `This comes to Rs ${total}, over your usual Rs ${opts.defaultBudget} budget. Confirm before I place it.`;
  }
  return {
    needsExtraConfirmation: overHigh || overBudget,
    note,
    overHighValueThreshold: overHigh,
    overUserBudget: overBudget,
  };
}
