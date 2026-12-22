/**
 * Routing.
 *
 * Four tabs and one dynamic route did not justify pulling in React Router, so the whole surface is
 * forty lines of our own -- which means it needs its own tests. The group-order link matters most:
 * it is the one route a stranger follows, and matching it loosely would hand someone else's cart to
 * anything that looked vaguely like a share code.
 */

import { describe, expect, it } from 'vitest';
import { hrefFor, parseRoute } from './router';

const CODE = 'a'.repeat(32);

describe('parsing a path', () => {
  it('sends an unknown path to the conversation', () => {
    expect(parseRoute('/')).toEqual({ name: 'chat' });
    expect(parseRoute('/nonsense')).toEqual({ name: 'chat' });
  });

  it('knows the four tabs', () => {
    expect(parseRoute('/browse')).toEqual({ name: 'browse' });
    expect(parseRoute('/orders')).toEqual({ name: 'orders' });
    expect(parseRoute('/you')).toEqual({ name: 'you' });
  });

  it('pulls the restaurant id out of a menu path', () => {
    expect(parseRoute('/r/R109')).toEqual({ name: 'menu', restaurantId: 'R109' });
  });

  it('accepts a share code of exactly 32 hex characters', () => {
    expect(parseRoute(`/join/${CODE}`)).toEqual({ name: 'join', code: CODE });
  });

  /*
   * A share link is a capability: holding the code is the whole permission. So the pattern has to
   * be exact, or a truncated, over-long or non-hex code would fall through to the chat and leave a
   * stranger staring at a sign-in screen instead of the cart they were invited to.
   */
  it('refuses a share code that is the wrong length or not hex', () => {
    expect(parseRoute(`/join/${'a'.repeat(31)}`).name).toBe('chat');
    expect(parseRoute(`/join/${'a'.repeat(33)}`).name).toBe('chat');
    expect(parseRoute(`/join/${'g'.repeat(32)}`).name).toBe('chat');
    expect(parseRoute('/join/').name).toBe('chat');
  });

  it('does not mistake a path that merely starts with a route name', () => {
    expect(parseRoute('/r/').name).toBe('chat');
  });
});

describe('building a path', () => {
  it('round-trips every route', () => {
    for (const route of [
      { name: 'chat' } as const,
      { name: 'browse' } as const,
      { name: 'orders' } as const,
      { name: 'you' } as const,
      { name: 'menu', restaurantId: 'R041' } as const,
      { name: 'join', code: CODE } as const,
    ]) {
      expect(parseRoute(hrefFor(route))).toEqual(route);
    }
  });
});
