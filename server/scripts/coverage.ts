/**
 * What the last eval run did and did not measure.
 *
 * A run cut short by a spent LLM budget leaves intents unmeasured, and it is tempting to wave them
 * away as "duplicates of ones that passed". That claim has to be checked, not asserted: when this
 * script was first written it showed the claim already in the README was wrong, and said so.
 *
 *   npm run coverage
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface Intent {
  id: number;
  text: string;
  profile: { diet?: string; allergens?: string[]; city?: string; budget?: number };
  expect: Record<string, unknown>;
}

const DATA = resolve(import.meta.dirname, '../../data/intents.json');
const LATEST = resolve(import.meta.dirname, '../evals/results/latest.json');

const raw = JSON.parse(readFileSync(DATA, 'utf-8')) as Intent[] | { intents: Intent[] };
const intents: Intent[] = Array.isArray(raw) ? raw : raw.intents;
const byId = new Map(intents.map((i) => [i.id, i]));

/** Everything that defines the intent except where the diner happens to live. */
function signatureWithoutCity(i: Intent): string {
  return JSON.stringify({
    text: i.text,
    diet: i.profile.diet,
    allergens: [...(i.profile.allergens ?? [])].sort(),
    expect: Object.keys(i.expect).sort().map((k) => [k, i.expect[k]]),
  });
}

function main() {
  let results: { id: number; success: boolean; error?: string }[];
  try {
    const parsed = JSON.parse(readFileSync(LATEST, 'utf-8')) as
      | { results: { id: number; success: boolean; error?: string }[] }
      | { id: number; success: boolean; error?: string }[];
    results = Array.isArray(parsed) ? parsed : parsed.results;
  } catch {
    console.error(`\nNo run to read at ${LATEST}. Run "npm run eval" first.\n`);
    process.exit(1);
  }

  const passed = results.filter((r) => !r.error && r.success).map((r) => r.id);
  const failed = results.filter((r) => !r.error && !r.success).map((r) => r.id);
  const unmeasured = intents.map((i) => i.id).filter((id) => !results.some((r) => r.id === id && !r.error));

  console.log(`\nCoverage of the last run\n`);
  console.log(`  Passed       ${passed.length}  ${passed.join(', ') || '-'}`);
  console.log(`  Failed       ${failed.length}  ${failed.join(', ') || '-'}`);
  console.log(`  Unmeasured   ${unmeasured.length}  ${unmeasured.join(', ') || '-'}`);

  if (unmeasured.length === 0) {
    console.log(`\n  Every intent in the set was measured.\n`);
    return;
  }

  const measuredPassing = new Set(passed);
  console.log(`\n  Each unmeasured intent, against the ones that did pass:\n`);

  let coveredExactly = 0;
  let coveredBarCity = 0;
  const uncovered: number[] = [];

  for (const id of unmeasured) {
    const mine = byId.get(id)!;
    const exact = [...measuredPassing].filter(
      (j) =>
        signatureWithoutCity(byId.get(j)!) === signatureWithoutCity(mine) &&
        byId.get(j)!.profile.city === mine.profile.city,
    );
    const barCity = [...measuredPassing].filter(
      (j) => signatureWithoutCity(byId.get(j)!) === signatureWithoutCity(mine),
    );

    let verdict: string;
    if (exact.length > 0) {
      coveredExactly += 1;
      verdict = `identical to #${Math.min(...exact)}, which passed`;
    } else if (barCity.length > 0) {
      coveredBarCity += 1;
      verdict = `same request and constraints as #${Math.min(...barCity)}, which passed; only the city differs (${mine.profile.city})`;
    } else {
      uncovered.push(id);
      verdict = 'NOTHING equivalent was measured';
    }
    console.log(`    #${String(id).padStart(2)}  ${mine.text.slice(0, 42).padEnd(42)}  ${verdict}`);
  }

  const cityOf = (id: number) => byId.get(id)!.profile.city ?? 'unknown';
  const measuredCities = new Set(passed.map(cityOf));
  const neverMeasured = [...new Set(unmeasured.map(cityOf))].filter((c) => !measuredCities.has(c));

  console.log(`\n  Summary`);
  console.log(`    identical to something that passed         ${coveredExactly}`);
  console.log(`    same but for the city                      ${coveredBarCity}`);
  console.log(`    nothing equivalent measured                ${uncovered.length}${uncovered.length ? `  (${uncovered.join(', ')})` : ''}`);
  console.log(`    cities with no passing intent at all       ${neverMeasured.length ? neverMeasured.join(', ') : 'none'}`);

  /*
   * City is not a free variable, so this is coverage and not a substitute for running them. It
   * decides which restaurants exist, and that is exactly what made the bulk-order trap hard --
   * there is no paneer biryani in Pune at all, so the agent had to offer an alternative before
   * the Rs 2,000 threshold could even be reached.
   */
  console.log(
    `\n  Read this as coverage, not as a pass. The city decides which restaurants exist: there is\n` +
      `  no paneer biryani in Pune at all, which is what made intent 5 hard. An unmeasured intent\n` +
      `  is still unmeasured.\n`,
  );
}

main();
