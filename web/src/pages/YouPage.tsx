import { useState } from 'react';
import type { Profile } from '../types';
import { auth, updateProfile } from '../lib/api';
import { Page, SectionTitle } from '../components/Layout';

const DIETS: { value: Profile['diet']; label: string }[] = [
  { value: 'veg', label: 'Veg' },
  { value: 'jain', label: 'Jain' },
  { value: 'eggetarian', label: 'Eggetarian' },
  { value: 'nonveg', label: 'All foods' },
];

const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];

/**
 * The profile, editable.
 *
 * Diet and allergens were asked once at sign-up and then frozen, which is wrong for the one thing
 * the whole product is built around: someone who develops an allergy, or has a Jain week, had no
 * way to say so. Changing it here changes what every surface will serve -- the chat, the menus and
 * the MCP tools all read the same profile, and both preview_order and place_order re-check it, so
 * a cart built before the change is refused rather than quietly going out.
 */
export function YouPage({ profile, onChange }: { profile: Profile; onChange: (p: Profile) => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = async (patch: Partial<Profile> & { budget?: number }) => {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const { profile: next } = await updateProfile(patch);
      onChange(next);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save that.');
    } finally {
      setSaving(false);
    }
  };

  const toggleAllergen = (a: string) => {
    const next = profile.allergens.includes(a)
      ? profile.allergens.filter((x) => x !== a)
      : [...profile.allergens, a];
    void save({ allergens: next });
  };

  return (
    <Page>
      <SectionTitle>What you eat</SectionTitle>
      <div className="card card--pad">
        <div className="toggles" role="group" aria-label="Diet">
          {DIETS.map((d) => (
            <button
              key={d.value}
              type="button"
              className={profile.diet === d.value ? 'toggle toggle--diet' : 'toggle'}
              aria-pressed={profile.diet === d.value}
              disabled={saving}
              onClick={() => void save({ diet: d.value })}
            >
              {d.label}
            </button>
          ))}
        </div>

        <p className="field-note">
          Allergies. These are enforced in the commerce API, so nothing can add them to your cart -
          not Genie, not a shared group link, not a direct tool call.
        </p>
        <div className="toggles" role="group" aria-label="Allergies">
          {ALLERGENS.map((a) => (
            <button
              key={a}
              type="button"
              className={profile.allergens.includes(a) ? 'toggle toggle--diet' : 'toggle'}
              aria-pressed={profile.allergens.includes(a)}
              disabled={saving}
              onClick={() => toggleAllergen(a)}
            >
              {a.replace('_', ' ')}
            </button>
          ))}
        </div>

        {error && <div className="form-error">{error}</div>}
        {saved && !error && <p className="field-note">Saved. Every surface uses this straight away.</p>}
      </div>

      <SectionTitle>Delivery</SectionTitle>
      <div className="card card--pad">
        <div className="kv">
          <span>Address</span>
          <b>{profile.address_line}</b>
        </div>
        <div className="kv">
          <span>City</span>
          <b>{profile.city}</b>
        </div>
        <div className="kv">
          <span>Usual budget</span>
          <b>Rs {profile.default_budget}</b>
        </div>
        <p className="field-note">
          Above Rs 2,000 Genie asks a second time whatever your budget says, and the server refuses
          the order until it has.
        </p>
      </div>

      <SectionTitle>This account</SectionTitle>
      <div className="card card--pad">
        <p className="field-note">
          The same tools Genie uses are available to any MCP client at <code>/mcp</code> with a
          bearer token. Your carts and orders are yours alone: a second diner cannot read, cancel or
          even list them.
        </p>
        <button
          type="button"
          className="btn-ghost"
          onClick={() => {
            auth.signOut();
            window.location.assign('/');
          }}
        >
          Sign out
        </button>
      </div>
    </Page>
  );
}
