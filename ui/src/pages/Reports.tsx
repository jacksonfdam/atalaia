import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { useApi } from '../hooks/useApi';
import { Window, Body, Loading, Notice, Empty, SeverityBadge, StatusBadge, formatDate, TableScroll } from '../components/ui';
import { DependencyReportView } from '../components/DependencyReportView';
import { Disclosure, PageHead } from '../components/monitor';
import type {
  WeeklyReport,
  ReportSection,
  DependencyReport,
  DarkwebReportSection,
  DarkwebReportItem,
  ReportDelivery,
  MonitorReportSection,
  BreachReportItem,
  ReconReportItem,
} from '../types';

type Tab = 'digest' | 'dependencies';

const TABS: { id: Tab; label: string }[] = [
  { id: 'digest', label: 'Weekly digest' },
  { id: 'dependencies', label: 'Dependencies & technologies' },
];

/**
 * The reports, on screen.
 *
 * Two of them, and they ask opposite questions. The weekly digest is what was
 * *published* this week that reaches us — the same payload the email sends, so
 * what is here and what lands in an inbox cannot drift apart. The dependency
 * report is what *we* are made of and how far behind it is, which is a planning
 * question rather than an incident one.
 */
export function Reports({ onAuthLost }: { onAuthLost: () => void }) {
  const payload = useApi<{ report: WeeklyReport | null; reason?: string; delivery?: ReportDelivery }>(
    '/reports/weekly',
    onAuthLost
  );
  const [tab, setTab] = useState<Tab>('digest');
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function sendNow() {
    setSending(true);
    setMessage(null);

    try {
      const result = await api.post<{ ok: boolean; error?: string; recipients?: string[] }>(
        '/settings/email/test',
        { send: true }
      );

      setMessage(
        result.ok
          ? { kind: 'ok', text: `Sent to ${result.recipients?.join(', ') ?? 'the configured recipients'}` }
          : { kind: 'error', text: result.error ?? 'Could not send' }
      );
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setSending(false);
    }
  }

  const dependencies = useApi<{ report: DependencyReport }>('/reports/dependencies', onAuthLost);

  const report = payload.data?.report ?? null;

  return (
    <>
      <PageHead
        title="Reports"
        subtitle={`Weekly summary of what appeared in the last ${report?.windowDays ?? 7} days, and what the fleet is built with.`}
      />

      <div className="toolbar desk-toolbar" role="group" aria-label="Report">
        {TABS.map(entry => (
          <button
            key={entry.id}
            className={tab === entry.id ? 'primary' : ''}
            aria-pressed={tab === entry.id}
            onClick={() => setTab(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </div>

      {tab === 'dependencies' ? (
        <DependencyReportView
          report={dependencies.data?.report ?? null}
          loading={dependencies.loading}
          error={dependencies.error}
        />
      ) : null}

      {tab === 'digest' ? (
      <>
      <DeliveryCard delivery={payload.data?.delivery} />

      <Window
        title="REPORT.TXT"
        note={report ? `${report.windowDays} days` : undefined}
        accent="var(--violet)"
        actions={
          <button disabled={sending || !report} onClick={sendNow}>
            {sending ? 'Sending…' : 'Send now'}
          </button>
        }
      >
        <Body>
          {payload.loading && !payload.data ? <Loading what="the report" /> : null}
          {payload.error ? <Notice kind="error">{payload.error}</Notice> : null}
          {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}

          {payload.data && !report ? <Empty>{payload.data.reason}</Empty> : null}

          {report ? (
            <>
              <div className="row report-summary">
                <strong>
                  Week of {shortDate(report.since)} to {shortDate(report.generatedAt)}
                </strong>
                <span className="spacer" />
                <span>
                  Open now: <strong>{report.openTotal}</strong>
                </span>
                {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'].map(severity =>
                  report.openBySeverity[severity] ? (
                    <span key={severity} className="badge" data-severity={severity}>
                      {severity} {report.openBySeverity[severity]}
                    </span>
                  ) : null
                )}
              </div>
              <p className="muted" style={{ margin: '0.5rem 0 0', fontSize: '0.7rem' }}>
                As of {formatDate(report.generatedAt)}. The Vulnerabilities page counts{' '}
                <strong>{report.affecting.openCount + (report.infrastructure.openCount ?? 0)}</strong> as affecting this fleet — the
                same findings, with containers and CI folded in rather than split out.
              </p>
            </>
          ) : null}
        </Body>
      </Window>

      {report ? (
        <>
          <Window
            title="AFFECTS_OUR_CODE.LST"
            note={`${report.affecting.count}`}
            accent="var(--severity-critical)"
          >
            <Body>
              <Disclosure summary="Affects our code" count={report.affecting.count} open>
              {report.affecting.repositories.length === 0 ? (
                <Empty>Nothing new reached a tracked repository this period.</Empty>
              ) : (
                report.affecting.repositories.map(repo => (
                  <div key={repo.id} style={{ marginBottom: '1.1rem' }}>
                    <div className="row" style={{ marginBottom: '0.35rem' }}>
                      <strong style={{ fontSize: '0.82rem' }}>
                        <Link to={`/repositories/${repo.id}`}>{repo.name}</Link>
                      </strong>
                      {repo.worstSeverity ? <SeverityBadge severity={repo.worstSeverity} /> : null}
                      <span className="muted">
                        {repo.vulnerabilities.length}{' '}
                        {repo.vulnerabilities.length === 1 ? 'finding' : 'findings'}
                      </span>
                    </div>

                    {repo.vulnerabilities.map(vuln => (
                      <div
                        key={vuln.cveId}
                        style={{
                          padding: '0.45rem 0',
                          borderTop: '1px solid rgba(0,0,0,0.12)',
                        }}
                      >
                        <div className="row">
                          <Link to={`/vulnerabilities/${vuln.cveId}`} className="mono">
                            {vuln.cveId}
                          </Link>
                          <SeverityBadge severity={vuln.severity} />
                          {vuln.cvssScore != null ? (
                            <span className="muted mono">{vuln.cvssScore.toFixed(1)}</span>
                          ) : null}
                          {vuln.exploited ? <span title="Known exploited">🚨</span> : null}
                        </div>

                        {vuln.title ? <div style={{ fontSize: '0.76rem' }}>{vuln.title}</div> : null}

                        {vuln.explanation ? (
                          <p className="muted" style={{ marginTop: '0.2rem' }}>
                            {vuln.explanation}
                          </p>
                        ) : null}

                        <p className="muted" style={{ marginTop: '0.2rem' }}>
                          Arrives through{' '}
                          {vuln.via.map((v, i) => (
                            <span key={`${v.dependency}-${v.manifestFile}-${i}`}>
                              {i > 0 ? ', ' : ''}
                              <span className="mono">{v.dependency}</span>
                              {v.manifestFile ? (
                                <>
                                  {' in '}
                                  <span className="mono">{v.manifestFile}</span>
                                </>
                              ) : null}
                            </span>
                          ))}
                        </p>
                      </div>
                    ))}
                  </div>
                ))
              )}
              </Disclosure>
            </Body>
          </Window>

          <FlatSection
            title="CONTAINERS_AND_CI.LST"
            label="Containers and CI"
            note="These reach a container image or a CI action, not application code."
            section={report.infrastructure}
            accent="var(--orange)"
          />

          <FlatSection
            title="EVERYTHING_ELSE.LST"
            label="Everything else"
            note="Published somewhere, naming nothing this fleet ships."
            section={report.other}
            accent="var(--win-mid)"
          />

          {report.dependencies.count > 0 ? (
            <Window
              title="DEPS_BEHIND.LST"
              note={`${report.dependencies.count}`}
              accent="var(--lime)"
            >
              <Body>
                <Disclosure summary="Dependencies behind" count={report.dependencies.count}>
                <p className="muted" style={{ marginBottom: '0.5rem' }}>
                  The registry has a newer release than the manifest allows. Whether that upgrade is
                  safe is a question about your code.
                </p>

                {report.dependencies.repositories.map(repo => (
                  <div key={repo.id} style={{ marginBottom: '0.7rem' }}>
                    <strong style={{ fontSize: '0.78rem' }}>
                      <Link to={`/repositories/${repo.id}`}>{repo.name}</Link>
                    </strong>
                    <TableScroll label={`Outdated packages in ${repo.name}`}>
                      <table>
                        <tbody>
                          {repo.dependencies.slice(0, 10).map(dep => (
                            <tr key={`${dep.ecosystem}-${dep.name}`}>
                              <td className="tight mono">{dep.ecosystem}</td>
                              <td className="mono">{dep.name}</td>
                              <td className="tight mono">{dep.declared ?? '—'}</td>
                              <td className="tight mono">→ {dep.latest}</td>
                              <td className="tight muted">{dep.gap ?? ''}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </TableScroll>
                    {repo.dependencies.length > 10 ? (
                      <p className="muted">and {repo.dependencies.length - 10} more</p>
                    ) : null}
                  </div>
                ))}
                </Disclosure>
              </Body>
            </Window>
          ) : null}

          {report.darkweb ? <DarkwebSection section={report.darkweb} /> : null}

          {report.breach ? (
            <MonitorSection
              title="BREACH.LOG"
              label="Breach"
              accent="var(--orange)"
              section={report.breach}
              head={['Incident', 'Severity', 'Source', 'First seen', 'Status']}
              row={(item: BreachReportItem) => (
                <tr key={item.id}>
                  <td>
                    <Link to={`/breach/incidents/${item.id}`}>{item.title}</Link>
                    {item.assetValue ? <div className="muted mono">{item.assetValue}</div> : null}
                  </td>
                  <td className="tight">
                    <SeverityBadge severity={item.severity} />
                  </td>
                  <td className="tight mono">{item.source ?? '—'}</td>
                  <td className="tight">{formatDate(item.firstSeenAt)}</td>
                  <td className="tight">
                    <StatusBadge status={item.status} />
                  </td>
                </tr>
              )}
            />
          ) : null}

          {report.recon ? (
            <MonitorSection
              title="RECON.LOG"
              label="Recon"
              accent="var(--cyan)"
              section={report.recon}
              head={['Finding', 'Severity', 'Category', 'First seen', 'Status']}
              row={(item: ReconReportItem) => (
                <tr key={item.id}>
                  <td>
                    <Link className="mono" to="/recon">
                      {item.url}
                    </Link>
                    {item.assetValue ? <div className="muted mono">{item.assetValue}</div> : null}
                  </td>
                  <td className="tight">
                    <SeverityBadge severity={item.severity} />
                  </td>
                  <td className="tight">{item.category ?? '—'}</td>
                  <td className="tight">{formatDate(item.firstObservedAt)}</td>
                  <td className="tight">
                    <StatusBadge status={item.status} />
                  </td>
                </tr>
              )}
            />
          ) : null}
        </>
      ) : null}
      </>
      ) : null}
    </>
  );
}

/** A capped section: the count is the truth, the rows are a sample of it. */
function FlatSection({
  title,
  label,
  note,
  section,
  accent,
}: {
  title: string;
  label: string;
  note: string;
  section: ReportSection;
  accent: string;
}) {
  if (section.count === 0) return null;

  return (
    <Window title={title} note={`${section.count}`} accent={accent}>
      <Body>
        <Disclosure summary={label} count={section.count}>
        <p className="muted" style={{ marginBottom: '0.5rem' }}>
          {note}
        </p>

        <TableScroll label={title}>
          <table>
            <thead>
              <tr>
                <th>CVE</th>
                <th>Severity</th>
                <th>CVSS</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {section.vulnerabilities.map(vuln => (
                <tr key={vuln.cveId}>
                  <td className="mono">
                    <Link to={`/vulnerabilities/${vuln.cveId}`}>{vuln.cveId}</Link>
                  </td>
                  <td className="tight">
                    <SeverityBadge severity={vuln.severity} />
                  </td>
                  <td className="tight mono">{vuln.cvssScore?.toFixed(1) ?? '—'}</td>
                  <td className="tight">{vuln.source ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>

        {section.count > section.shown ? (
          <p className="muted" style={{ marginTop: '0.4rem' }}>
            Showing {section.shown} of {section.count}. The Vulnerabilities page lists them all.
          </p>
        ) : null}
        </Disclosure>
      </Body>
    </Window>
  );
}

/**
 * The digest's dark-web section: ransomware leak-site listings and dark-web
 * mentions first seen in the window, and the investigations run in it. Present
 * and saying so when the week was quiet. The counts are the whole; the rows a
 * sample of up to ten.
 */
function DarkwebSection({ section }: { section: DarkwebReportSection }) {
  const total = section.listings.count + section.mentions.count + section.investigations.count;
  return (
    <Window title="DARK_WEB.LST" note={`${total}`} accent="var(--pink)">
      <Body>
        <Disclosure summary="Dark web" count={total} open={!section.quiet}>
          <p className="muted" style={{ marginTop: 0 }}>
            {section.summary}.
          </p>
          <DarkwebItems label="Ransomware leak-site listings" list={section.listings} />
          <DarkwebItems label="Dark-web mentions" list={section.mentions} />
          {section.investigations.count > 0 ? (
            <>
              <p className="label-small" style={{ margin: '0.7rem 0 0.3rem' }}>
                Investigations ({section.investigations.count})
              </p>
              <TableScroll label="Investigations">
                <table>
                  <tbody>
                    {section.investigations.items.map(item => (
                      <tr key={item.id}>
                        <td className="mono">
                          <Link to={`/darkweb/investigations/${item.id}`}>{item.query}</Link>
                        </td>
                        <td className="tight">
                          <StatusBadge status={item.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
              <Shown count={section.investigations.count} shown={section.investigations.items.length} />
            </>
          ) : null}
        </Disclosure>
      </Body>
    </Window>
  );
}

function DarkwebItems({ label, list }: { label: string; list: { count: number; items: DarkwebReportItem[] } }) {
  if (list.count === 0) return null;
  return (
    <>
      <p className="label-small" style={{ margin: '0.7rem 0 0.3rem' }}>
        {label} ({list.count})
      </p>
      <TableScroll label={label}>
        <table>
          <tbody>
            {list.items.map(item => (
              <tr key={item.id}>
                <td>
                  <Link to={`/darkweb/alerts/${item.id}`}>{item.title}</Link>
                </td>
                <td className="tight">
                  <SeverityBadge severity={item.severity} />
                </td>
                <td className="tight mono">{item.source ?? '—'}</td>
                <td className="tight">{formatDate(item.firstSeenAt)}</td>
                <td className="tight">
                  <StatusBadge status={item.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <Shown count={list.count} shown={list.items.length} />
    </>
  );
}

function Shown({ count, shown }: { count: number; shown: number }) {
  return count > shown ? (
    <p className="muted" style={{ marginTop: '0.3rem' }}>
      Showing {shown} of {count}.
    </p>
  ) : null;
}

const DAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

/** "0 9 * * 1" reads "Mondays at 09:00"; anything less plain is shown as the expression it is. */
function describeCron(cron: string): string | null {
  const match = /^(\d{1,2}) (\d{1,2}) \* \* ([0-6])$/.exec(cron.trim());
  if (!match) return null;
  const [, minute, hour, day] = match;
  return `${DAYS[Number(day)]} at ${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
}

function shortDate(value: string): string {
  return formatDate(value).slice(0, 10);
}

/**
 * How the digest goes out: the schedule, and which channels are ready. Each
 * channel links to where it is set up; one that is not configured says so
 * rather than looking ready.
 */
function DeliveryCard({ delivery }: { delivery: ReportDelivery | undefined }) {
  const when = delivery ? describeCron(delivery.cron) : null;
  return (
    <Window title="AUTOMATIC_DELIVERY.CFG" accent="var(--cyan)">
      <Body>
        <div className="row" style={{ flexWrap: 'wrap', gap: '0.6rem' }}>
          <strong>Automatic delivery{delivery ? `: ${when ?? 'on a custom schedule'}` : ''}</strong>
          {delivery ? (
            <code className="cron-chip" title="WEEKLY_REPORT_CRON">
              {delivery.cron}
            </code>
          ) : null}
          <span className="spacer" />
          {delivery ? (
            <>
              <Link className="button" to="/settings/email" data-off={delivery.email ? undefined : 'true'}>
                Email{delivery.email ? '' : ' — not set up'}
              </Link>
              <Link className="button" to="/settings/telegram" data-off={delivery.telegram ? undefined : 'true'}>
                Telegram{delivery.telegram ? '' : ' — not set up'}
              </Link>
              <Link className="button" to="/repositories" data-off={delivery.subscribedRepositories ? undefined : 'true'}>
                Subscribers in {delivery.subscribedRepositories} repositor{delivery.subscribedRepositories === 1 ? 'y' : 'ies'}
              </Link>
            </>
          ) : null}
        </div>
        <p className="muted" style={{ margin: '0.4rem 0 0', fontSize: '0.7rem' }}>
          The same report appears here, by email and on Telegram. Each repository&apos;s subscribers get a copy scoped to their
          repositories. Set the schedule with <code>WEEKLY_REPORT_CRON</code> or under Settings → General.
        </p>
      </Body>
    </Window>
  );
}

/**
 * A monitor's section: present whenever the monitor is on, and saying so when
 * the week was quiet. The count is the whole; the rows the worst ten.
 */
function MonitorSection<T>({
  title,
  label,
  accent,
  section,
  head,
  row,
}: {
  title: string;
  label: string;
  accent: string;
  section: MonitorReportSection<T>;
  head: string[];
  row: (item: T) => ReactNode;
}) {
  return (
    <Window title={title} note={`${section.count}`} accent={accent}>
      <Body>
        <Disclosure summary={label} count={section.count} open={!section.quiet} note={section.quiet ? section.summary : undefined}>
          {section.quiet ? null : (
            <>
              <p className="muted" style={{ marginTop: 0 }}>
                {section.summary}.
              </p>
              <TableScroll label={label}>
                <table>
                  <thead>
                    <tr>
                      {head.map(column => (
                        <th key={column}>{column}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>{section.items.map(row)}</tbody>
                </table>
              </TableScroll>
              <Shown count={section.count} shown={section.items.length} />
            </>
          )}
        </Disclosure>
      </Body>
    </Window>
  );
}
