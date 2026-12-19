export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';
export type Status = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
export type FeedStatus = 'OK' | 'EMPTY' | 'ERROR' | 'DISABLED' | 'NOT_CONFIGURED';

export interface Vulnerability {
  id: number;
  cve_id: string;
  title: string | null;
  description: string | null;
  severity: Severity;
  cvss_score: number | null;
  exploited: 0 | 1;
  source: string;
  source_url: string | null;
  affectedTechnologies: string[];
  status: Status;
  status_changed_by: string | null;
  status_changed_at: string | null;
  client_explanation: string | null;
  first_seen_at: string;
  last_seen_at: string;
  resolved_at: string | null;
  /** Published proofs of concept (dark-web catalog). Not the same as `exploited`. */
  public_exploit_refs?: PublicExploitRef[];
}

export interface PublicExploitRef {
  source: string;
  url: string;
  type: string;
}

export interface VulnerabilityPage {
  count: number;
  total: number;
  limit: number;
  offset: number;
  /** How much of the database is about this fleet at all. */
  relevance: { total: number; affecting: number; infrastructure: number };
  vulnerabilities: Vulnerability[];
}

/** One CVE's outcome in a batch: partial success is the normal case. */
export interface BatchStatusOutcome {
  cveId: string;
  ok: boolean;
  status?: Status;
  error?: string;
}

export interface BatchStatusResult {
  requested: number;
  changed: number;
  skipped: number;
  changedIds: string[];
  results: BatchStatusOutcome[];
  /**
   * Acknowledging writes a mitigation guide, which is a model call per CVE and
   * so runs as a job. Null when nothing moved, or when the batch was a resolve.
   */
  mitigation: {
    accepted: boolean;
    jobId: string | null;
    queued: number;
    reason?: string;
  } | null;
}

/**
 * The batch text job, as the console polls it.
 *
 * Every field under `progress` is optional for the same reason the fleet scan's
 * are: the worker writes the row as it goes, so it can be read before it says
 * anything at all.
 */
export interface ExplainBatchState {
  running: boolean;
  jobId?: string | null;
  startedAt: string | null;
  progress: {
    kind?: 'explanation' | 'mitigation';
    total?: number;
    done?: number;
    written?: number;
    skipped?: number;
    failed?: number;
    current?: string | null;
    errors?: { cveId: string; error: string }[];
    errorsTruncated?: boolean;
  } | null;
  lastRun: {
    jobId?: string;
    startedAt: string;
    finishedAt: string;
    ok: boolean;
    error?: string | null;
    output?: {
      kind?: string;
      total?: number;
      written?: number;
      skipped?: number;
      failed?: number;
    } | null;
  } | null;
}

export interface TimelineEvent {
  at: string;
  event: string;
  detail: string | null;
}

export interface VulnerabilityDetail {
  vulnerability: Vulnerability;
  timeline: TimelineEvent[];
  affectedRepositories: Repository[];
  owners: Owner[];
}

export interface Stats {
  total: number;
  exploited: number;
  lastSeenAt: string | null;
  byStatus: Record<string, number>;
  bySeverity: Record<string, number>;
  bySource: Record<string, number>;
}

export interface FeedHealth {
  name: string;
  label: string;
  enabled: boolean;
  status: FeedStatus;
  detail: string | null;
  count: number;
  withCvss: number;
  severities: Record<string, number>;
  latencyMs: number;
}

export interface CatalogEntry {
  name: string;
  abbreviation: string;
  url: string;
  apiUrl: string | null;
  maintainer: string;
  region: string;
  category: string;
  free: boolean;
  hasApi: boolean;
  description: string;
  feed: string | null;
  noAdapterReason: string | null;
}

export interface FeedSource {
  name: string;
  label: string;
  enabled: boolean;
  defaultEnabled: boolean;
  overridden: boolean;
  disabledReason: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  catalog: CatalogEntry | null;
}

export interface CatalogPayload {
  count: number;
  implemented: number;
  databases: CatalogEntry[];
}

export interface FeedHealthReport {
  checkedAt: string;
  cached: boolean;
  feeds: FeedHealth[];
}

export interface Repository {
  id: number;
  name: string;
  url: string;
  provider: string;
  org_key: string | null;
  default_branch: string;
  last_scanned_at: string | null;
  enabled: 0 | 1;
  deleted_at: string | null;
  primary_language: string | null;
  /** JSON object of language -> bytes, as stored. */
  languages: string | null;
  /** JSON array, as stored. */
  topics: string | null;
  description: string | null;
  archived: 0 | 1;
  risk?: RepositoryRisk;
}

/** How exposed a repository is, as returned alongside the list. */
export interface RepositoryRisk {
  total: number;
  /** Of `total`: the advisory's range reaches a declared version. */
  confirmed: number;
  /** Of `total`: could not be checked against a range. */
  unverified: number;
  bySeverity: Record<string, number>;
  exploited: boolean;
  worst: Severity | null;
}

export interface RepositoryVulnerability {
  cveId: string;
  title: string | null;
  severity: Severity;
  cvssScore: number | null;
  exploited: boolean;
  status: Status;
  source: string;
  firstSeenAt: string;
  /** `affected` if any match is proven, else `unverified`. */
  verdict: MatchVerdict;
  matches: {
    dependency: string;
    ecosystem: string;
    version: string | null;
    manifestFile: string | null;
    verdict: MatchVerdict;
    /** Why it could not be checked; null when it was. */
    reason: string | null;
    /** First patched version(s), when the advisory says. */
    patchedIn: string | null;
  }[];
}

/** Whether an advisory's version range was checked against what a repository declares. */
export type MatchVerdict = 'affected' | 'unverified';

export interface RepositoryRiskReport {
  repository: { id: number; name: string; url: string; enabled: boolean };
  count: number;
  confirmed: number;
  unverified: number;
  exploited: number;
  bySeverity: Record<string, number>;
  worst: Severity | null;
  vulnerabilities: RepositoryVulnerability[];
}

export interface RepositoryPage {
  count: number;
  total: number;
  limit: number;
  offset: number;
  atRisk: number;
  facets: {
    organizations: { value: string; count: number }[];
    languages: { value: string; count: number }[];
  };
  repositories: Repository[];
}

export interface Organization {
  id: number;
  key: string;
  login: string;
  name: string | null;
  provider: string;
  enabled: boolean;
  hasToken: boolean;
  tokenHint: string | null;
  lastImportAt: string | null;
  repositories?: { total: number; enabled: number };
}

export interface ImportResult {
  org: string;
  login: string;
  found: number;
  imported: number;
  skippedDeleted: string[];
  notFound: string[];
  archived: number;
}

/** A repository as it exists on the provider, before anything is imported. */
export interface RemoteRepository {
  name: string;
  url: string;
  defaultBranch: string;
  primaryLanguage: string | null;
  topics: string[];
  description: string | null;
  archived: boolean;
  state: 'new' | 'tracked' | 'removed';
  enabled: boolean | null;
}

export interface RemoteRepositoryList {
  org: string;
  login: string;
  count: number;
  /** What the token can actually reach for this login. */
  access: {
    kind: 'organization' | 'self' | 'user';
    visibility: 'all' | 'public';
    authenticatedAs: string | null;
  };
  repositories: RemoteRepository[];
}

export interface TechnologyReport {
  repository: { id: number; name: string; url: string };
  primaryLanguage: string | null;
  languages: { name: string; bytes: number; share: number | null }[];
  topics: string[];
  ecosystems: { name: string; packages: number }[];
  dependencyCount: number;
  lastScannedAt: string | null;
}

export interface Dependency {
  id: number;
  ecosystem: string;
  name: string;
  version: string | null;
  opencve_vendor: string | null;
  opencve_product: string | null;
  manifest_file: string | null;
  latest_version: string | null;
  latest_checked_at: string | null;
  latest_error: string | null;
  /** Computed: the declared version is not the latest published one. */
  outdated: boolean;
  versionState: 'current' | 'behind' | 'unknown';
  versionGap: 'major' | 'minor' | 'patch' | null;
  versionNote: string | null;
}

export interface VersionCheckState {
  running: boolean;
  startedAt: string | null;
  progress: {
    total: number;
    done: number;
    outdated: number;
    failed: number;
    current: string | null;
  } | null;
  lastRun: {
    startedAt: string;
    finishedAt: string;
    ok: boolean;
    checked: number;
    failed: number;
    error?: string;
  } | null;
}

export interface DependencyGroup {
  ecosystem: string;
  count: number;
  outdated: number;
  unchecked: number;
}

export interface DependencyPage {
  count: number;
  outdated: number;
  unchecked: number;
  groups: DependencyGroup[];
  repository: Repository;
  dependencies: Dependency[];
  versionCheck: VersionCheckState;
}

export interface Owner {
  id: number;
  name: string;
  email: string;
  slack_user_id: string | null;
  telegram_chat_id: string | null;
}

export interface Assignment {
  id: number;
  owner_id: number;
  target_type: string;
  target_value: string;
}

export interface Setting {
  key: string;
  label: string;
  help: string | null;
  type: 'boolean' | 'string' | 'number';
  value: boolean | string | number;
  source: 'env' | 'database' | 'config';
  editable: boolean;
  envVar: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface Credential {
  key: string;
  label: string;
  envVar: string;
  configured: boolean;
}

export interface SettingsPayload {
  settings: Setting[];
  credentials: Credential[];
}

export interface EmailProviderField {
  name: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder: string | null;
  help: string | null;
}

export interface EmailProvider {
  id: string;
  label: string;
  docsUrl: string;
  defaults: { host?: string; port?: number; username?: string };
  note: string | null;
  fields: EmailProviderField[];
}

export interface EmailConfig {
  provider: string;
  host: string | null;
  port: number | null;
  username: string | null;
  hasSecret: boolean;
  secretHint: string | null;
  from: string | null;
  recipients: string | null;
  template: 'professional' | 'minimal';
  enabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface EmailPayload {
  providers: EmailProvider[];
  config: EmailConfig;
  envLocked: boolean;
  envVars: string[];
  status: {
    ready: boolean;
    reason: string | null;
    source: 'env' | 'database' | 'none';
    recipients: number;
  };
}

export interface FleetScanState {
  running: boolean;
  /** The queue's job id, once there is one. */
  jobId?: string | null;
  startedAt: string | null;
  /**
   * Written by the worker as it goes, so a field can be missing simply because
   * the sweep has not reached that stage yet. Optional on purpose: reading
   * `.length` off an absent array blanked this whole page once.
   */
  progress: {
    organizations?: { total: number; done: number; current: string | null };
    repositories?: {
      total: number;
      done: number;
      current: string | null;
      concurrency?: number;
      /** Still being read. The tail of a sweep looks stuck without it. */
      inFlight?: number;
    };
    dependencies?: number;
    errors?: string[];
  } | null;
  lastRun: {
    jobId?: string;
    startedAt: string;
    finishedAt: string;
    ok: boolean;
    error?: string | null;
    repositories?: number;
    dependencies?: number;
    errors?: string[];
  } | null;
}

export interface LlmProvider {
  id: string;
  label: string;
  kind: 'local' | 'hosted';
  api: 'openai' | 'anthropic' | 'ollama';
  baseUrl: string;
  defaultModel: string;
  requiresKey: boolean;
  docsUrl: string;
  note: string | null;
}

/** What a model server says it can run; see GET /settings/llm/models. */
export interface ModelListing {
  reachable: boolean;
  models: string[];
  error?: string;
  hint?: string;
}

export interface LlmPayload {
  providers: LlmProvider[];
  config: {
    provider: string;
    model: string | null;
    baseUrl: string | null;
    hasApiKey: boolean;
    apiKeyHint: string | null;
    enabled: boolean;
    updatedAt: string | null;
    updatedBy: string | null;
  };
  envLocked: boolean;
  envVars: string[];
  status: {
    ready: boolean;
    reason: string | null;
    source: 'env' | 'database' | 'config' | 'none';
    provider: string | null;
    model: string | null;
    kind: 'local' | 'hosted' | null;
  };
}

export interface TeamsPayload {
  config: {
    hasWebhook: boolean;
    webhookHint: string | null;
    enabled: boolean;
    updatedAt: string | null;
    updatedBy: string | null;
  };
  envLocked: boolean;
  envVars: string[];
  status: { ready: boolean; reason: string | null; source: 'env' | 'database' | 'none' };
}

/** Discord is the same shape as Teams: one incoming webhook, one channel. */
export type DiscordPayload = TeamsPayload;

export interface TelegramChats {
  count: number;
  chats: {
    chat_id: string;
    type: string | null;
    title: string | null;
    username: string | null;
    last_seen_at: string;
  }[];
}

export interface CallbackState {
  url: string | null;
  source: 'PUBLIC_URL' | 'tunnel' | 'none';
  provider: string | null;
  reason: string | null;
  establishedAt: string | null;
  published: { slack: boolean; telegram: boolean };
  providers: { name: string; label: string; configured: boolean; reason: string | null }[];
}

export interface TelegramPayload {
  config: {
    hasToken: boolean;
    tokenHint: string | null;
    chatId: string | null;
    notifyOwners: boolean;
    enabled: boolean;
    updatedAt: string | null;
    updatedBy: string | null;
  };
  webhook: {
    registered: boolean;
    url: string | null;
    setAt: string | null;
    hasSecret: boolean;
    live?: {
      url: string | null;
      pendingUpdates: number;
      lastErrorAt: string | null;
      lastErrorMessage: string | null;
    } | null;
  };
  envLocked: boolean;
  envVars: string[];
  status: { ready: boolean; reason: string | null; source: 'env' | 'database' | 'none' };
}

export interface ScanState {
  running: boolean;
  startedAt: string | null;
  lastRun: { startedAt: string; finishedAt: string; ok: boolean; error: string | null } | null;
}

export interface SlackPayload {
  modes: string[];
  config: {
    mode: 'webhook' | 'bot';
    hasWebhook: boolean;
    webhookHint: string | null;
    hasBotToken: boolean;
    botHint: string | null;
    hasSigningSecret: boolean;
    signingHint: string | null;
    hasAppToken: boolean;
    appTokenHint: string | null;
    appId: string | null;
    destination: string | null;
    destinationKind: 'none' | 'channel' | 'user';
    notifyOwners: boolean;
    enabled: boolean;
    updatedAt: string | null;
    updatedBy: string | null;
  };
  envLocked: boolean;
  envVars: string[];
  env: {
    webhookUrl: boolean;
    signingSecret: boolean;
    appToken: boolean;
    appId: boolean;
    enabled: boolean | null;
  };
  interactivity: { configured: boolean; source: 'env' | 'database' | 'none'; envVar: string };
  status: {
    ready: boolean;
    reason: string | null;
    source: 'env' | 'database' | 'config' | 'none';
    mode: string;
  };
}

/** A vulnerability as the report presents it — the short version, for reading. */
export interface ReportVulnerability {
  cveId: string;
  title: string | null;
  severity: string;
  cvssScore: number | null;
  exploited: boolean;
  status: string;
  source: string | null;
  sourceUrl: string | null;
  /** The model's explanation, or the advisory text trimmed. Null when neither. */
  explanation: string | null;
  /** Only on the affecting section: the dependencies it arrives through. */
  via?: {
    dependency: string;
    ecosystem: string;
    version?: string | null;
    manifestFile: string | null;
    verdict?: MatchVerdict;
    patchedIn?: string | null;
  }[];
}

/** A section the report caps: `count` is the truth, the rows are a sample. */
export interface ReportSection {
  count: number;
  /** Still open, whatever the window. Absent on sections that do not track it. */
  openCount?: number;
  shown: number;
  vulnerabilities: ReportVulnerability[];
}

export interface WeeklyReport {
  generatedAt: string;
  windowDays: number;
  since: string;
  scoped: boolean;
  totalCount: number;
  affecting: {
    count: number;
    openCount: number;
    repositories: {
      id: number;
      name: string;
      url: string;
      worstSeverity: string | null;
      vulnerabilities: (ReportVulnerability & {
        via: { dependency: string; ecosystem: string; manifestFile: string | null }[];
      })[];
    }[];
  };
  infrastructure: ReportSection;
  other: ReportSection;
  dependencies: {
    count: number;
    repositories: {
      id: number;
      name: string;
      url: string;
      dependencies: {
        ecosystem: string;
        name: string;
        declared: string | null;
        latest: string;
        gap: string | null;
        manifestFile: string | null;
      }[];
    }[];
  };
  openTotal: number;
  openBySeverity: Record<string, number>;
  /** Null when neither the Breach Monitor nor investigations are on. */
  darkweb?: DarkwebReportSection | null;
  /** Leaks first seen in the window (dark-web kinds excluded); null while the Breach Monitor is off. */
  breach?: MonitorReportSection<BreachReportItem> | null;
  /** Recon findings first observed in the window; null while the Recon Monitor is off. */
  recon?: MonitorReportSection<ReconReportItem> | null;
}

/** A monitor's section of the digest: `count` is the whole, `items` the worst ten. */
export interface MonitorReportSection<T> {
  quiet: boolean;
  summary: string;
  count: number;
  openCount: number;
  bySeverity: Record<string, number>;
  items: T[];
}

export interface BreachReportItem {
  id: number;
  title: string;
  severity: string;
  status: string;
  source: string | null;
  assetValue: string | null;
  firstSeenAt: string | null;
}

export interface ReconReportItem {
  id: number;
  url: string;
  assetValue: string | null;
  category: string | null;
  severity: string;
  status: string;
  firstObservedAt: string | null;
}

/** How the weekly digest goes out, beside it on GET /reports/weekly. */
export interface ReportDelivery {
  cron: string;
  email: boolean;
  telegram: boolean;
  subscribedRepositories: number;
}

/** A dark-web row in the digest: a ransomware listing or a dark-web mention. */
export interface DarkwebReportItem {
  id: number;
  title: string;
  severity: string;
  status: string;
  source: string | null;
  firstSeenAt: string | null;
}

export interface DarkwebReportSection {
  quiet: boolean;
  summary: string;
  listings: { count: number; items: DarkwebReportItem[] };
  mentions: { count: number; items: DarkwebReportItem[] };
  investigations: { count: number; items: { id: number; query: string; status: string }[] };
}

/**
 * A list the report caps: `count` is the whole truth, `items` a sample of it.
 */
export interface CappedList<T> {
  count: number;
  shown: number;
  items: T[];
}

/**
 * Four states, never three. `unchecked` is a dependency nobody has compared
 * with a registry — unknown, not up to date.
 */
export interface DependencyStateCounts {
  current: number;
  behind: number;
  unknown: number;
  unchecked: number;
}

export interface BehindPackage {
  ecosystem: string;
  name: string;
  latest: string | null;
  worstGap: 'major' | 'minor' | 'patch' | null;
  /** Up to three of the versions declared for it across the fleet. */
  declared: string[];
  repositories: number;
}

export interface ReportRepository {
  id: number;
  name: string;
  url: string;
  lastScannedAt: string | null;
  total: number;
  behind: number;
  unchecked: number;
}

export interface DependencyReport {
  generatedAt: string;
  scope: {
    kind: 'fleet' | 'repository';
    repository: { id: number; name: string; url: string } | null;
  };
  coverage: {
    repositories: number;
    scanned: number;
    neverScanned: number;
    staleScans: number;
    staleAfterDays: number;
    oldestScanAt: string | null;
    newestScanAt: string | null;
  };
  dependencies: {
    total: number;
    packages: number;
    manifests: number;
    ecosystems: number;
    byState: DependencyStateCounts;
    checkedAt: { oldest: string | null; newest: string | null };
  };
  updates: {
    behind: number;
    byGap: { major: number; minor: number; patch: number; other: number };
    packages: CappedList<BehindPackage>;
    repositories: CappedList<ReportRepository>;
  };
  technologies: {
    languages: { name: string; bytes: number; repositories: number; share: number | null }[];
    totalBytes: number;
    ecosystems: {
      name: string;
      packages: number;
      behind: number;
      unchecked: number;
      repositories: number;
    }[];
    topics: { name: string; repositories: number }[];
    manifests: { file: string; packages: number; repositories: number }[];
  };
  repositories: CappedList<ReportRepository>;
  /** What the report does not know, in the words it would use out loud. */
  notes: { level: 'warn' | 'info'; text: string }[];
}

// --- Breach Monitor --------------------------------------------------------

export type AssetKind = 'DOMAIN' | 'EMAIL' | 'EMAIL_PATTERN' | 'IP_ADDRESS' | 'USERNAME' | 'KEYWORD' | 'HASH' | 'TECHNOLOGY';

/** Kinds the active recon scan can search as a quoted term, once opted in. */
export const RECON_TERM_KINDS: AssetKind[] = ['KEYWORD', 'EMAIL', 'USERNAME'];

/**
 * The model's assessment of a breach incident or recon finding — context only,
 * never the severity. `error` replaces the rest when generation failed.
 */
export type Assessment =
  | {
      summary: string;
      risk: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';
      reasoning: string;
      nextSteps: string[];
      model: string;
      generatedAt: string;
      error?: undefined;
    }
  | { error: string; model: string; generatedAt: string };

export interface MonitoredAsset {
  id: number;
  kind: AssetKind;
  value: string;
  pattern: string | null;
  label: string | null;
  enabled: boolean;
  reconEnabled: boolean;
  /** Whose domain it is. Only DOMAIN assets can be 'third_party'. */
  ownership: AssetOwnership;
  createdAt: string;
  updatedAt: string;
}

export type AssetOwnership = 'owned' | 'third_party';

export type IncidentStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';

/**
 * Redacted evidence summary stored on the incident. It is a jsonb object, not a
 * string — the API only ever puts the masked hint in `evidenceHint`, never a
 * plaintext secret.
 */
export interface BreachEvidence {
  evidenceHint?: string | null;
  assetValue?: string | null;
  assetKind?: string | null;
  matchKind?: string | null;
  verdict?: string | null;
  reason?: string | null;
  sourceRef?: string | null;
  /** The dark-web investigation whose results produced this incident, when one did. */
  investigationId?: number | null;
}

export interface BreachIncident {
  id: number;
  fingerprint: string;
  title: string;
  severity: string;
  status: IncidentStatus;
  assetId: number | null;
  sourceName: string;
  recordCount: number;
  evidence: BreachEvidence | null;
  assessment: Assessment | null;
  firstSeenAt: string;
  lastSeenAt: string;
  statusChangedBy: string | null;
  statusChangedAt: string | null;
  resolvedAt: string | null;
  /** When the one instant alert went out; null until it has. */
  notifiedAt?: string | null;
  /** Which channels that alert reached; null when it was not recorded (older alerts). */
  notifiedChannels?: AlertDelivery[] | null;
  /** `other` for a leak, `darkweb` or `ransomware` for the Dark Web's alerts. */
  kind?: 'darkweb' | 'ransomware' | 'other';
  /** Why a resolved incident was closed: fixed, or dismissed as not relevant. */
  resolution?: 'fixed' | 'dismissed' | null;
}

/** One channel an instant alert was sent to, and whether the send worked. */
export interface AlertDelivery {
  channel: string;
  ok: boolean;
}

export interface BreachFinding {
  id: number;
  assetId: number | null;
  assetKind: string;
  assetValue: string;
  sourceName: string;
  sourceRef: string | null;
  matchKind: string;
  verdict: string;
  reason: string | null;
  evidenceHint: string | null;
  severity: string;
  observedAt: string;
}

/** One collection run of a breach source: answered with items, with nothing, or not at all. */
export interface BreachSourceRun {
  state: 'ok' | 'EMPTY' | 'failed';
  items: number;
  error: string | null;
  ranAt: string;
}

export interface BreachSource {
  name: string;
  label: string;
  kind: string;
  tier: string;
  enabled: boolean;
  defaultEnabled: boolean;
  overridden: boolean;
  disabledReason: string | null;
  unconfiguredReason: string | null;
  /** How a configured source is running right now, e.g. a fallback. */
  statusNote?: string | null;
  /** How the last collection run ended; null until the source has run once. */
  lastRun?: BreachSourceRun | null;
  requiresKey?: boolean;
  hasKey: boolean;
  keyHint: string | null;
  envLocked: boolean;
  /** Browser (forum) sources: operator credentials, recipe and session. */
  isBrowser?: boolean;
  hasCredentials?: boolean;
  credsEnvLocked?: boolean;
  hasRecipe?: boolean;
  hasSession?: boolean;
  /** Open sources with a non-secret settings object: the Reddit subreddit list. */
  subreddits?: string[];
  updatedAt: string | null;
  updatedBy: string | null;
  /** Present on the overview payload only. */
  findings?: number;
  lastObservedAt?: string | null;
}

export interface BreachScanState {
  running: boolean;
  jobId: string | null;
  startedAt: string | null;
  progress: unknown;
  lastRun: {
    jobId: string;
    startedAt: string | null;
    finishedAt: string | null;
    ok: boolean;
    error: string | null;
    output: unknown;
  } | null;
}

export interface BreachOverviewPayload {
  assets: { total: number; enabled: number };
  incidents: {
    total: number;
    byStatus: Record<string, number>;
    bySeverity: Record<string, number>;
  };
  recentIncidents: BreachIncident[];
  sources: BreachSource[];
  scan: BreachScanState;
}

export interface BreachImportResult {
  items: number;
  findings: BreachFinding[];
  incidents: BreachIncident[];
}

export type DarkwebEntryStatus = 'ONLINE' | 'OFFLINE' | 'UNKNOWN';

export interface DarkwebCatalogEntry {
  id: number;
  category: string;
  name: string;
  url: string;
  host: string | null;
  isOnion: boolean;
  status: DarkwebEntryStatus;
  rssUrl: string | null;
  extra: Record<string, string>;
  guardRejection: string | null;
  removed: boolean;
  firstSeen: string;
  lastSeen: string;
}

export interface DarkwebCatalogPayload {
  source: { url: string; license: string; note: string };
  categories: { category: string; use: string }[];
  entries: DarkwebCatalogEntry[];
}

export interface DarkwebCatalogState {
  category: string;
  state: 'ok' | 'EMPTY' | 'failed';
  etag: string | null;
  error: string | null;
  refreshedAt: string;
}

export type InvestigationStatus =
  | 'queued'
  | 'running'
  | 'ok'
  | 'no_results'
  | 'engines_unreachable'
  | 'nothing_relevant'
  | 'nothing_readable'
  | 'no_model'
  | 'failed';

export interface InvestigationPreset {
  id: string;
  label: string;
  description: string;
  sections: string[];
}

export interface InvestigationSummary {
  id: number;
  query: string;
  preset: string;
  status: InvestigationStatus;
  refined_query: string | null;
  model: string | null;
  created_by: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  result_count: number;
}

export interface InvestigationResult {
  url: string;
  title: string;
  /** The search engine's masked description; absent on investigations run before snippets were kept. */
  snippet?: string;
  engine: string;
  hostLabel: string | null;
}

export interface Investigation extends Omit<InvestigationSummary, 'result_count'> {
  custom_instructions: string | null;
  engine_stats: { engine: string; status: 'ok' | 'empty' | 'failed'; results: number; error: string }[];
  results: InvestigationResult[];
  selected: { url: string; title: string }[];
  report_md: string | null;
  pivots: string[];
  followups: { question: string; answer: string; askedAt: string }[];
}

/** GET /search/assets: the assets the top bar can scope the console to. */
export interface ScopeAsset {
  id: number;
  kind: string;
  value: string;
  label: string | null;
  ownership: string;
  enabled: boolean;
  reconEnabled: boolean;
}

export interface SearchIncidentHit {
  id: number;
  title: string;
  kind: string | null;
  severity: string;
  status: string;
  assetId: number | null;
  assetValue: string | null;
  evidenceHint: string | null;
  sourceName: string;
  lastSeenAt: string;
}

export interface SearchFindingHit {
  id: number;
  url: string;
  title: string | null;
  assetId: number;
  assetValue: string;
  category: string;
  severity: string;
  status: string;
  evidenceHint: string | null;
  observedAt: string;
}

export interface SearchInvestigationHit {
  id: number;
  query: string;
  preset: string | null;
  status: string;
  resultCount: number;
  createdAt: string;
}

/** GET /search?q=: one search across the monitors; `searched` names the sections looked at. */
export interface SearchResponse {
  query: string;
  assetId: number | null;
  searched: Array<'assets' | 'incidents' | 'reconFindings' | 'investigations'>;
  results: {
    assets?: Array<Omit<ScopeAsset, 'enabled' | 'reconEnabled'>>;
    incidents?: SearchIncidentHit[];
    reconFindings?: SearchFindingHit[];
    investigations?: SearchInvestigationHit[];
  };
}
