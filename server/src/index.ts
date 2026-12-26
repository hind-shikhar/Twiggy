import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { env } from './env.js';
import { prisma } from './db.js';
import { buildRouter } from './http/routes.js';
import { buildGenieRouter } from './agent/routes.js';
import { errorHandler } from './http/middleware.js';
import { mountMcp } from './mcp/http.js';
import { startOrderSimulator } from './domain/orders.js';
import { startKeepAwake } from './keepAwake.js';

const here = dirname(fileURLToPath(import.meta.url));

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(
    cors({
      origin: true,
      // MCP clients send these; browsers preflight them.
      allowedHeaders: ['Content-Type', 'Authorization', 'mcp-session-id', 'mcp-protocol-version', 'accept'],
      exposedHeaders: ['mcp-session-id'],
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  // Streamable HTTP MCP endpoint. Mounted before the API router so /mcp is never shadowed.
  mountMcp(app);

  app.use('/api', buildRouter());
  app.use('/genie', buildGenieRouter());

  // Serve the built Genie web app when it exists (production single-service deploy).
  const webDist = resolve(here, '../../web/dist');
  if (existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get('*', (_req, res) => res.sendFile(resolve(webDist, 'index.html')));
  } else {
    app.get('/', (_req, res) => {
      res.type('text/plain').send(
        [
          'Twiggy is running.',
          '',
          `  MCP endpoint   POST ${env.publicUrl}/mcp   (Authorization: Bearer <token>)`,
          `  Health         GET  ${env.publicUrl}/api/health`,
          `  Test token     POST ${env.publicUrl}/api/eval/token`,
          '',
          'The Genie web app is not built. Run `npm run build` in /web.',
        ].join('\n'),
      );
    });
  }

  app.use(errorHandler);
  return app;
}

/** Guarded so importing this module from a test does not start a listener. */
const invokedDirectly =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly || process.env.TWIGGY_START === '1') {
  const app = createApp();
  const server = app.listen(env.port, () => {
    console.log(`\nTwiggy listening on http://localhost:${env.port}`);
    console.log(`  MCP      POST ${env.publicUrl}/mcp`);
    console.log(`  Health   GET  ${env.publicUrl}/api/health`);
    console.log(`  Token    POST ${env.publicUrl}/api/eval/token`);
    console.log(`  LLM      ${env.llmProvider}\n`);
  });

  startOrderSimulator();
  startKeepAwake(process.env.RENDER_EXTERNAL_URL);

  const shutdown = async (signal: string) => {
    console.log(`\n${signal} received, shutting down.`);
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}
