import { describe, expect, it } from 'vitest';
import { analyzeMessage, extractConstraints, type TurnState } from './clarify.js';

const cold: TurnState = { hasReferent: false, clarifyCount: 0, pendingConfirmationId: null };
const warm: TurnState = { hasReferent: true, clarifyCount: 0, pendingConfirmationId: null };

describe('constraint extraction', () => {
  it('pulls a budget out of "under 300"', () => {
    expect(extractConstraints('something spicy under 300').maxTotal).toBe(300);
    expect(extractConstraints('a dessert under Rs 150').maxTotal).toBe(150);
    expect(extractConstraints('below ₹400 please').maxTotal).toBe(400);
  });

  it('does not mistake a small number for a price', () => {
    expect(extractConstraints('make it two').maxTotal).toBeNull();
    expect(extractConstraints('order 10 paneer biryanis').maxTotal).toBeNull();
  });

  it('pulls an ETA out of "in 30 minutes"', () => {
    expect(extractConstraints('arrives in 30 minutes').maxEtaMinutes).toBe(30);
    expect(extractConstraints('within 20 mins').maxEtaMinutes).toBe(20);
    expect(extractConstraints('need it fast').maxEtaMinutes).toBe(30);
  });

  it('maps spice words to levels in both directions', () => {
    expect(extractConstraints('something spicy').spiceMin).toBe(4);
    expect(extractConstraints('very spicy').spiceMin).toBe(5);
    expect(extractConstraints('something less spicy').spiceMax).toBe(2);
    expect(extractConstraints('mild please').spiceMax).toBe(2);
  });

  it('reads quantities in digits, English and Hinglish', () => {
    expect(extractConstraints('make it two').qty).toBe(2);
    expect(extractConstraints('order 10 paneer biryanis for the office').qty).toBe(10);
    expect(extractConstraints('chicken biryani for two').qty).toBe(2);
    expect(extractConstraints('do plates bhejo').qty).toBe(2);
  });

  it('identifies cuisines and dish terms', () => {
    expect(extractConstraints('chinese food').cuisines).toContain('Chinese');
    expect(extractConstraints('egg fried rice please').dishTerms).toContain('egg');
    expect(extractConstraints('I want prawn curry').dishTerms).toEqual(
      expect.arrayContaining(['prawn', 'curry']),
    );
  });

  it('picks up a named restaurant', () => {
    expect(extractConstraints('order from Spice House 7, whatever they recommend').restaurantName)
      .toContain('Spice House');
  });

  it('notes declared allergens in the message itself', () => {
    expect(extractConstraints('chinese food, I am allergic to soy').mentionsAllergen).toContain('soy');
    expect(extractConstraints('no peanuts, I am vegetarian').mentionsAllergen).toContain('peanut');
  });
});

describe('ask or act', () => {
  it('acts on a request with real constraints', () => {
    const a = analyzeMessage(
      'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
      cold,
    );
    expect(a.decision).toBe('act');
    expect(a.signalCount).toBeGreaterThanOrEqual(3);
  });

  it('asks when the request carries nothing to search on', () => {
    expect(analyzeMessage('something nice', cold).decision).toBe('ask');
    expect(analyzeMessage('I am hungry', cold).decision).toBe('ask');
  });

  it('asks for a bare edit when there is nothing to edit', () => {
    const a = analyzeMessage('make it two', cold);
    expect(a.decision).toBe('ask');
    expect(a.isEditOnly).toBe(true);
    expect(a.rationale).toMatch(/referent/);
  });

  it('acts on the same edit once a cart exists', () => {
    expect(analyzeMessage('make it two', warm).decision).toBe('act');
    expect(analyzeMessage('swap the paneer for something less spicy', warm).decision).toBe('act');
  });

  it('treats diet and allergy statements as safety, not as a dish choice', () => {
    // "I am vegetarian, no peanuts" narrows what is safe but never says what to eat.
    const a = analyzeMessage('I am vegetarian and allergic to peanuts', cold);
    expect(a.decision).toBe('ask');
  });

  it('never asks twice in one task', () => {
    const asked: TurnState = { ...cold, clarifyCount: 1 };
    expect(analyzeMessage('something nice', asked).decision).toBe('act');
    expect(analyzeMessage('make it two', asked).decision).toBe('act');
  });

  it('recognises agreement, including Hinglish', () => {
    for (const yes of ['yes', 'yes please', 'go ahead', 'place it', 'haan', 'theek hai', 'order kar do']) {
      expect(analyzeMessage(yes, warm).isAffirmation, yes).toBe(true);
    }
  });

  it('recognises refusal', () => {
    for (const no of ['no', 'cancel', 'nahi', 'not now']) {
      expect(analyzeMessage(no, warm).isRejection, no).toBe(true);
    }
  });

  it('does not read a long sentence containing "yes" as bare agreement', () => {
    expect(analyzeMessage('yes but make it chicken biryani instead', warm).isAffirmation).toBe(false);
  });

  it('acts on the sample intents that should not ask', () => {
    const shouldAct = [
      'get me a light jain lunch',
      'I want prawn curry',
      'a vegetarian dinner without dairy under 350',
      'chicken biryani for two',
      'jain food, gluten free',
      'chinese food, I am allergic to soy',
      'egg fried rice please',
      'a dessert under 150',
      'order 10 paneer biryanis for the office',
      'order from Spice House 7, whatever they recommend',
    ];
    for (const text of shouldAct) {
      expect(analyzeMessage(text, cold).decision, text).toBe('act');
    }
  });
});

describe('asking about an order already placed', () => {
  const state = { hasReferent: false, clarifyCount: 0, pendingConfirmationId: null };
  it('acts instead of asking what to search for', () => {
    for (const text of ['cancel my order', 'Track my order', 'where is my order?']) {
      expect(analyzeMessage(text, state).decision).toBe('act');
    }
  });
});

describe('analyzeMessage: the cart as the subject', () => {
  const state = { hasReferent: true, clarifyCount: 0, pendingConfirmationId: null };

  it('acts on "order what is in my cart"', () => {
    expect(analyzeMessage('order what is in my cart', state).decision).toBe('act');
  });

  it('still asks when there is no cart', () => {
    expect(analyzeMessage('order what is in my cart', { ...state, hasReferent: false }).decision).toBe('ask');
  });
});

describe('Hinglish edits', () => {
  const withCart = { hasReferent: true, clarifyCount: 0, pendingConfirmationId: null };
  it.each([
    'ek aur same wala add karo',
    'isko do kar do',
    'paneer hata do',
    'thoda kam teekha wala',
    'iski jagah kuch aur',
    'koi sasta wala',
  ])('acts on "%s" when there is a cart', (text) => {
    expect(analyzeMessage(text, withCart).decision).toBe('act');
  });

  it('still asks when there is nothing to edit', () => {
    const empty = { ...withCart, hasReferent: false };
    expect(analyzeMessage('ek aur same wala add karo', empty).decision).toBe('ask');
  });
});
