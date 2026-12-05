"use client";

import { Fragment, useMemo, useState, type ReactNode } from "react";

/*
 * A small Markdown renderer for chat messages: headings, bold, italic, strikethrough, inline code, code blocks,
 * lists (nested, numbered, task lists), quotes, tables, links and rules. It builds React elements, never HTML
 * strings, so message text can't inject markup. Unclosed marks (a reply still streaming) show as plain text.
 */

export function Markdown({ text, className }: { text: string; className?: string }) {
  const nodes = useMemo(() => blocks(text.replace(/\r\n?/g, "\n").split("\n"), "b"), [text]);
  return <div className={`md ${className ?? ""}`}>{nodes}</div>;
}

/* ---------- blocks ---------- */

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}> ?/;
const LIST = /^(\s*)([-*+]|\d{1,9}[.)])(?:\s+|$)/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const TASK = /^\[([ xX])\]\s+/;

const expandTabs = (l: string) => l.replace(/^\t+/, (t) => "    ".repeat(t.length));
const indentOf = (l: string) => expandTabs(l).length - expandTabs(l).trimStart().length;
const dedent = (l: string, n: number) => expandTabs(l).replace(new RegExp(`^ {0,${n}}`), "");
const isTableStart = (lines: string[], i: number) => lines[i].includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes("-");

function startsBlock(lines: string[], i: number) {
  const l = lines[i];
  return FENCE.test(l) || HEADING.test(l) || RULE.test(l) || QUOTE.test(l) || (LIST.test(l) && indentOf(l) < 4) || isTableStart(lines, i);
}

function blocks(lines: string[], key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const k = `${key}.${out.length}`;
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const [, indent, mark, lang] = fence;
      const close = new RegExp(`^\\s*${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`);
      const body: string[] = [];
      for (i++; i < lines.length && !close.test(lines[i]); i++) body.push(dedent(lines[i], indent.length));
      i++; // the closing fence, or past the end while a reply is still streaming
      out.push(<CodeBlock key={k} lang={lang} code={body.join("\n")} />);
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const H = `h${heading[1].length}` as "h1";
      out.push(<H key={k}>{inline(heading[2], k)}</H>);
      i++;
      continue;
    }

    if (RULE.test(line)) {
      out.push(<hr key={k} />);
      i++;
      continue;
    }

    if (isTableStart(lines, i)) {
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : undefined));
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) rows.push(cells(lines[i]));
      out.push(
        <div key={k} className="md-table">
          <table>
            <thead>
              <tr>
                {head.map((c, j) => (
                  <th key={j} style={{ textAlign: align[j] }}>
                    {inline(c, `${k}.h${j}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {head.map((_, j) => (
                    <td key={j} style={{ textAlign: align[j] }}>
                      {inline(r[j] ?? "", `${k}.${ri}.${j}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) body.push(lines[i].replace(QUOTE, ""));
      out.push(<blockquote key={k}>{blocks(body, k)}</blockquote>);
      continue;
    }

    const first = LIST.exec(line);
    if (first && indentOf(line) < 4) {
      const base = indentOf(line);
      const ordered = /\d/.test(first[2]);
      const items: string[][] = [];
      let inner = 0; // where the current item's text starts
      while (i < lines.length) {
        const l = lines[i];
        const m = LIST.exec(l);
        if (m && indentOf(l) < base + 2) {
          if (/\d/.test(m[2]) !== ordered) break;
          inner = expandTabs(m[0]).length;
          items.push([l.slice(m[0].length)]);
          i++;
        } else if (!l.trim()) {
          let j = i + 1;
          while (j < lines.length && !lines[j].trim()) j++;
          const next = j < lines.length ? LIST.exec(lines[j]) : null;
          const sibling = next && indentOf(lines[j]) < base + 2 && /\d/.test(next[2]) === ordered;
          if (j >= lines.length || !(indentOf(lines[j]) > base || sibling)) break;
          items[items.length - 1].push("");
          i++;
        } else if (indentOf(l) > base) {
          items[items.length - 1].push(dedent(l, inner));
          i++;
        } else if (!startsBlock(lines, i) && items[items.length - 1].at(-1)?.trim()) {
          items[items.length - 1].push(l.trim()); // a wrapped line that wasn't indented
          i++;
        } else break;
      }
      const lis = items.map((body, j) => {
        const task = TASK.exec(body[0]);
        if (task) body = [body[0].slice(task[0].length), ...body.slice(1)];
        return (
          <li key={j} className={task ? "md-task" : undefined}>
            {task && <span className={`md-check ${task[1] === " " ? "" : "on"}`}>{task[1] === " " ? "" : "✓"}</span>}
            {blocks(body, `${k}.${j}`)}
          </li>
        );
      });
      const start = ordered ? parseInt(first[2], 10) : 1;
      out.push(
        ordered ? (
          <ol key={k} start={start !== 1 ? start : undefined}>
            {lis}
          </ol>
        ) : (
          <ul key={k}>{lis}</ul>
        ),
      );
      continue;
    }

    const para: string[] = [line.trim()];
    for (i++; i < lines.length && lines[i].trim() && !startsBlock(lines, i); i++) para.push(lines[i].trim());
    out.push(<p key={k}>{inline(para.join("\n"), k)}</p>);
  }
  return out;
}

/** Table cells, split on pipes that aren't escaped. */
function cells(line: string) {
  const parts = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/);
  return parts.map((c) => c.trim().replace(/\\\|/g, "|"));
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  return (
    <div className="md-code">
      <div className="md-code-head">
        <span>{lang || "code"}</span>
        <button type="button" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

/* ---------- inline ---------- */

const ESCAPE = /\\([!-/:-@[-`{-~])/y;
const CODE = /(`+)(?!`)([\s\S]*?[^`])\1(?!`)/y;
const BOLD_ITALIC = /(\*\*\*|___)(?=\S)([\s\S]*?\S)\1/y;
const BOLD = /(\*\*|__)(?=\S)([\s\S]*?\S)\1/y;
const STRIKE = /~~(?=\S)([\s\S]*?\S)~~/y;
const ITALIC = /([*_])(?=[^\s*_])([\s\S]*?[^\s\\*_])\1(?![*_])/y;
const LINK = /\[((?:\\.|[^\]\\])+)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/y;
const URL_RE = /https?:\/\/[^\s<>()[\]]*[^\s<>()[\].,;:!?'"*_~]/y;
const WORD = /[\p{L}\p{N}]/u;

function at(re: RegExp, s: string, i: number) {
  re.lastIndex = i;
  return re.exec(s);
}

function inline(s: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let plain = "";
  const flush = () => {
    if (!plain) return;
    const parts = plain.split("\n");
    parts.forEach((p, j) => {
      if (j) out.push(<br key={`${key}.br${out.length}`} />);
      if (p) out.push(p);
    });
    plain = "";
  };
  const push = (node: ReactNode) => {
    flush();
    out.push(<Fragment key={`${key}.${out.length}`}>{node}</Fragment>);
  };

  let i = 0;
  while (i < s.length) {
    const c = s[i];
    const prev = i ? s[i - 1] : " ";
    let m: RegExpExecArray | null = null;

    if (c === "\\" && (m = at(ESCAPE, s, i))) {
      plain += m[1];
    } else if (c === "`" && (m = at(CODE, s, i))) {
      const body = m[2].replace(/\n/g, " ");
      push(<code>{/^ .* $/.test(body) ? body.slice(1, -1) : body}</code>);
    } else if ((c === "*" || c === "_") && !(c === "_" && WORD.test(prev)) && (m = at(BOLD_ITALIC, s, i))) {
      push(
        <strong>
          <em>{inline(m[2], `${key}.${i}`)}</em>
        </strong>,
      );
    } else if ((c === "*" || c === "_") && !(c === "_" && WORD.test(prev)) && (m = at(BOLD, s, i))) {
      push(<strong>{inline(m[2], `${key}.${i}`)}</strong>);
    } else if (c === "~" && (m = at(STRIKE, s, i))) {
      push(<del>{inline(m[1], `${key}.${i}`)}</del>);
    } else if ((c === "*" || c === "_") && !(c === "_" && WORD.test(prev)) && (m = at(ITALIC, s, i)) && !(c === "_" && WORD.test(s[i + m[0].length] ?? ""))) {
      push(<em>{inline(m[2], `${key}.${i}`)}</em>);
    } else if (c === "[" && (m = at(LINK, s, i))) {
      push(<Link href={m[2]}>{inline(m[1], `${key}.${i}`)}</Link>);
    } else if (c === "h" && !WORD.test(prev) && (m = at(URL_RE, s, i))) {
      push(<Link href={m[0]}>{m[0]}</Link>);
    } else {
      m = null;
    }

    if (m) i += m[0].length;
    else plain += s[i++];
  }
  flush();
  return out;
}

/** Web and mail links open in a new tab; anything else (file paths in the repo) shows as plain text. */
function Link({ href, children }: { href: string; children: ReactNode }) {
  if (/^(https?:|mailto:)/i.test(href))
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  return (
    <span className="md-path" title={href}>
      {children}
    </span>
  );
}
