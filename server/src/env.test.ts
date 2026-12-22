import { describe, expect, it } from 'vitest';
import { resolvePublicUrl } from './env.js';

/*
 * This is not cosmetic. /api/eval/token advertises the MCP endpoint built from this value, and
 * that endpoint is how the brief says automated tests find the server. Get it wrong on a deployed
 * instance and a reviewer is handed http://localhost:8787/mcp, which is useless to them.
 */
describe('resolvePublicUrl', () => {
  it('prefers an explicit PUBLIC_URL', () => {
    expect(resolvePublicUrl('https://twiggy.example', 'https://ignored.onrender.com', 8787)).toBe(
      'https://twiggy.example',
    );
  });

  it("falls back to the host's own URL, so a deploy needs no manual step", () => {
    expect(resolvePublicUrl(undefined, 'https://twiggy.onrender.com', 8787)).toBe(
      'https://twiggy.onrender.com',
    );
  });

  it('treats blank and whitespace as unset, which is how a declared-but-empty var arrives', () => {
    expect(resolvePublicUrl('', 'https://twiggy.onrender.com', 8787)).toBe('https://twiggy.onrender.com');
    expect(resolvePublicUrl('   ', 'https://twiggy.onrender.com', 8787)).toBe('https://twiggy.onrender.com');
  });

  it('strips a trailing slash, so the joined path never doubles it', () => {
    expect(resolvePublicUrl(undefined, 'https://twiggy.onrender.com/', 8787)).toBe(
      'https://twiggy.onrender.com',
    );
    expect(`${resolvePublicUrl(undefined, 'https://twiggy.onrender.com/', 8787)}/mcp`).toBe(
      'https://twiggy.onrender.com/mcp',
    );
  });

  it('uses the port it is actually listening on, not a hardcoded one', () => {
    expect(resolvePublicUrl(undefined, undefined, 8788)).toBe('http://localhost:8788');
  });
});
