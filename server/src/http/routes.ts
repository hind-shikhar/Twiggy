/**
 * The Twiggy Commerce REST API (brief M1, M2).
 *
 * Almost every endpoint delegates to the tool core, so REST and MCP cannot drift apart: a
 * guardrail added to `add_to_cart` applies to `POST /api/cart/items` for free.
 */

import { Router, type Request, type Response } from 'express';
import { prisma, parseList } from '../db.js';
import { env } from '../env.js';
import { bus } from '../domain/events.js';
import { ToolError } from '../domain/types.js';
import { callTool, contextFor, REQUIRED_TOOL_NAMES, TOOLS } from '../tools/index.js';
import { ownerOfSharedCart } from '../domain/cart.js';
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

/** Maps a tool error code to a status, so every caller reports the same failure the same way. */
function sendToolError(res: Response, outcome: { error?: { code: string } }) {
  const status =
    outcome.error?.code === 'INVALID_INPUT'
      ? 400
      : outcome.error?.code.endsWith('NOT_FOUND') || outcome.error?.code === 'SHARE_LINK_INVALID'
        ? 404
        : outcome.error?.code === 'ALLERGEN_BLOCKED' || outcome.error?.code === 'DIET_BLOCKED'
          ? 422
          : 409;
  res.status(status).json({ error: outcome.error });
}

/** Sends a tool outcome as HTTP, preserving the machine-readable error code. */
async function runTool(req: Request, res: Response, name: string, args: unknown) {
  const ctx = await contextFor(req.userId!, 'rest');
  const outcome = await callTool(ctx, name, args);
  if (outcome.ok) {
    res.json(outcome.result);
    return;
  }
  sendToolError(res, outcome);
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
      // The short names are convenient to type by hand; the long ones are what the MCP tool
      // declares, and someone reading the schema will reach for those. Accept both, because a
      // filter that is silently dropped looks exactly like a filter that found nothing.
      const bool = (...vs: unknown[]) => {
        for (const v of vs) {
          if (v === 'true') return true;
          if (v === 'false') return false;
        }
        return undefined;
      };
      await runTool(req, res, 'search_restaurants', {
        query: typeof q.q === 'string' ? q.q : typeof q.query === 'string' ? q.query : undefined,
        city: typeof q.city === 'string' ? q.city : undefined,
        cuisines: list(q.cuisine ?? q.cuisines),
        max_price: int(q.max_price),
        max_total_budget: int(q.budget ?? q.max_total_budget),
        min_rating: int(q.min_rating),
        max_eta_minutes: int(q.max_eta ?? q.max_eta_minutes),
        spice_min: int(q.spice_min),
        spice_max: int(q.spice_max),
        veg_only: bool(q.veg, q.veg_only),
        jain_only: bool(q.jain, q.jain_only),
        exclude_allergens: list(q.exclude_allergens),
        open_now_only: bool(q.open_now, q.open_now_only),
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
      const q = req.query;
      const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
      const num = (v: unknown) => (typeof v === 'string' && v !== '' ? Number(v) : undefined);
      const list = (v: unknown) =>
        typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined;
      // Every filter the tool declares, or a caller who passes one gets unfiltered results and
      // no hint that it was dropped.
      await runTool(req, res, 'search_dishes', {
        query: str(q.q) ?? str(q.query),
        restaurant_id: str(q.restaurant_id),
        city: str(q.city),
        cuisines: list(q.cuisine ?? q.cuisines),
        max_price: num(q.max_price),
        spice_min: num(q.spice_min),
        spice_max: num(q.spice_max),
        veg_only: q.veg === 'true' || q.veg_only === 'true' ? true : undefined,
        limit: num(q.limit),
      });
    }),
  );

  // -------------------------------------------------------------------------
  // M2: cart
  // -------------------------------------------------------------------------

  // ---- Group orders: the share link is the capability (bonus) ----------------
  //
  // No bearer token here on purpose. The 128-bit code IS the permission, and it permits exactly
  // two things: read this one cart, and add a dish to it. There is no principal to escalate --
  // a holder cannot place the order, cannot cancel, cannot see the owner's other carts or
  // profile, and cannot reach any other account. Additions run through the same tool core as
  // everything else, so the OWNER's diet and allergens are re-checked on every one: a friend
  // with a link cannot put a peanut dish in a peanut-allergic person's cart.

  r.get(
    '/group/:code',
    rateLimit(60),
    wrap(async (req, res) => {
      const cart = await ownerOfSharedCart(String(req.params.code));
      if (!cart) throw new ToolError('SHARE_LINK_INVALID', 'That link is not valid any more.', {}, 404);

      const ctx = await contextFor(cart.userId, 'rest');
      const outcome = await callTool(ctx, 'view_cart', {});
      if (!outcome.ok) return sendToolError(res, outcome);

      // The menu they may order from, since a cart holds one restaurant.
      const dishes = cart.restaurantId
        ? await prisma.dish.findMany({
            where: { restaurantId: cart.restaurantId },
            orderBy: [{ rating: 'desc' }],
            take: 40,
          })
        : [];

      const view = (outcome.result as { cart: { items: unknown[]; total: number } }).cart;
      res.json({
        // Deliberately not the owner's email or address: a link holder is not the account holder.
        host: cart.user.name,
        restaurant_id: cart.restaurantId,
        cart: view,
        menu: dishes.map((d) => ({
          dish_id: d.id,
          name: d.name,
          price: d.price,
          veg_type: d.vegType,
          spice_level: d.spiceLevel,
          allergens: parseList(d.allergens),
        })),
      });
    }),
  );

  r.post(
    '/group/:code/items',
    rateLimit(30),
    wrap(async (req, res) => {
      const cart = await ownerOfSharedCart(String(req.params.code));
      if (!cart) throw new ToolError('SHARE_LINK_INVALID', 'That link is not valid any more.', {}, 404);

      const { dish_id, qty, name } = req.body ?? {};
      const addedBy = String(name ?? '').trim().slice(0, 40);
      if (!addedBy) {
        throw new ToolError('INVALID_INPUT', 'Tell us your name so the host knows whose dish it is.', {}, 400);
      }

      const ctx = await contextFor(cart.userId, 'rest');
      const outcome = await callTool(ctx, 'add_to_cart', { dish_id, qty, added_by: addedBy });
      if (!outcome.ok) return sendToolError(res, outcome);
      res.json(outcome.result);
    }),
  );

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

  // The owner's side of a group order: hand out a link. Authenticated, unlike the /group routes,
  // because minting the capability is the owner's privilege and using it is not.
  r.post(
    '/cart/share',
    requireAuth,
    wrap(async (req, res) => runTool(req, res, 'share_cart', {})),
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
