import type { ReactNode } from 'react';
import type { Profile } from '../types';
import { hrefFor, navHandler, type Route } from '../lib/router';

/**
 * The app shell: a header that says who is ordering, and a tab bar.
 *
 * Twiggy was one screen -- a chat -- which left the commerce API invisible: 120 restaurants and
 * 3,000 dishes with no way to look at them, and an order history you could only ask about. The
 * tabs put the product's four real surfaces side by side, with Genie still the one it opens on.
 */

const TABS: { route: Route; label: string; icon: ReactNode }[] = [
  {
    route: { name: 'chat' },
    label: 'Genie',
    icon: (
      <path d="M3.5 5.5h17v10h-9l-5 3.5v-3.5h-3z" />
    ),
  },
  {
    route: { name: 'browse' },
    label: 'Browse',
    icon: <path d="M4 4.5h7v7H4zm9 0h7v7h-7zm-9 9h7v7H4zm9 0h7v7h-7z" />,
  },
  {
    route: { name: 'orders' },
    label: 'Orders',
    icon: <path d="M5 3.5h14l1 17H4zM9 7.5a3 3 0 0 0 6 0" />,
  },
  {
    route: { name: 'you' },
    label: 'You',
    icon: <path d="M12 3.5a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM4.5 20.5a7.5 7.5 0 0 1 15 0z" />,
  },
];

export function TabBar({ active, go }: { active: Route['name']; go: (to: Route) => void }) {
  return (
    <nav className="tabbar" aria-label="Sections">
      {TABS.map((tab) => {
        const current = tab.route.name === active || (active === 'menu' && tab.route.name === 'browse');
        return (
          <a
            key={tab.label}
            href={hrefFor(tab.route)}
            onClick={navHandler(go, tab.route)}
            aria-current={current ? 'page' : undefined}
            className={current ? 'tab tab--on' : 'tab'}
          >
            <svg viewBox="0 0 24 24" aria-hidden focusable="false">
              {tab.icon}
            </svg>
            <span>{tab.label}</span>
          </a>
        );
      })}
    </nav>
  );
}

/** The one orange action, docked above the tab bar, with the amount always beside it. */
export function StickyBar({ children }: { children: ReactNode }) {
  return <div className="stickybar">{children}</div>;
}

export function AppHeader({
  profile,
  title,
  back,
  right,
}: {
  profile?: Profile | null;
  title?: string;
  back?: () => void;
  right?: ReactNode;
}) {
  const allergens = profile?.allergens.length
    ? profile.allergens.map((a) => a.replace('_', ' ')).join(', ')
    : null;

  return (
    <header className="header">
      {back && (
        <button type="button" className="icon-btn" aria-label="Back" onClick={back}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden focusable="false">
            <path d="M15 4l-8 8 8 8" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}

      {title ? (
        <div className="header-title">{title}</div>
      ) : (
        <div>
          <div className="wordmark">
            Twiggy<i />
          </div>
          <div className="header-sub">Genie</div>
        </div>
      )}

      <div className="header-spacer" />

      {!title && profile && (
        <>
          <span className="chip" title={`Delivering to ${profile.address_line}`}>
            {profile.diet === 'nonveg' ? 'All foods' : profile.diet} - {profile.city}
          </span>
          {allergens && (
            <span className="chip chip--alert" title="Enforced by the server, not just the prompt">
              no {allergens}
            </span>
          )}
        </>
      )}

      {right}
    </header>
  );
}

/** A scrolling body that leaves room for the tab bar and any sticky action above it. */
export function Page({
  children,
  sticky = false,
  className,
}: {
  children: ReactNode;
  sticky?: boolean;
  className?: string;
}) {
  return (
    <div className={`page${sticky ? ' page--sticky' : ''}${className ? ` ${className}` : ''}`}>{children}</div>
  );
}

export function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="section-title">
      <h2>{children}</h2>
      {aside}
    </div>
  );
}
