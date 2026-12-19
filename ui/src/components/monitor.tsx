import { useId, type ReactNode } from 'react';
import { formatDate } from './ui';

/**
 * Pieces shared by the Breach Monitor, Dark Web and Recon Monitor pages, so the
 * three modules read the same way: a page head, then what needs action, then
 * the technical detail one click further in.
 */

/** Title band on the desktop, above the windows. */
export function PageHead({
  crumbs,
  title,
  subtitle,
  meta,
  actions,
}: {
  crumbs?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div className="grow">
        {crumbs ? <div className="crumbs">{crumbs}</div> : null}
        <p className="page-title">{title}</p>
        {subtitle ? <p className="page-sub">{subtitle}</p> : null}
        {meta ? (
          <div className="row" style={{ marginTop: '0.45rem' }}>
            {meta}
          </div>
        ) : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}

const CHANNEL_LABEL: Record<string, string> = {
  slack: 'Slack',
  teams: 'Teams',
  discord: 'Discord',
  telegram: 'Telegram',
};

/**
 * When the one instant alert went out, and the channels it reached beside it.
 * Only for records that really alert (breach incidents, recon findings at or
 * above the threshold). A channel whose send failed is named as failed; an
 * alert from before channels were recorded names none rather than guessing.
 */
export function AlertChip({
  notifiedAt,
  channels,
  pending,
}: {
  notifiedAt: string | null | undefined;
  channels?: { channel: string; ok: boolean }[] | null;
  pending: string;
}) {
  return (
    <>
      <span className="alert-chip" data-sent={notifiedAt ? 'true' : 'false'}>
        <span aria-hidden="true">🔔</span>
        {notifiedAt ? `Alerted ${formatDate(notifiedAt)}` : pending}
      </span>
      {notifiedAt && channels ? (
        <span className="alert-channels">
          {channels.length === 0
            ? 'no channel configured'
            : channels.map((delivery, index) => (
                <span key={delivery.channel} data-ok={delivery.ok ? 'true' : 'false'}>
                  {index > 0 ? ' · ' : ''}
                  {CHANNEL_LABEL[delivery.channel] ?? delivery.channel}
                  {delivery.ok ? '' : ' (failed)'}
                </span>
              ))}
        </span>
      ) : null}
    </>
  );
}

const STEPS = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'] as const;

/** The status lifecycle with the current step filled in. */
export function StatusSteps({ status }: { status: string }) {
  return (
    <ol className="steps" aria-label="Status">
      {STEPS.map(step => (
        <li key={step}>
          <span className="badge" data-status={step} aria-current={step === status ? 'step' : undefined}>
            {step}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Tabs inside a window. Buttons, not routes: the panel changes, the page does not. */
export function PanelTabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
  children,
}: {
  label: string;
  tabs: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  children: ReactNode;
}) {
  const base = useId();
  return (
    <>
      <div className="panel-tabs" role="tablist" aria-label={label}>
        {tabs.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${base}-${tab.id}`}
            aria-selected={tab.id === value}
            aria-controls={`${base}-panel`}
            onClick={() => onChange(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-${value}`}>
        {children}
      </div>
    </>
  );
}

/** A collapsible group. Native <details>, so it works without script state. */
export function Disclosure({
  summary,
  count,
  note,
  open,
  flush,
  children,
}: {
  summary: ReactNode;
  count?: number;
  note?: ReactNode;
  open?: boolean;
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="disclosure" open={open}>
      <summary>
        {summary}
        {count !== undefined ? <span className="count">({count})</span> : null}
        {note ? <span className="note">{note}</span> : null}
      </summary>
      <div className={`disclosure-body${flush ? ' flush' : ''}`}>{children}</div>
    </details>
  );
}

export const SEVERITY_ORDER = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];

/** Severity rank for sorting, unknown values last. */
export function severityRank(severity: string): number {
  const index = SEVERITY_ORDER.indexOf(severity);
  return index === -1 ? SEVERITY_ORDER.length : index;
}

/**
 * The kind a breach incident carries in its fingerprint (`<asset>:<kind>:…`),
 * the same key the weekly report splits the dark-web section by.
 */
export function incidentKind(fingerprint: string): string | null {
  return fingerprint.split(':')[1] ?? null;
}

export const DARKWEB_KINDS: Record<string, string> = {
  darkweb: 'Dark-web mention',
  ransomware: 'Ransomware listing',
};
