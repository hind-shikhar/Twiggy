import { useState } from 'react';
import type { TraceStep } from '../types';

/**
 * The visible tool-call trace (brief G1).
 *
 * Collapsed to a one-line summary by default, because a diner wants food rather than telemetry,
 * but every call, its arguments, its outcome and its latency are one tap away. Refusals are shown
 * in full and never hidden: when the server blocks a dish, that is the most important thing on
 * screen.
 */
export function ToolTrace({ steps, live }: { steps: TraceStep[]; live: boolean }) {
  const blocked = steps.filter((s) => s.ok === false);
  const [open, setOpen] = useState(false);
  if (steps.length === 0) return null;

  const expanded = open || blocked.length > 0;
  const done = steps.filter((s) => s.ok !== undefined).length;

  return (
    <div className="trace">
      <button className="trace-head" onClick={() => setOpen((v) => !v)} aria-expanded={expanded}>
        <span>{live && done < steps.length ? 'Working' : 'Tool calls'}</span>
        <span className="count">
          {done}/{steps.length}
          {blocked.length > 0 ? ` - ${blocked.length} refused` : ''}
        </span>
        <span style={{ marginLeft: 'auto', color: 'var(--faint)' }}>{expanded ? '-' : '+'}</span>
      </button>

      {expanded && (
        <div className="trace-rows">
          {steps.map((s) => (
            <div
              key={s.id}
              className={`trace-row ${s.ok === false ? 'is-error' : ''} ${s.ok === undefined ? 'is-pending' : ''}`}
            >
              <span className="dot" />
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
                <span>
                  <span className="name">{s.name}</span>
                  {s.code && <span className="detail"> [{s.code}]</span>}
                </span>
                {Object.keys(s.args).length > 0 && (
                  <span className="trace-args">{JSON.stringify(s.args)}</span>
                )}
                {s.summary && <span className="detail">{s.summary}</span>}
              </span>
              {s.durationMs !== undefined && s.durationMs > 0 && (
                <span className="ms">{s.durationMs}ms</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
