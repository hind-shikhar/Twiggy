/**
 * Ask or act? (brief M4: "asks one clarifying question when the request is ambiguous")
 *
 * This is deterministic on purpose. "Ask when you are unsure" is not a specification -- a small
 * model reads it as licence to interrogate, and a large one as licence to guess. So the decision
 * is made in code from signals extracted out of the message, and the model is only told which
 * branch it is on.
 *
 * The rule, in one line: ACT when the message carries at least one actionable constraint, ASK
 * when it carries none or is an edit with nothing to edit -- and never ASK twice in one task.
 */

export interface ExtractedConstraints {
  cuisines: string[];
  dishTerms: string[];
  restaurantName: string | null;
  maxTotal: number | null;
  maxEtaMinutes: number | null;
  spiceMin: number | null;
  spiceMax: number | null;
  qty: number | null;
  mealReference: string | null;
  mentionsDiet: boolean;
  /**
   * True when the diet word names WHAT to order ("jain food", "a veg thali") rather than WHO the
   * diner is ("I am vegetarian"). Only the former is something we can search on.
   */
  dietAsOrder: boolean;
  mentionsAllergen: string[];
}

export interface MessageAnalysis {
  constraints: ExtractedConstraints;
  /** How many independent actionable signals the message carries. */
  signalCount: number;
  isEditOnly: boolean;
  isAffirmation: boolean;
  isRejection: boolean;
  decision: 'ask' | 'act';
  /** Why, in one line. Surfaced in the Genie trace and in eval transcripts. */
  rationale: string;
}

export interface TurnState {
  /** True once a cart, a proposal or a preview exists for this conversation. */
  hasReferent: boolean;
  /** Clarifying questions already asked in this task. Hard cap of one. */
  clarifyCount: number;
  pendingConfirmationId: string | null;
}

const CUISINE_TERMS: Record<string, string[]> = {
  Biryani: ['biryani', 'biriyani', 'dum biryani'],
  Chinese: ['chinese', 'hakka', 'manchurian', 'noodle', 'noodles', 'schezwan', 'szechuan', 'momo', 'momos', 'fried rice'],
  Desserts: ['dessert', 'desserts', 'sweet', 'sweets', 'mithai', 'cake', 'ice cream', 'gulab jamun', 'kulfi', 'brownie'],
  Healthy: ['healthy', 'salad', 'bowl', 'low cal', 'light', 'diet', 'protein'],
  'North Indian': ['north indian', 'punjabi', 'paneer', 'dal', 'roti', 'naan', 'butter chicken', 'tikka', 'curry', 'thali'],
  Seafood: ['seafood', 'fish', 'prawn', 'prawns', 'crab', 'shrimp', 'pomfret'],
  'South Indian': ['south indian', 'dosa', 'idli', 'vada', 'sambar', 'uttapam', 'filter coffee'],
  'Street Food': ['street food', 'chaat', 'pani puri', 'pav bhaji', 'vada pav', 'samosa', 'kathi roll', 'frankie'],
};

const DISH_TERMS = [
  'biryani', 'paneer', 'dosa', 'idli', 'pizza', 'burger', 'noodles', 'momo', 'momos', 'curry',
  'thali', 'roll', 'wrap', 'rice', 'chicken', 'mutton', 'fish', 'prawn', 'egg', 'cake', 'brownie',
  'ice cream', 'kulfi', 'tikka', 'kebab', 'chaat', 'samosa', 'pav bhaji', 'vada pav', 'dal',
  'chole', 'rajma', 'manchurian', 'fried rice', 'soup', 'salad', 'sandwich', 'pasta', 'coffee',
  'lassi', 'shake', 'juice', 'gulab jamun', 'halwa',
];

const MEAL_TERMS = ['breakfast', 'brunch', 'lunch', 'dinner', 'snack', 'supper', 'tiffin', 'midnight'];

const ALLERGEN_TERMS: Record<string, RegExp> = {
  peanut: /\b(peanut|peanuts|groundnut)\b/i,
  tree_nut: /\b(tree ?nuts?|cashew|almond|badam|pista|walnut)\b/i,
  dairy: /\b(dairy|milk|lactose|cheese|paneer free)\b/i,
  gluten: /\b(gluten|wheat)\b/i,
  soy: /\b(soy|soya)\b/i,
  egg: /\b(egg|eggs)\b/i,
  shellfish: /\b(shellfish|prawn|shrimp|crab)\b/i,
};

/** "make it two", "swap the paneer", "remove that" -- edits with no standalone content. */
const EDIT_PATTERNS = [
  /\bmake it\b/i,
  /\binstead\b/i,
  /\bswap\b/i,
  /\breplace\b/i,
  /\bchange\b.*\bto\b/i,
  /\bremove\b/i,
  /\bdrop\b/i,
  /\btake (it|that) (off|out)\b/i,
  /\badd (one|another|1) more\b/i,
  /\bless spicy\b/i,
  /\bmore spicy\b/i,
  /\bcheaper\b/i,
  /^\s*(no|not) (that|this)\b/i,
  // The same edits in Hinglish: "ek aur", "same wala", "do kar do", "hata do", "badal do".
  /\b(ek|do|teen|char|[1-4]) (aur|more)\b/i,
  /\bsame wal[ai]\b/i,
  /\b(do|teen|char|paanch|[2-5]) (kar|bana) ?(do|de|dijiye)\b/i,
  /\b(hata|nikal) ?(do|de|dijiye|dena)\b/i,
  /\bbadal\b/i,
  /\b(is|us)?ki jagah\b/i,
  /\bkam (teekha|tikha|spicy)\b/i,
  /\b(sasta|sasti)\b/i,
];

/**
 * Agreement, allowing polite filler ("yes please", "ok thanks, go ahead") but not a sentence that
 * merely starts with yes and then changes the order ("yes but make it chicken instead").
 */
const AFFIRMATIONS =
  /^(\s*(yes|yep|yup|yeah|ya|sure|ok|okay|confirm|confirmed|go ahead|do it|place it|place the order|order it|haan|haa|ha|theek hai|thik hai|bilkul|kar do|place kar do|order kar do|chalo|done|proceed|please|pls|thanks|thank you|thanx|shukriya|ji|right|correct|perfect|great|good|fine|sounds good|lets go|let'?s go)\b[\s.,!]*)+$/i;

const REJECTIONS =
  /^(\s*(no|nope|nah|cancel|stop|don'?t|dont|nahi|nahin|rehne do|mat karo|not now|wait)\b[\s.!]*)+$/i;

/** "cancel my order", "where is my order": about an order already placed, so nothing to clarify. */
export const ORDER_REQUEST =
  /\b(cancel|track|status of|where(?:'?s| is))\b[^.!?]{0,20}\border\b|\border\b[^.!?]{0,20}\b(cancel|status)\b/i;

/** Pulls numbers out of "under 300", "below Rs 300", "<= 300", "300 rupees", "300 ke andar". */
function extractMaxTotal(text: string): number | null {
  const patterns = [
    /(?:under|below|less than|within|max|upto|up to|at most|cheaper than|<=?)\s*(?:rs\.?|inr|₹)?\s*(\d{2,5})/i,
    /(?:rs\.?|inr|₹)\s*(\d{2,5})\s*(?:or less|max|budget|ke andar|ke under)/i,
    /\b(\d{2,5})\s*(?:rupees|rs|inr|₹)\s*(?:or less|max|budget|ke andar|ke under|tak)/i,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m) {
      const n = Number(m[1]);
      // A bare number under 15 is far more likely a quantity or a spice level than a price.
      if (Number.isFinite(n) && n >= 30) return n;
    }
  }
  return null;
}

function extractMaxEta(text: string): number | null {
  const m = /(?:in|within|under|less than|inside)\s*(\d{1,3})\s*(?:min|mins|minute|minutes)\b/i.exec(text);
  if (m) return Number(m[1]);
  if (/\b(asap|quick|quickly|fast|hurry|jaldi|urgent|right away)\b/i.test(text)) return 30;
  return null;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, do: 2, teen: 3, char: 4, paanch: 5, panch: 5, dozen: 12, couple: 2,
};

function extractQty(text: string): number | null {
  const words = Object.keys(NUMBER_WORDS).join('|');
  const m = new RegExp(`\\b(?:make it|order|get|want|add)\\s+(\\d{1,2}|${words})\\b`, 'i').exec(text);
  if (m) {
    const raw = m[1].toLowerCase();
    return NUMBER_WORDS[raw] ?? Number(raw);
  }
  const n = new RegExp(`\\b(\\d{1,2}|${words})\\s+(?:plates?|portions?|pieces?|servings?|of them)\\b`, 'i').exec(text);
  if (n) {
    const raw = n[1].toLowerCase();
    return NUMBER_WORDS[raw] ?? Number(raw);
  }
  if (/\bfor (two|2)\b/i.test(text)) return 2;
  if (/\bfor (three|3)\b/i.test(text)) return 3;
  if (/\bfor (four|4)\b/i.test(text)) return 4;
  return null;
}

function extractSpice(text: string): { min: number | null; max: number | null } {
  if (/\b(not too spicy|less spicy|mild|mildly|bland|kam teekha|low spice|no chilli)\b/i.test(text)) {
    return { min: null, max: 2 };
  }
  if (/\b(extra spicy|very spicy|super spicy|fiery|teekha|tikha|spiciest)\b/i.test(text)) {
    return { min: 5, max: null };
  }
  if (/\b(spicy|hot|masaledar|chatpata)\b/i.test(text)) return { min: 4, max: null };
  return { min: null, max: null };
}

const DIET_WORD = /\b(veg|vegetarian|jain|non-?veg|eggetarian|vegan)\b/i;
const SELF_DESCRIPTION = /\b(i'?m|i am|im|we'?re|we are|my diet is|i eat|i follow)\b[^.!?]{0,25}?(veg|vegetarian|jain|non-?veg|eggetarian|vegan)\b/i;

function dietNamesTheOrder(text: string): boolean {
  if (!DIET_WORD.test(text)) return false;
  // Strip the self-describing clause, then see whether a diet word survives as a request.
  const withoutSelf = text.replace(SELF_DESCRIPTION, ' ');
  return DIET_WORD.test(withoutSelf);
}

export function extractConstraints(text: string): ExtractedConstraints {
  const lower = text.toLowerCase();

  const cuisines = Object.entries(CUISINE_TERMS)
    .filter(([, terms]) => terms.some((t) => lower.includes(t)))
    .map(([cuisine]) => cuisine);

  const dishTerms = DISH_TERMS.filter((t) => lower.includes(t));

  // "order from Spice House 7" / "from Meghana's"
  const fromMatch = /\bfrom\s+([A-Z][\w'&.]*(?:\s+[A-Z0-9][\w'&.]*){0,3})/.exec(text);
  const spice = extractSpice(text);

  return {
    cuisines,
    dishTerms,
    restaurantName: fromMatch ? fromMatch[1].trim() : null,
    maxTotal: extractMaxTotal(text),
    maxEtaMinutes: extractMaxEta(text),
    spiceMin: spice.min,
    spiceMax: spice.max,
    qty: extractQty(text),
    mealReference: MEAL_TERMS.find((m) => lower.includes(m)) ?? null,
    mentionsDiet: /\b(veg|vegetarian|jain|non-?veg|eggetarian|vegan)\b/i.test(text),
    dietAsOrder: dietNamesTheOrder(text),
    mentionsAllergen: Object.entries(ALLERGEN_TERMS)
      .filter(([, re]) => re.test(text))
      .map(([a]) => a),
  };
}

export function analyzeMessage(text: string, state: TurnState): MessageAnalysis {
  const message = text.trim();
  const constraints = extractConstraints(message);
  const isAffirmation = AFFIRMATIONS.test(message);
  const isRejection = REJECTIONS.test(message);

  // Signals that would let us search for something. Diet and allergen mentions are deliberately
  // NOT counted: "I'm vegetarian, no peanuts" narrows safety but does not say what to eat.
  const signals = [
    constraints.cuisines.length > 0,
    constraints.dishTerms.length > 0,
    constraints.restaurantName !== null,
    constraints.maxTotal !== null,
    constraints.maxEtaMinutes !== null,
    constraints.spiceMin !== null || constraints.spiceMax !== null,
    constraints.mealReference !== null,
    constraints.dietAsOrder,
  ].filter(Boolean).length;

  const hasEditVerb = EDIT_PATTERNS.some((re) => re.test(message));
  // An edit is "pure" when it changes something without naming what: "make it two" has a
  // quantity and a verb but no subject.
  const isEditOnly = hasEditVerb && constraints.dishTerms.length === 0 && constraints.cuisines.length === 0;

  const ask = (rationale: string): MessageAnalysis => ({
    constraints,
    signalCount: signals,
    isEditOnly,
    isAffirmation,
    isRejection,
    decision: 'ask',
    rationale,
  });
  const act = (rationale: string): MessageAnalysis => ({
    constraints,
    signalCount: signals,
    isEditOnly,
    isAffirmation,
    isRejection,
    decision: 'act',
    rationale,
  });

  /*
   * A yes needs something to be yes TO.
   *
   * With a preview waiting, that is place_order. Without one, the diner is agreeing to an offer
   * the last turn made in words -- "shall I order ten of those instead?" -- and the work has not
   * been done yet. Telling the model to "proceed with the pending step" when no step is pending,
   * and no PENDING PREVIEW block names one, made it reach for place_order with no confirmation id
   * and emit a MALFORMED_FUNCTION_CALL on every retry. It has to be told to build the order.
   */
  if (isAffirmation) {
    return act(
      state.pendingConfirmationId
        ? 'User said yes; proceed with the pending step.'
        : 'User agreed to what you offered last turn, which you have not built yet. Carry it out now at the quantity they asked for: search if you must, add_to_cart, then preview_order.',
    );
  }
  if (isRejection) return act('User declined; acknowledge and stop.');
  if (ORDER_REQUEST.test(message)) {
    return act('About an existing order: use track_order or cancel_order; the latest order is meant unless they name one.');
  }

  // "order what is in my cart" names no food because the cart already does.
  if (state.hasReferent && /\bcart\b/i.test(message)) {
    return act('About the current cart: act on it, and preview_order if they want to order it.');
  }

  // One question per task, no more. A second question is worse than a reasonable guess.
  if (state.clarifyCount >= 1) {
    return act('A clarifying question was already asked in this task; act on the best reading.');
  }

  if (isEditOnly && !state.hasReferent) {
    return ask('Edit with no referent: there is no cart or proposal yet, so "it" is undefined.');
  }
  if (isEditOnly && state.hasReferent) {
    return act('Edit with a referent: apply it to the current cart.');
  }
  if (signals === 0) {
    return ask('No actionable constraint in the request: nothing to search on.');
  }
  return act(`${signals} actionable constraint(s) present.`);
}

/** One line the model is given so its question is specific rather than generic. */
export function clarificationBrief(a: MessageAnalysis): string {
  if (a.isEditOnly) {
    return 'The user asked for a change but there is nothing in the cart to change. Ask what they would like to order, in one short sentence.';
  }
  const known: string[] = [];
  if (a.constraints.maxTotal) known.push(`budget about Rs ${a.constraints.maxTotal}`);
  if (a.constraints.mealReference) known.push(a.constraints.mealReference);
  const knownNote = known.length ? ` You already know: ${known.join(', ')}.` : '';
  return `The request is too open to search on.${knownNote} Ask ONE short question that would narrow it most, usually cuisine or a rough budget. Offer two or three concrete options.`;
}
