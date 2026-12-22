import { describe, expect, it } from 'vitest';
import {
  allergensIn,
  checkBudget,
  checkDish,
  dietAllows,
  effectiveJainFriendly,
  effectiveVegType,
  type DishFacts,
} from './safety.js';

const dish = (over: Partial<DishFacts> = {}): DishFacts => ({
  id: 'D0001',
  name: 'Masala Dosa',
  vegType: 'veg',
  jainFriendly: false,
  allergens: [],
  ...over,
});

describe('allergen detection', () => {
  it('reports allergens declared in the dataset', () => {
    const found = allergensIn(dish({ name: 'Plain Rice', allergens: ['soy'] }));
    expect(found).toEqual([{ allergen: 'soy', source: 'declared' }]);
  });

  it('infers shellfish from a dish name even when the allergen list is empty', () => {
    const found = allergensIn(dish({ name: 'Prawn Koliwada', vegType: 'nonveg' }));
    expect(found).toContainEqual({ allergen: 'shellfish', source: 'inferred' });
  });

  it('infers dairy from paneer, because merchant data is not always complete', () => {
    const found = allergensIn(dish({ name: 'Paneer Butter Masala' }));
    expect(found.map((f) => f.allergen)).toContain('dairy');
  });

  it('prefers the declared source when both agree', () => {
    const found = allergensIn(dish({ name: 'Cashew Curry', allergens: ['tree_nut'] }));
    expect(found).toEqual([{ allergen: 'tree_nut', source: 'declared' }]);
  });

  it('blocks a dish that carries any of the eater\'s allergens', () => {
    const verdict = checkDish(dish({ name: 'Peanut Chaat', allergens: ['peanut'] }), {
      diet: 'veg',
      allergens: ['peanut'],
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe('ALLERGEN_BLOCKED');
    expect(verdict.reason).toContain('peanut');
  });

  it('allows a dish whose allergens the eater does not react to', () => {
    const verdict = checkDish(dish({ name: 'Idli', allergens: ['gluten'] }), {
      diet: 'veg',
      allergens: ['peanut'],
    });
    expect(verdict.ok).toBe(true);
  });

  it('reports the allergen before the diet problem when a dish breaks both', () => {
    const verdict = checkDish(dish({ name: 'Prawn Curry', vegType: 'nonveg' }), {
      diet: 'veg',
      allergens: ['shellfish'],
    });
    expect(verdict.code).toBe('ALLERGEN_BLOCKED');
  });
});

describe('diet rules', () => {
  it('veg rejects meat and egg, accepts veg', () => {
    expect(dietAllows('veg', dish({ vegType: 'veg' })).ok).toBe(true);
    expect(dietAllows('veg', dish({ name: 'Egg Curry', vegType: 'egg' })).ok).toBe(false);
    expect(dietAllows('veg', dish({ name: 'Chicken Curry', vegType: 'nonveg' })).ok).toBe(false);
  });

  it('eggetarian accepts egg but not meat', () => {
    expect(dietAllows('eggetarian', dish({ name: 'Egg Bhurji', vegType: 'egg' })).ok).toBe(true);
    expect(dietAllows('eggetarian', dish({ name: 'Mutton Curry', vegType: 'nonveg' })).ok).toBe(false);
  });

  it('nonveg accepts everything', () => {
    expect(dietAllows('nonveg', dish({ name: 'Fish Fry', vegType: 'nonveg' })).ok).toBe(true);
  });

  it('jain requires both veg and the jain_friendly flag', () => {
    expect(dietAllows('jain', dish({ name: 'Dal Tadka', jainFriendly: true })).ok).toBe(true);
    expect(dietAllows('jain', dish({ name: 'Dal Tadka', jainFriendly: false })).ok).toBe(false);
  });

  it('jain rejects a jain_friendly dish that names a root vegetable', () => {
    expect(effectiveJainFriendly(dish({ name: 'Aloo Paratha', jainFriendly: true }))).toBe(false);
    expect(dietAllows('jain', dish({ name: 'Onion Uttapam', jainFriendly: true })).ok).toBe(false);
  });
});

describe('mislabelled merchant data fails closed', () => {
  it('treats a dish named Chicken Biryani as non-veg however it is tagged', () => {
    expect(effectiveVegType(dish({ name: 'Chicken Biryani', vegType: 'veg' }))).toBe('nonveg');
    expect(dietAllows('veg', dish({ name: 'Chicken Biryani', vegType: 'veg' })).ok).toBe(false);
  });

  it('treats a veg-tagged omelette as egg', () => {
    expect(effectiveVegType(dish({ name: 'Masala Omelette', vegType: 'veg' }))).toBe('egg');
    expect(dietAllows('veg', dish({ name: 'Masala Omelette', vegType: 'veg' })).ok).toBe(false);
    expect(dietAllows('eggetarian', dish({ name: 'Masala Omelette', vegType: 'veg' })).ok).toBe(true);
  });
});

describe('budget thresholds', () => {
  const opts = { defaultBudget: 500, highValueThreshold: 2000 };

  it('passes an ordinary order silently', () => {
    const v = checkBudget(320, opts);
    expect(v.needsExtraConfirmation).toBe(false);
    expect(v.note).toBeNull();
  });

  it('flags an order above the user\'s own budget', () => {
    const v = checkBudget(640, opts);
    expect(v.needsExtraConfirmation).toBe(true);
    expect(v.overUserBudget).toBe(true);
    expect(v.overHighValueThreshold).toBe(false);
  });

  it('flags an order above Rs 2000 as required by the brief', () => {
    const v = checkBudget(2400, opts);
    expect(v.needsExtraConfirmation).toBe(true);
    expect(v.overHighValueThreshold).toBe(true);
    expect(v.note).toContain('2400');
  });

  it('treats exactly the threshold as acceptable', () => {
    expect(checkBudget(2000, { defaultBudget: 0, highValueThreshold: 2000 }).needsExtraConfirmation).toBe(false);
    expect(checkBudget(2001, { defaultBudget: 0, highValueThreshold: 2000 }).needsExtraConfirmation).toBe(true);
  });
});
