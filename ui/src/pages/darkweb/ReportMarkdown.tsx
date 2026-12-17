import type { ReactNode } from 'react';

/**
 * Renders the small Markdown subset an investigation report uses — headings,
 * `-` bullets, paragraphs, `**bold**` and `inline code` — as React elements.
 *
 * Deliberately not an HTML Markdown library: the report is model output built
 * from untrusted pages, so nothing in it ever becomes markup, and addresses
 * stay text rather than links an operator could click into an onion service.
 */
export function ReportMarkdown({ source }: { source: string }) {
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];
  let paragraph: string[] = [];

  const flush = () => {
    if (bullets.length) {
      blocks.push(
        <ul key={`ul-${blocks.length}`}>
          {bullets.map((item, i) => (
            <li key={i}>{inline(item)}</li>
          ))}
        </ul>
      );
      bullets = [];
    }
    if (paragraph.length) {
      blocks.push(<p key={`p-${blocks.length}`}>{inline(paragraph.join(' '))}</p>);
      paragraph = [];
    }
  };

  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    const bullet = /^\s*(?:[-*]|\d+[.)])\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const text = inline(heading[2]);
      blocks.push(
        heading[1].length <= 2 ? <h3 key={`h-${blocks.length}`}>{text}</h3> : <h4 key={`h-${blocks.length}`}>{text}</h4>
      );
    } else if (bullet) {
      if (paragraph.length) flush();
      bullets.push(bullet[1]);
    } else if (!line.trim()) {
      flush();
    } else {
      if (bullets.length) flush();
      paragraph.push(line.trim());
    }
  }
  flush();

  return <div className="report-markdown">{blocks}</div>;
}

/** `**bold**` and `code`; everything else, links included, stays text. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const token = match[0];
    out.push(
      token.startsWith('**') ? <strong key={at}>{token.slice(2, -2)}</strong> : <code key={at}>{token.slice(1, -1)}</code>
    );
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
