/**
 * Genie's HTTP surface: a streaming chat endpoint, a non-streaming twin for scripts, and session
 * management.
 */

import { Router } from 'express';
import { prisma } from '../db.js';
import { env } from '../env.js';
import { requireAuth, wrap } from '../http/middleware.js';
import { runGenieTurn, type GenieEvent } from './loop.js';
import { providerConfigured } from './providers/index.js';

export function buildGenieRouter(): Router {
  const r = Router();

  r.get('/config', (_req, res) => {
    res.json({
      provider: env.llmProvider,
      configured: providerConfigured(),
      model:
        env.llmProvider === 'groq'
          ? env.groqModel
          : env.llmProvider === 'anthropic'
            ? env.anthropicModel
            : env.llmProvider === 'gemini'
              ? env.geminiModel
              : env.openaiModel,
      high_value_threshold: env.highValueThreshold,
    });
  });

  /**
   * Streaming chat (G1). Events are sent as named SSE frames so the client can render a tool
   * trace rather than a wall of text.
   */
  r.post(
    '/chat',
    requireAuth,
    wrap(async (req, res) => {
      const message = String((req.body ?? {}).message ?? '').trim();
      const sessionId = (req.body ?? {}).session_id ?? null;
      if (!message) {
        res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'message is required.' } });
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      const send = (event: GenieEvent) => {
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      };

      // If the user navigates away mid-turn, stop paying for tokens.
      const controller = new AbortController();
      // The response, not the request: the request closes as soon as its body has been read.
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });

      try {
        const result = await runGenieTurn({
          userId: req.userId!,
          sessionId,
          message,
          emit: send,
          signal: controller.signal,
        });
        res.write(`event: session\ndata: ${JSON.stringify({ session_id: result.sessionId })}\n\n`);
      } catch (err) {
        const text = err instanceof Error ? err.message : 'Genie failed.';
        res.write(`event: error\ndata: ${JSON.stringify({ type: 'error', message: text })}\n\n`);
      } finally {
        res.write('event: end\ndata: {}\n\n');
        res.end();
      }
    }),
  );

  /** Same turn, one JSON response. Used by the eval harness and by curl. */
  r.post(
    '/chat/json',
    requireAuth,
    wrap(async (req, res) => {
      const message = String((req.body ?? {}).message ?? '').trim();
      if (!message) {
        res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'message is required.' } });
        return;
      }
      const result = await runGenieTurn({
        userId: req.userId!,
        sessionId: (req.body ?? {}).session_id ?? null,
        message,
      });
      res.json({
        session_id: result.sessionId,
        reply: result.reply,
        decision: result.analysis.decision,
        rationale: result.analysis.rationale,
        tool_calls: result.toolCalls,
        events: result.events,
        stats: result.stats,
      });
    }),
  );

  r.get(
    '/sessions/:id',
    requireAuth,
    wrap(async (req, res) => {
      const session = await prisma.chatSession.findFirst({
        where: { id: req.params.id, userId: req.userId! },
      });
      if (!session) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such session.' } });
        return;
      }
      res.json({ session_id: session.id, messages: JSON.parse(session.messages) });
    }),
  );

  /** Starts a fresh conversation. The cart is deliberately left alone. */
  r.post(
    '/reset',
    requireAuth,
    wrap(async (req, res) => {
      const session = await prisma.chatSession.create({ data: { userId: req.userId! } });
      res.json({ session_id: session.id });
    }),
  );

  return r;
}
