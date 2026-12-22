/** Shared view types for the Recon Monitor console pages. */

import type { Assessment } from '../../types';

export interface DorkTemplateView {
  id: number;
  source: string;
  externalId: string;
  category: string;
  title: string | null;
  dork: string;
  description: string | null;
  remediation: string | null;
  severityHint: string | null;
  tags: string[];
  enabled: boolean;
  target: 'domain' | 'term';
  lastScannedAt: string | null;
  /** False when the dork targets technology none of the repositories use. */
  relevant: boolean;
  relevanceReason: string | null;
}

export interface StackView {
  filtered: boolean;
  source: 'repositories' | 'config' | 'none';
  repositories: number;
}

export interface CatalogPayload {
  stack: StackView;
  templates: DorkTemplateView[];
}

export interface ChecklistItem {
  id: number;
  title: string | null;
  query: string | null;
  url: string | null;
  skipped: boolean;
  reason?: string;
  remediation?: string;
}

export interface ChecklistGroup {
  category: string;
  items: ChecklistItem[];
}

export interface ChecklistPayload {
  stack: StackView & { omitted: Array<{ id: number; title: string | null; reason: string }> };
  domains: Array<{ domain: string; groups: ChecklistGroup[] }>;
  invalid: string[];
}

export interface SearchProviderView {
  name: string;
  label: string;
  fidelity: 'high' | 'medium' | 'low';
  enabled: boolean;
  defaultEnabled: boolean;
  overridden: boolean;
  disabledReason: string | null;
  unconfiguredReason: string | null;
  hasKey: boolean;
  keyHint: string | null;
  envLocked: boolean;
  editable: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface DorkFindingView {
  id: number;
  assetId: number;
  assetValue: string;
  templateId: number;
  category: string | null;
  provider: string;
  url: string;
  title: string | null;
  evidenceHint: string | null;
  verdict: string;
  reason: string | null;
  severity: string;
  status: string;
  remediation: string | null;
  assessment: Assessment | null;
  firstObservedAt: string | null;
  observedAt: string | null;
  /** When the alert went out; null below the alert threshold or until sent. */
  notifiedAt?: string | null;
  /** Which channels that alert reached; null when not recorded. */
  notifiedChannels?: { channel: string; ok: boolean }[] | null;
}

export type SurfaceKind = 'subdomain' | 'certificate' | 'port' | 'service' | 'registrar' | 'nameserver' | 'status' | 'expiry' | 'archived_host' | 'archived_url';

/** A source that answered for a domain but has no data for one kind (a redacted or unregistered name). Not an error. */
export interface SurfaceUnavailable {
  domain: string;
  source: string;
  kind: SurfaceKind;
  reason: string;
}

/** One thing the passive sources say an owned domain exposes. */
export interface SurfaceItem {
  id: number;
  assetId: number;
  kind: SurfaceKind;
  value: string;
  source: string;
  details: Record<string, unknown>;
  firstSeenRunId: number | null;
  lastSeenRunId: number | null;
  firstSeenAt: string;
  lastSeenAt: string;
  removedAt: string | null;
  /** Archived hosts only: also a current subdomain, decided by the server against all of them. */
  alsoLive?: boolean;
  /** First seen in the latest finished run. */
  isNew: boolean;
}

export interface SurfaceChange {
  id: number;
  assetId: number;
  runId: number | null;
  kind: SurfaceKind;
  value: string;
  change: 'added' | 'removed';
  at: string;
}

/** One recorded recon run: the active dork scan, or a surface collection. */
export interface ReconRun {
  id: number;
  kind: 'dork' | 'surface' | 'checks';
  status: 'running' | 'ok' | 'partial' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  summary: Record<string, unknown>;
  error: string | null;
}

export interface SurfacePayload {
  enabled: boolean;
  lastRun: ReconRun | null;
  items: SurfaceItem[];
  removed: SurfaceChange[];
}

export interface SurfaceSourceView {
  name: string;
  label: string;
  kinds: SurfaceKind[];
  note: string;
  enabled: boolean;
  defaultEnabled: boolean;
  requiresKey: boolean;
  /** A key is accepted and lifts a limit, but the source runs without one. */
  keyOptional: boolean;
  unconfiguredReason: string | null;
  hasKey: boolean;
  keyHint: string | null;
  envLocked: boolean;
}

export interface ScanState {
  state?: string;
  jobId?: string | null;
  startedAt?: string | null;
  progress?: Record<string, unknown> | null;
}

/** One takeover or mail-security finding on an owned domain. */
export interface ReconCheckView {
  id: number;
  assetId: number;
  assetValue: string;
  checkId: string;
  family: 'takeover' | 'mail';
  title: string;
  remediation: string | null;
  /** The name the check is about: a subdomain, or the domain itself for mail. */
  subject: string;
  severity: string;
  verdict: 'confirmed' | 'unverified';
  /** Why an unverified finding is not proven. */
  reason: string | null;
  evidence: Record<string, unknown>;
  status: string;
  resolvedBy: 'auto' | 'operator' | null;
  firstObservedAt: string | null;
  observedAt: string | null;
  notifiedAt: string | null;
}

/** What the last checks run could look at, per domain. */
export interface ChecksCoverage {
  hosts: number;
  takeover: 'checked' | 'no subdomain inventory' | 'error';
  mail: 'ok' | 'error';
  needsProbe: number;
  unknown: number;
  opened: number;
  reopened: number;
  resolved: number;
}

export interface ChecksPayload {
  enabled: boolean;
  lastRun: (Omit<ReconRun, 'kind'> & { kind: 'checks' }) | null;
  coverage: Record<string, ChecksCoverage>;
  checks: ReconCheckView[];
}
