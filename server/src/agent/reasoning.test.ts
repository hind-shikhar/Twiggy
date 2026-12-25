import { describe, expect, it } from 'vitest';
import { stripReasoning, trimEchoedTail } from './reasoning.js';

/* The leaking replies below are verbatim from real eval runs, not invented. */
describe('stripReasoning', () => {
  it('leaves an ordinary reply alone', () => {
    const reply = 'In your cart: Paneer Butter Masala x10. Total Rs 2,860. Shall I place it?';
    expect(stripReasoning(reply)).toBe(reply);
  });

  it('leaves a numbered list of DISHES alone, which is not reasoning', () => {
    const reply = 'I found two options:\n1. Kadai Paneer, Rs 240\n2. Paneer Butter Masala, Rs 260\nWhich would you like?';
    expect(stripReasoning(reply)).toBe(reply);
  });

  it('drops a reply that is nothing but thinking', () => {
    const reply =
      "Thinking Process:\n\n1. **Analyze the user's input**: The user said yes.\n2. **Check Diner Profile**: Vegetarian.";
    expect(stripReasoning(reply)).toBe('');
  });

  it('keeps the sentence the model finally addressed to the diner', () => {
    const reply =
      "Thinking Process:\n1. **Analyze the user's input**: They want ten.\n2. **Determine the dish**: Paneer Butter Masala.\n\nI have added 10 Paneer Butter Masala, Rs 2,600 in total. Shall I place it?";
    expect(stripReasoning(reply)).toBe('I have added 10 Paneer Butter Masala, Rs 2,600 in total. Shall I place it?');
  });

  it('refuses to hand over a fragment', () => {
    expect(stripReasoning('Thinking Process:\n1. **Analyze** the order\n\nOk')).toBe('');
  });

  it('handles an empty or blank reply', () => {
    expect(stripReasoning('')).toBe('');
    expect(stripReasoning('   \n  ')).toBe('');
  });
});

describe('trimEchoedTail', () => {
  const asked = 'add one pani puri to my cart';

  it('drops the dish name echoed after the closing question', () => {
    expect(trimEchoedTail('Shall I place the order? pani puri', asked)).toBe('Shall I place the order?');
    expect(trimEchoedTail('Shall I place the order?\npani puri', asked)).toBe('Shall I place the order?');
  });

  it('keeps real text after a question', () => {
    for (const reply of [
      'Shall I place the order? Say yes.',
      'Shall I place the order? Just say yes',
      'Shall I place the order? 😋',
      'Shall I place the order?',
    ]) {
      expect(trimEchoedTail(reply, asked)).toBe(reply);
    }
  });
});
