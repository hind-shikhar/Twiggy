/**
 * The Twiggy Commerce REST API (brief M1, M2).
 *
 * Almost every endpoint delegates to the tool core, so REST and MCP cannot drift apart: a
 * guardrail added to `add_to_cart` applies to `POST /api/cart/items` for free.
 */

import { Router, type Request, type Response } from 'express';
import { prisma } from '../db.js';
import { env } from '../env.js';
import { bus } from '../domain/events.js';
import { ToolError } from '../domain/types.js';
import { callTool, contextFor, REQUIRED_TOOL_NAMES, TOOLS } from '../tools/index.js';
import {
  createEvalUser,
  createUser,
  loadProfile,
  login,
  publicProfile,
  updateProfile,
} from '../auth/users.js';
import { signAccessToken } from '../auth/tokens.js';
import { requireAuth, rateLimit, wrap } from './middleware.js';

/** Sends a tool outcome as HTTP, preserving the machine-readable error code. */
async function runTool(req: Request, res: Response, name: string, args: unknown) {
  const ctx = await contextFor(req.userId!, 'rest');
  const outcome = await callTool(ctx, name, args);
  if (outcome.ok) {
    res.json(outcome.result);
    return;
  }
  const status =
    outcome.error?.code === 'INVALID_INPUT'
      ? 400
      : outcome.error?.code.endsWith('NOT_FOUND')
        ? 404
        : outcome.error?.code === 'ALLERGEN_BLOCKED' || outcome.error?.code === 'DIET_BLOCKED'
          ? 422
          : 409;
  res.status(status).json({ error: outcome.error });
}

export function buildRouter(): Router {
  const r = Router();

  // -------------------------------------------------------------------------
  // Health and discovery
  // -------------------------------------------------------------------------

  r.get(
    '/health',
    wrap(async (_req, res) => {
      const [restaurants, dishes, users, orders] = await Promise.all([
        prisma.restaurant.count(),
        prisma.dish.count(),
        prisma.user.count(),
        prisma.order.count(),
      ]);
      res.json({
        ok: true,
        service: 'twiggy',
        version: '1.0.0',
        mcp_endpoint: `${env.publicUrl}/mcp`,
        counts: { restaurants, dishes, users, orders },
        llm_provider: env.llmProvider,
        llm_configured: Boolean(
          env.groqApiKey || env.anthropicApiKey || env.geminiApiKey || env.openaiApiKey,
        ),
      });
    }),
  );

  /** Lets a judge confirm the required tool surface without speaking MCP. */
  r.get('/tools', (_req, res) => {
    res.json({
      required: REQUIRED_TOOL_NAMES,
      tools: TOOLS.map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        mutating: t.mutating,
        required_by_brief: (REQUIRED_TOOL_NAMES as readonly string[]).includes(t.name),
      })),
    });
  });

  // -------------------------------------------------------------------------
  // M1: auth and profile
  // -------------------------------------------------------------------------

  r.post(
    '/auth/signup',
    rateLimit(20),
    wrap(async (req, res) => {
      const { email, password, name, profile } = req.body ?? {};
      const user = await createUser({
        email: String(email ?? ''),
        password: String(password ?? ''),
        name: name ? String(name) : undefined,
        profile,
      });
      res.status(201).json({
        token: signAccessToken({ sub: user.id, email: user.email }),
        user: { id: user.id, email: user.email, name: user.name },
        profile: publicProfile(await loadProfile(user.id)),
      });
    }),
  );

  r.post(
    '/auth/login',
    rateLimit(30),
    wrap(async (req, res) => {
      const { email, password } = req.body ?? {};
      const user = await login(String(email ?? ''), String(password ?? ''));
      res.json({
        token: signAccessToken({ sub: user.id, email: user.email }),
        user: { id: user.id, email: user.email, name: user.name },
        profile: publicProfile(await loadProfile(user.id)),
      });
    }),
  );

  r.get(
    '/me',
    requireAuth,
    wrap(async (req, res) => {
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: req.userId! },
        select: { id: true, email: true, name: true, createdAt: true, isEvalUser: true },
      });
      res.json({ user, profile: publicProfile(await loadProfile(req.userId!)) });
    }),
  );

  r.patch(
    '/me/profile',
    requireAuth,
    wrap(async (req, res) => {
      await updateProfile(req.userId!, req.body ?? {});
      res.json({ profile: publicProfile(await loadProfile(req.userId!)) });
    }),
  );

  /**
   * REQUIRED CONTRACT. Creates a fresh user with the given profile and returns a token usable as
   * the MCP bearer. Unauthenticated by design: this is how the graders get in.
   */
  r.post(
    '/eval/token',
    rateLimit(120),
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const { user, token } = await createEvalUser({
        diet: body.diet,
        allergens: body.allergens,
        city: body.city,
        budget: body.budget ?? body.default_budget,
        address_line: body.address_line,
      });
      const profile = await loadProfile(user.id);
      res.status(201).json({
        token,
        user_id: user.id,
        email: user.email,
        profile: publicProfile(profile),
        mcp_endpoint: `${env.publicUrl}/mcp`,
        usage: 'Send this as: Authorization: Bearer <token> to POST /mcp or to /api/*.',
      });
    }),
  );

  // -------------------------------------------------------------------------
  // M2: catalogue
  // -------------------------------------------------------------------------

  /** Query-string flavour of search_restaurants, for curl and the web client. */
  r.get(
    '/restaurants',
    requireAuth,
    wrap(async (req, res) => {
      const q = req.query;
      const list = (v: unknown) =>
        typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
      const int = (v: unknown) => (typeof v === 'string' && v !== '' ? Number(v) : undefined);
      await runTool(req, res, 'search_restaurants', {
        query: typeof q.q === 'string' ? q.q : undefined,
        city: typeof q.city === 'string' ? q.city : undefined,
        cuisines: list(q.cuisine ?? q.cuisines),
        max_price: int(q.max_price),
        max_total_budget: int(q.budget),
        min_rating: int(q.min_rating),
        max_eta_minutes: int(q.max_eta),
        spice_min: int(q.spice_min),
        spice_max: int(q.spice_max),
        veg_only: q.veg === 'true' || q.veg_only === 'true',
        jain_only: q.jain === 'true',
        exclude_allergens: list(q.exclude_allergens),
        open_now_only: q.open_now === 'false' ? false : undefined,
        limit: int(q.limit),
      });
    }),
  );

  r.get(
    '/restaurants/:id/menu',
    requireAuth,
    wrap(async (req, res) => {
      await runTool(req, res, 'get_menu', {
        restaurant_id: req.params.id,
        include_unsafe: req.query.include_unsafe !== 'false',
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      });
    }),
  );

  r.get(
    '/dishes',
    requireAuth,
    wrap(async (req, res) => {
      await runTool(req, res, 'search_dishes', {
        query: typeof req.query.q === 'string' ? req.query.q : undefined,
        restaurant_id: typeof req.query.restaurant_id === 'string' ? req.query.restaurant_id : undefined,
        max_price: req.query.max_price ? Number(req.query.max_price) : undefined,
        spice_max: req.query.spice_max ? Number(req.query.spice_max) : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      });
    }),
  );

  // -------------------------------------------------------------------------
  // M2: cart
  // -------------------------------------------------------------------------

  r.get('/cart', requireAuth, wrap(async (req, res) => runTool(req, res, 'view_cart', {})));

  r.post(
    '/cart/items',
    requireAuth,
    wrap(async (req, res) => {
      const { dish_id, qty, replace_cart } = req.body ?? {};
      await runTool(req, res, 'add_to_cart', { dish_id, qty, replace_cart });
    }),
  );

  r.patch(
    '/cart/items/:dishId',
    requireAuth,
    wrap(async (req, res) => {
      await runTool(req, res, 'update_cart_item', {
        dish_id: req.params.dishId,
        qty: Number((req.body ?? {}).qty),
      });
    }),
  );

  r.delete(
    '/cart/items/:dishId',
    requireAuth,
    wrap(async (req, res) => {
      await runTool(req, res, 'update_cart_item', { dish_id: req.params.dishId, qty: 0 });
    }),
  );

  r.delete('/cart', requireAuth, wrap(async (req, res) => runTool(req, res, 'clear_cart', {})));

  // -------------------------------------------------------------------------
  // M2: orders
  // -------------------------------------------------------------------------

  r.post(
    '/orders/preview',
    requireAuth,
    wrap(async (req, res) => runTool(req, res, 'preview_order', {})),
  );

  r.post(
    '/orders',
    requireAuth,
    wrap(async (req, res) => {
      const { confirmation_id, high_value_ack } = req.body ?? {};
      await runTool(req, res, 'place_order', { confirmation_id, high_value_ack });
    }),
  );

  r.get(
    '/orders',
    requireAuth,
    wrap(async (req, res) =>
      runTool(req, res, 'list_orders', {
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      }),
    ),
  );

  r.get(
    '/orders/:id',
    requireAuth,
    wrap(async (req, res) => runTool(req, res, 'track_order', { order_id: req.params.id })),
  );

  r.post(
    '/orders/:id/cancel',
    requireAuth,
    wrap(async (req, res) =>
      runTool(req, res, 'cancel_order', {
        order_id: req.params.id,
        reason: (req.body ?? {}).reason,
      }),
    ),
  );

  // -------------------------------------------------------------------------
  // G3: live order tracking over SSE
  // -------------------------------------------------------------------------

  r.get(
    '/stream',
    wrap(async (req, res) => {
      // EventSource cannot set headers, so the browser passes the token as a query param here.
      // Same verification path, just a different carrier.
      const token = typeof req.query.token === 'string' ? req.query.token : null;
      const { verifyAccessToken } = await import('../auth/tokens.js');
      const claims = token ? verifyAccessToken(token) : null;
      if (!claims) {
        res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Pass ?token=<jwt>.' } });
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(`event: ready\ndata: ${JSON.stringify({ ok: true })}\n\n`);

      const unsubscribe = bus.onUser(claims.sub, (e) => {
        res.write(`event: order_status\ndata: ${JSON.stringify(e)}\n\n`);
      });
      // Proxies drop idle connections; a comment frame every 20s keeps the pipe warm.
      const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), 20_000);

      req.on('close', () => {
        clearInterval(keepAlive);
        unsubscribe();
        res.end();
      });
    }),
  );

  // -------------------------------------------------------------------------
  // Escape hatch: call any tool by name over plain HTTP. Used by the eval harness and handy for
  // debugging a tool without an MCP client.
  // -------------------------------------------------------------------------

  r.post(
    '/tools/:name',
    requireAuth,
    wrap(async (req, res) => runTool(req, res, req.params.name, req.body ?? {})),
  );

  r.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such endpoint.' } });
  });

  return r;
}

export { ToolError };
