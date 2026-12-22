/**
 * Prints the fixed per-request token cost of Genie's prompt and tool definitions.
 *
 *   npm run tokens
 *
 * This exists because the free Groq tier allows 8,000 tokens a minute, and tool definitions are
 * re-sent on every step of every turn. Knowing the floor is the difference between tuning and
 * guessing. Characters are divided by 3.6 for a rough token estimate; the real figures come back
 * from the API and are reported by the eval harness.
 */

import { zodToJsonSchema } from 'zod-to-json-schema';
import { TOOLS } from '../src/tools/index.js';
import { buildSystemPrompt } from '../src/agent/prompt.js';
import { analyzeMessage } from '../src/agent/clarify.js';

const approxTokens = (text: string) => Math.round(text.length / 3.6);

const agentTools = TOOLS.filter((t) => t.exposeToAgent !== false);

const defs = agentTools.map((t) => {
  const schema = zodToJsonSchema(t.input, { target: 'jsonSchema7', $refStrategy: 'none' }) as Record<string, unknown>;
  delete schema.$schema;
  return {
    name: t.name,
    description: t.modelDescription ?? t.description,
    parameters: {
      type: 'object',
      properties: schema.properties ?? {},
      required: schema.required ?? [],
      additionalProperties: false,
    },
  };
});

console.log(`\nTools exposed to Genie: ${agentTools.length} of ${TOOLS.length}\n`);
for (const d of defs) {
  const json = JSON.stringify(d);
  console.log(`  ${d.name.padEnd(20)} ${String(json.length).padStart(6)} chars  ~${approxTokens(json)} tok`);
}

const toolsJson = JSON.stringify(defs);
console.log(`\n  ${'TOOLS TOTAL'.padEnd(20)} ${String(toolsJson.length).padStart(6)} chars  ~${approxTokens(toolsJson)} tok`);

const prompt = buildSystemPrompt({
  profile: {
    userId: 'u',
    diet: 'veg',
    allergens: ['peanut'],
    defaultBudget: 500,
    addressLine: 'Flat 101, 1st Main, Bengaluru',
    city: 'Bengaluru',
    lat: 12.9716,
    lng: 77.5946,
    notes: '',
  },
  analysis: analyzeMessage('order something spicy under 300 in 30 minutes', {
    hasReferent: false,
    clarifyCount: 0,
    pendingConfirmationId: null,
  }),
  memory: [],
});

console.log(`  ${'SYSTEM PROMPT'.padEnd(20)} ${String(prompt.length).padStart(6)} chars  ~${approxTokens(prompt)} tok`);

const floor = approxTokens(toolsJson) + approxTokens(prompt);
console.log(`\n  Fixed floor per request: ~${floor} tokens`);
console.log(`  At 8,000 TPM that is ~${Math.floor(8000 / Math.max(floor, 1))} requests a minute before any conversation.\n`);

process.exit(0);
