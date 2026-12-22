/**
 * Generates prisma/schema.prisma from prisma/schema.template.prisma.
 *
 * Prisma requires a literal datasource provider, so switching between local SQLite and a hosted
 * Postgres is a codegen step rather than an env var.
 *
 *   npm run db:use sqlite      -> file:./dev.db      (default, zero setup)
 *   npm run db:use postgres    -> postgresql         (Render / Neon / Supabase)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const template = resolve(here, '../prisma/schema.template.prisma');
const out = resolve(here, '../prisma/schema.prisma');

const arg = (process.argv[2] ?? 'sqlite').toLowerCase();
const provider =
  arg === 'postgres' || arg === 'postgresql' ? 'postgresql' : arg === 'sqlite' ? 'sqlite' : null;

if (!provider) {
  console.error(`Unknown provider "${arg}". Use: sqlite | postgres`);
  process.exit(1);
}

const src = readFileSync(template, 'utf8');
const banner = `// GENERATED FILE - do not edit. Source: schema.template.prisma\n// Provider: ${provider}. Regenerate with: npm run db:use ${arg}\n\n`;
// replaceAll, not replace: the template's own header comment names the placeholder too.
writeFileSync(out, banner + src.replaceAll('__PROVIDER__', provider), 'utf8');

console.log(`prisma/schema.prisma written with provider "${provider}".`);
if (provider === 'postgresql') {
  console.log('Set DATABASE_URL to your Postgres connection string, then: npm run setup');
}
