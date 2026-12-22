/**
 * Mounts the MCP server at /mcp over Streamable HTTP, authenticated per user with a bearer token.
 */

import type { Express, Request, Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildMcpServer } from './server.js';
import { extractBearer, verifyAccessToken } from '../auth/tokens.js';
import { prisma } from '../db.js';
import { env } from '../env.js';

/**
 * Resolves the caller. Returns null and writes a spec-shaped 401 when the token is missing,
 * malformed, expired, or points at a user who no longer exists.
 */
async function authenticate(req: Request, res: Response): Promise<string | null> {
  const token = extractBearer(req.header('authorization'));
  const unauthorized = (message: string) => {
    res
      .status(401)
      .set('WWW-Authenticate', `Bearer realm="twiggy", error="invalid_token", error_description="${message}"`)
      .json({
        jsonrpc: '2.0',
        error: { code: -32001, message },
        id: null,
      });
    return null;
  };

  if (!token) {
    return unauthorized(
      `Missing bearer token. Get one with: curl -X POST ${env.publicUrl}/api/eval/token -H "content-type: application/json" -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`,
    );
  }
  const claims = verifyAccessToken(token);
  if (!claims) return unauthorized('Bearer token is invalid or has expired.');

  const user = await prisma.user.findUnique({
    where: { id: claims.sub },
    select: { id: true },
  });
  if (!user) return unauthorized('Bearer token refers to an account that no longer exists.');
  return user.id;
}

export function mountMcp(app: Express) {
  /**
   * One McpServer + one transport per request, both torn down when the response closes.
   *
   * `sessionIdGenerator: undefined` puts the transport in stateless mode: each POST is a complete
   * exchange. Combined with per-request construction, the authenticated user is structurally
   * impossible to confuse between concurrent callers.
   */
  app.post('/mcp', async (req: Request, res: Response) => {
    const userId = await authenticate(req, res);
    if (!userId) return;

    const server = buildMcpServer(userId);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error('[mcp] request failed', err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error.' },
          id: null,
        });
      }
    }
  });

  // Stateless mode has no server-to-client stream and no session to delete. Answer both verbs
  // explicitly so clients get a clear 405 instead of Express's HTML 404.
  const notAllowed = (_req: Request, res: Response) =>
    res.status(405).set('Allow', 'POST').json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message:
          'This MCP endpoint is stateless: send JSON-RPC over POST /mcp with an Authorization: Bearer header. Live order updates are available at GET /api/stream.',
      },
      id: null,
    });

  app.get('/mcp', notAllowed);
  app.delete('/mcp', notAllowed);
}
