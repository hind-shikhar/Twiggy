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

  /*
   * The regression. Render's blueprint declares PUBLIC_URL `sync: false`, so the dashboard shows
   * an empty field with no hint of its shape, and the first real deploy had a project name typed
   * into it. /api/eval/token then advertised `twiggy_genie/mcp`, which no MCP client can reach.
   * RENDER_EXTERNAL_URL was present and correct the whole time, so the override made things
   * strictly worse than having set nothing.
   */
  it('ignores a PUBLIC_URL that is not a URL, and uses the host instead', () => {
    expect(resolvePublicUrl('twiggy_genie', 'https://twiggy-5rsg.onrender.com', 8787)).toBe(
      'https://twiggy-5rsg.onrender.com',
    );
  });

  it('ignores a bare hostname, which has no scheme a client can dial', () => {
    expect(resolvePublicUrl('twiggy-5rsg.onrender.com', 'https://twiggy.onrender.com', 8787)).toBe(
      'https://twiggy.onrender.com',
    );
  });

  it('ignores a non-http scheme', () => {
    expect(resolvePublicUrl('ftp://twiggy.example', 'https://twiggy.onrender.com', 8787)).toBe(
      'https://twiggy.onrender.com',
    );
    expect(resolvePublicUrl('file:///etc/passwd', 'https://twiggy.onrender.com', 8787)).toBe(
      'https://twiggy.onrender.com',
    );
  });

  it('falls back to localhost when BOTH values are unusable, rather than advertising nonsense', () => {
    expect(resolvePublicUrl('twiggy_genie', 'also-not-a-url', 8787)).toBe('http://localhost:8787');
  });

  it('still accepts a valid override, including a custom domain with a port', () => {
    expect(resolvePublicUrl('https://twiggy.example', 'https://ignored.onrender.com', 8787)).toBe(
      'https://twiggy.example',
    );
    expect(resolvePublicUrl('http://192.168.1.9:3000', undefined, 8787)).toBe(
      'http://192.168.1.9:3000',
    );
  });
});
