/**
 * Keep the model's thinking out of the diner's chat window.
 *
 * A model asked for prose right after it failed to emit a tool call often answers with the
 * deciding rather than the decision: "Thinking Process: 1. Analyze the user's input...". Asking it
 * not to, in the prompt, works most of the time, which is not the same as working. This is the
 * second lock, in code, for the same reason the allergen gate is: a guardrail that lives only in
 * the prompt is a suggestion.
 */

/** Openers that mean the model is narrating its own process rather than talking to anyone. */
const PREAMBLE = /^\s*(?:\*{0,2})(?:thinking process|thought process|reasoning|analysis|my plan|step-by-step|chain of thought)(?:\*{0,2})\s*:?\s*$/im;

/** A numbered or bulleted analysis step, e.g. "1. **Analyze the user's input**: ...". */
const NUMBERED_STEP = /^\s*(?:\d+[.)]|[-*])\s+(?:\*{0,2})(?:analyz|analys|check|identify|determine|consider|recall|review|decide|verify|confirm that|look at|search for|plan)/i;

/**
 * Strip a leading reasoning dump, returning what the diner should actually read.
 *
 * Returns an empty string when the whole reply was reasoning, so the caller can fall back rather
 * than show a fragment of someone else's notes.
 */
export function stripReasoning(reply: string): string {
  const text = reply.trim();
  if (!text) return '';

  const lines = text.split(/\r?\n/);
  const looksLikeNarration =
    PREAMBLE.test(lines[0] ?? '') || lines.filter((l) => NUMBERED_STEP.test(l)).length >= 2;
  if (!looksLikeNarration) return text;

  /*
   * The useful sentence, when there is one, comes after the narration. Walk from the end and keep
   * the trailing run of lines that are neither numbered steps nor headings -- that is the model
   * turning to address the diner.
   */
  const kept: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (NUMBERED_STEP.test(line) || PREAMBLE.test(line)) break;
    kept.unshift(line);
  }

  const tail = kept.join('\n').trim();
  // A stray fragment is worse than nothing; require something sentence-shaped.
  if (tail.length < 20 || !/[.!?]/.test(tail)) return '';
  return tail;
}
