import { createClient } from '../lib/api.js';
import { safeTerminalText } from '../lib/terminalText.js';

/**
 * Dark-web investigations from the terminal.
 *
 *   atalaia investigate "<query>" [--preset threat_intel] [--wait]
 *   atalaia investigate show <id>
 *
 * The run happens in the worker; this queues it, and with --wait polls until
 * it finishes and prints the report.
 */

interface StartOpts {
  preset?: string;
  instructions?: string;
  wait?: boolean;
  json?: boolean;
  api?: string;
}

interface ShowOpts {
  json?: boolean;
  api?: string;
}

interface Investigation {
  id: number;
  query: string;
  preset: string;
  status: string;
  refined_query: string | null;
  error: string | null;
  report_md: string | null;
  pivots: string[];
  results: Array<{ url: string; title: string; engine: string; hostLabel: string | null }>;
  engine_stats: Array<{ engine: string; status: string; results: number; error: string }>;
}

const RUNNING = new Set(['queued', 'running']);
const POLL_MS = 5000;
const WAIT_LIMIT_MS = 35 * 60 * 1000;

const EXPLAIN: Record<string, string> = {
  no_results: 'The engines answered, with nothing for this query.',
  engines_unreachable: 'No search engine answered. Is Tor running (atalaia.sh doctor)?',
  nothing_relevant: 'The model judged none of the results relevant.',
  nothing_readable: 'None of the chosen pages could be read over Tor.',
  no_model: 'No model is configured: the result list is saved, but nothing was read or summarized.',
};

function fail(err: unknown): void {
  const status = (err as { status?: number }).status;
  if (status === 404) process.stderr.write('Not found — or dark-web investigations are off (DARKWEB_INVESTIGATIONS_ENABLED).\n');
  else process.stderr.write(`Error: ${(err as Error).message}\n`);
  process.exitCode = 1;
}

function render(row: Investigation): string {
  const lines = [
    `Investigation ${row.id}: ${row.query}`,
    `Preset:  ${row.preset}`,
    `Status:  ${row.status}${row.error ? ` — ${row.error}` : ''}`,
  ];
  if (row.refined_query && row.refined_query !== row.query) lines.push(`Searched: ${row.refined_query}`);
  if (EXPLAIN[row.status]) lines.push('', EXPLAIN[row.status]);
  if (row.engine_stats?.length) {
    const ok = row.engine_stats.filter(e => e.status === 'ok').length;
    lines.push(`Engines: ${ok} answered with results, ${row.engine_stats.length} asked`);
  }
  if (row.report_md) lines.push('', row.report_md);
  else if (row.results?.length) {
    lines.push('', '— Results —');
    for (const r of row.results.slice(0, 20)) lines.push(`  ${r.title}  ${r.url}${r.hostLabel ? `  [${r.hostLabel}]` : ''}`);
  }
  if (row.pivots?.length) lines.push('', `Pivots: ${row.pivots.map(p => `"${p}"`).join(', ')}`);
  // Titles, addresses and the report come from dark-web pages.
  return safeTerminalText(lines.join('\n')) + '\n';
}

export async function runInvestigate(query: string, opts: StartOpts): Promise<void> {
  try {
    const api = createClient({ baseUrl: opts.api });
    const started = await api.post<{ id: number; status: string }>('/darkweb/investigations', {
      query,
      preset: opts.preset ?? 'threat_intel',
      ...(opts.instructions ? { customInstructions: opts.instructions } : {}),
      changedBy: 'cli',
    });

    if (!opts.wait) {
      if (opts.json) process.stdout.write(JSON.stringify(started, null, 2) + '\n');
      else process.stdout.write(`Investigation ${started.id} queued. Read it with: atalaia investigate show ${started.id}\n`);
      return;
    }

    const deadline = Date.now() + WAIT_LIMIT_MS;
    let row: Investigation;
    do {
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
      row = (await api.get<{ investigation: Investigation }>(`/darkweb/investigations/${started.id}`)).investigation;
      if (!opts.json) process.stderr.write(`\r${row.status}…   `);
    } while (RUNNING.has(row.status) && Date.now() < deadline);
    if (!opts.json) process.stderr.write('\n');

    process.stdout.write(opts.json ? JSON.stringify(row, null, 2) + '\n' : render(row));
    if (RUNNING.has(row.status) || row.status === 'failed') process.exitCode = 1;
  } catch (err) {
    fail(err);
  }
}

export async function runInvestigateShow(id: string, opts: ShowOpts): Promise<void> {
  try {
    const api = createClient({ baseUrl: opts.api });
    const { investigation } = await api.get<{ investigation: Investigation }>(`/darkweb/investigations/${encodeURIComponent(id)}`);
    process.stdout.write(opts.json ? JSON.stringify(investigation, null, 2) + '\n' : render(investigation));
  } catch (err) {
    fail(err);
  }
}
