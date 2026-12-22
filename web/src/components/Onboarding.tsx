import { useState } from 'react';
import { ALLERGENS, CITIES, type Diet, type Profile } from '../types';
import { auth, demoDiner, logIn, signUp } from '../lib/api';

const DIETS: { value: Diet; label: string }[] = [
  { value: 'veg', label: 'Vegetarian' },
  { value: 'jain', label: 'Jain' },
  { value: 'eggetarian', label: 'Eggetarian' },
  { value: 'nonveg', label: 'Everything' },
];

const prettyAllergen = (a: string) => a.replace('_', ' ');

interface Props {
  onReady: (profile: Profile) => void;
}

/** Who you are, then what you eat. */
type Step = 'auth' | 'profile';

/** Which credential form the first step is showing. */
type Mode = 'login' | 'signup';

/** What the profile step should do when it finishes. */
type Flow = 'signup' | 'guest';

/**
 * Sign in first, then the food.
 *
 * Returning diners log in and go straight to the chat: their diet and allergies are already on the
 * account, and asking again would invite them to contradict what the guardrails are holding. A new
 * diner gives an email and a password, then the profile, and both are written in one go. The
 * throwaway "no account" path still exists for a quick look, and it collects the same profile
 * fields, because the guardrails act on them and have nothing to act on without them.
 */
export function Onboarding({ onReady }: Props) {
  const [step, setStep] = useState<Step>('auth');
  const [mode, setMode] = useState<Mode>('login');
  const [flow, setFlow] = useState<Flow>('signup');
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<string[]>(['peanut']);
  const [city, setCity] = useState<string>('Bengaluru');
  const [budget, setBudget] = useState(500);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (a: string) =>
    setAllergens((list) => (list.includes(a) ? list.filter((x) => x !== a) : [...list, a]));

  const run = async (fn: () => Promise<{ token: string; profile: Profile }>) => {
    setBusy(true);
    setError(null);
    try {
      const { token, profile } = await fn();
      auth.token = token;
      auth.sessionId = null;
      onReady(profile);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong.';
      setError(message);
      /*
       * A duplicate email is only fixable on the step that asked for it. The account is created
       * at the end of the profile step, so without this the diner is told their email is taken
       * while looking at a screen with no email on it.
       */
      if (/already exists/i.test(message)) {
        setMode('login');
        setStep('auth');
      }
    } finally {
      setBusy(false);
    }
  };

  const emailLooksValid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());

  const profileFields = (
    <>
      <div className="field">
        <div className="group-label" id="ob-diet-label">
          What do you eat?
        </div>
        <div className="toggles" role="group" aria-labelledby="ob-diet-label">
          {DIETS.map((d) => (
            <button
              key={d.value}
              type="button"
              className="toggle toggle--diet"
              aria-pressed={diet === d.value}
              onClick={() => setDiet(d.value)}
            >
              {d.label}
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <div className="group-label" id="ob-allergen-label">
          Allergies, if any
        </div>
        <div className="toggles" role="group" aria-labelledby="ob-allergen-label">
          {ALLERGENS.map((a) => (
            <button
              key={a}
              type="button"
              className="toggle"
              aria-pressed={allergens.includes(a)}
              onClick={() => toggleAllergen(a)}
            >
              {prettyAllergen(a)}
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <label htmlFor="ob-city">City</label>
        <select id="ob-city" value={city} onChange={(e) => setCity(e.target.value)}>
          {CITIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </div>

      <div className="field">
        <label htmlFor="ob-budget">Usual budget per order (Rs)</label>
        <input
          id="ob-budget"
          type="number"
          min={100}
          max={5000}
          step={50}
          value={budget}
          onChange={(e) => setBudget(Number(e.target.value))}
        />
      </div>
    </>
  );

  return (
    <div className="onboard">
      <h1>
        Order by
        <br />
        just saying it.
      </h1>
      <p className="lede">
        {step === 'auth'
          ? 'Genie knows your diet, your allergies and your budget, and it will not get them wrong. Sign in and tell it what you feel like.'
          : 'Two or three taps, and Genie will never put the wrong thing in your cart.'}
      </p>

      {error && <div className="form-error">{error}</div>}

      {step === 'auth' && (
        <>
          <div className="field">
            <div className="toggles" role="tablist" aria-label="Sign in or create an account">
              <button
                type="button"
                role="tab"
                className="toggle"
                aria-selected={mode === 'login'}
                aria-pressed={mode === 'login'}
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
              >
                Log in
              </button>
              <button
                type="button"
                role="tab"
                className="toggle"
                aria-selected={mode === 'signup'}
                aria-pressed={mode === 'signup'}
                onClick={() => {
                  setMode('signup');
                  setError(null);
                }}
              >
                Create account
              </button>
            </div>
          </div>

          <div className="field">
            <label htmlFor="ob-email">Email</label>
            <input
              id="ob-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>

          <div className="field">
            <label htmlFor="ob-password">
              {mode === 'signup' ? 'Password (8 characters or more)' : 'Password'}
            </label>
            <input
              id="ob-password"
              type="password"
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                if (mode === 'login' && emailLooksValid && password) void run(() => logIn(email, password));
                if (mode === 'signup' && emailLooksValid && password.length >= 8) {
                  setFlow('signup');
                  setStep('profile');
                }
              }}
            />
          </div>

          <div className="actions" style={{ padding: '6px 0 0' }}>
            {mode === 'login' ? (
              <button
                className="btn-primary"
                disabled={busy || !emailLooksValid || !password}
                onClick={() => run(() => logIn(email, password))}
              >
                {busy ? 'Signing in...' : 'Log in'}
              </button>
            ) : (
              <button
                className="btn-primary"
                disabled={busy || !emailLooksValid || password.length < 8}
                onClick={() => {
                  setError(null);
                  setFlow('signup');
                  setStep('profile');
                }}
              >
                Continue
              </button>
            )}
          </div>

          <p className="switcher">
            Just looking?{' '}
            <button
              onClick={() => {
                setError(null);
                setFlow('guest');
                setStep('profile');
              }}
            >
              Continue without an account
            </button>
          </p>
        </>
      )}

      {step === 'profile' && (
        <>
          {profileFields}

          <div className="actions" style={{ padding: '6px 0 0' }}>
            <button
              className="btn-primary"
              disabled={busy}
              onClick={() =>
                run(() =>
                  flow === 'signup'
                    ? signUp({ email, password, profile: { diet, allergens, city, budget } })
                    : demoDiner({ diet, allergens, city, budget }),
                )
              }
            >
              {busy
                ? flow === 'signup'
                  ? 'Creating...'
                  : 'Setting up...'
                : 'Start ordering'}
            </button>
          </div>

          <p className="switcher">
            {flow === 'signup' ? `Creating ${email.trim()}.` : 'No account, nothing saved.'}{' '}
            <button
              onClick={() => {
                setError(null);
                setStep('auth');
              }}
            >
              Back
            </button>
          </p>
        </>
      )}
    </div>
  );
}
