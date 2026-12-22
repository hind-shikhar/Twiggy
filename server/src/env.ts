import 'dotenv/config';

function str(key: string, fallback?: string): string {
  const v = process.env[key];
  if (v === undefined || v === '') {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing required env var ${key}. Copy .env.example to .env.`);
  }
  return v;
}

function num(key: string, fallback: number): number {
  const v = process.env[key];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Env var ${key} must be a number, got "${v}".`);
  return n;
}

const nodeEnv = str('NODE_ENV', 'development');
const isProd = nodeEnv === 'production';

/** In production we refuse to boot on a default secret; in dev we fall back loudly. */
function secret(key: string, devFallback: string): string {
  const v = process.env[key];
  if (!v || v.startsWith('change-me')) {
    if (isProd) {
      throw new Error(`${key} must be set to a real secret in production.`);
    }
    return devFallback;
  }
  if (v.length < 24) throw new Error(`${key} must be at least 24 characters.`);
  return v;
}

export const env = {
  nodeEnv,
  isProd,
  port: num('PORT', 8787),
  publicUrl: str('PUBLIC_URL', 'http://localhost:8787'),
  databaseUrl: str('DATABASE_URL', 'file:./dev.db'),

  jwtSecret: secret('JWT_SECRET', 'dev-only-jwt-secret-do-not-ship-0001'),
  confirmationSecret: secret('CONFIRMATION_SECRET', 'dev-only-confirmation-secret-0002'),

  /** Brief M5: "asks again above Rs 2,000". */
  highValueThreshold: num('HIGH_VALUE_THRESHOLD', 2000),
  confirmationTtlSeconds: num('CONFIRMATION_TTL_SECONDS', 300),

  orderSpeed: num('ORDER_SPEED', 60),
  travelSpeedKmph: num('TRAVEL_SPEED_KMPH', 20),

  llmProvider: str('LLM_PROVIDER', 'groq'),
  groqApiKey: process.env.GROQ_API_KEY ?? '',
  groqModel: str('GROQ_MODEL', 'openai/gpt-oss-120b'),
  groqFallbackModel: str('GROQ_FALLBACK_MODEL', 'openai/gpt-oss-20b'),
  anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? '',
  anthropicModel: str('ANTHROPIC_MODEL', 'claude-sonnet-5-5'),
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  geminiModel: str('GEMINI_MODEL', 'gemini-3.5-flash-lite'),
  geminiFallbackModel: str('GEMINI_FALLBACK_MODEL', 'gemini-flash-lite-latest'),
  openaiBaseUrl: process.env.OPENAI_BASE_URL ?? '',
  openaiApiKey: process.env.OPENAI_API_KEY ?? '',
  openaiModel: process.env.OPENAI_MODEL ?? '',

  evalLimit: num('EVAL_LIMIT', 40),
  evalConcurrency: num('EVAL_CONCURRENCY', 1),
  /** Model round trips allowed in one Genie turn. Lower it on a request-rationed free tier. */
  agentMaxSteps: num('AGENT_MAX_STEPS', 8),
} as const;

export type Env = typeof env;
