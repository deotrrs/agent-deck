"use client";

/*
 * Suggestions for slash commands while typing, like Claude Code's prompt: a message that starts with "/" lists the
 * repo's skills and commands (plugins' skills and the built-ins that work headless too), filtered by what follows.
 * ↑/↓ move, Enter or Tab picks, Esc closes. Only the start of a message counts: that is where Claude Code runs one.
 * In the New task box that can come after an "@agent " mention, which is stripped before the message is sent.
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type SyntheticEvent } from "react";
import { api, q } from "./api";
import { replace } from "./listKeys";
import type { SlashCommand } from "@/lib/types";

// The CLI's command list for a repo, fetched once per page load (the server caches it too).
const loaded = new Map<string, SlashCommand[]>();
const loading = new Map<string, Promise<SlashCommand[]>>();

function useCommands(repo: string, wanted: boolean): SlashCommand[] {
  const [commands, setCommands] = useState<SlashCommand[]>(() => loaded.get(repo) ?? []);
  useEffect(() => {
    // Asked for the first time a "/" is typed, so a chat that never uses one costs nothing.
    if (!wanted) return;
    const hit = loaded.get(repo);
    if (hit) return setCommands(hit);
    let alive = true;
    let p = loading.get(repo);
    if (!p) {
      p = api<{ commands: SlashCommand[] }>(`/api/commands?${q(repo)}`)
        .then((d) => d.commands)
        .catch(() => []);
      loading.set(repo, p);
    }
    p.then((c) => {
      loaded.set(repo, c);
      loading.delete(repo);
      if (alive) setCommands(c);
    });
    return () => {
      alive = false;
    };
  }, [repo, wanted]);
  return commands;
}

const MAX_SHOWN = 60;

/** Name starts with the query, then a part after ":" or "-" does, then it's anywhere in the name, then in the description. */
function rank(c: SlashCommand, query: string) {
  const name = c.name.toLowerCase();
  if (!query) return c.builtin ? 1 : 0;
  if (name.startsWith(query)) return 0;
  if (name.split(/[:\-_]/).some((part) => part.startsWith(query))) return 1;
  if (name.includes(query)) return 2;
  if (c.description.toLowerCase().includes(query)) return 3;
  return -1;
}

/**
 * Wires the menu to a textarea: spread `inputProps` on it, call `onKeyDown` first in its key handler (true means the
 * menu used the key), and render `menu` inside a positioned parent above or below it.
 */
export function useSlashMenu(
  repo: string,
  value: string,
  box: React.RefObject<HTMLTextAreaElement | null>,
  opts: {
    down?: boolean; // open below the box
    afterMention?: boolean; // also after a leading "@agent "
    enterSends?: boolean; // Enter sends in this box, so Enter on a name typed in full sends it
  } = {},
) {
  const { down = false, afterMention = false, enterSends = true } = opts;
  const [caret, setCaret] = useState(0);
  const [sel, setSel] = useState(0);
  const [closedFor, setClosedFor] = useState<string | null>(null); // the text Esc was pressed on
  const list = useRef<HTMLDivElement>(null);

  // The command being typed: "/" at the very start (or after the mention), then no space up to the caret.
  const typed = useMemo(() => {
    const m = (afterMention ? /^(@[\w-]+\s+)?\/([^\s/]*)$/ : /^()\/([^\s/]*)$/).exec(value.slice(0, caret));
    return m ? { start: (m[1] ?? "").length, query: m[2].toLowerCase() } : null;
  }, [value, caret, afterMention]);
  const query = typed?.query ?? null;
  const commands = useCommands(repo, query !== null);

  const matches = useMemo(() => {
    if (query === null) return [];
    return commands
      .map((c) => ({ c, r: rank(c, query) }))
      .filter((x) => x.r >= 0)
      .sort((a, b) => a.r - b.r || a.c.name.localeCompare(b.c.name))
      .slice(0, MAX_SHOWN)
      .map((x) => x.c);
  }, [commands, query]);
  const open = query !== null && matches.length > 0 && closedFor !== value;

  useEffect(() => setSel(0), [query]);
  useEffect(() => {
    list.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel, open]);

  const pick = (c: SlashCommand) => {
    const el = box.current;
    if (!el || !typed) return;
    // Replace the typed "/que" (and the rest of the word after the caret) with the full name and a space.
    const end = caret + (/^\S*/.exec(value.slice(caret))?.[0].length ?? 0);
    const text = `/${c.name}${value[end] === " " ? "" : " "}`;
    replace(el, typed.start, end, text);
    const at = typed.start + text.length + (value[end] === " " ? 1 : 0);
    el.setSelectionRange(at, at);
    setCaret(at);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open || e.nativeEvent.isComposing) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowDown" ? 1 : -1;
      setSel((i) => (i + step + matches.length) % matches.length);
    } else if ((e.key === "Enter" && !e.shiftKey) || (e.key === "Tab" && !e.shiftKey)) {
      const c = matches[Math.min(sel, matches.length - 1)];
      // Enter on a name typed in full sends it, like Claude Code; Tab still adds the space.
      if (e.key === "Enter" && enterSends && c.name.toLowerCase() === query) return false;
      pick(c);
    } else if (e.key === "Escape") {
      e.stopPropagation(); // close the menu, not the chat window
      setClosedFor(value);
    } else return false;
    e.preventDefault();
    return true;
  };

  const track = (e: SyntheticEvent<HTMLTextAreaElement>) => setCaret(e.currentTarget.selectionStart);
  const optionId = (i: number) => `slash-${repo}-${i}`.replace(/[^\w-]/g, "_");

  const menu = open ? (
    <div ref={list} className={`picker-menu slash-menu ${down ? "down" : ""}`} role="listbox" aria-label="Commands and skills" id={`slash-${repo}`.replace(/[^\w-]/g, "_")}>
      {matches.map((c, i) => (
        <button
          key={c.name}
          id={optionId(i)}
          data-i={i}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={i === sel}
          className={`picker-opt slash-opt ${i === sel ? "on" : ""}`}
          onMouseDown={(e) => e.preventDefault()} // keep the caret in the box
          onMouseEnter={() => setSel(i)}
          onClick={() => pick(c)}
        >
          <span className="picker-text">
            <b>
              /{c.name}
              {c.argumentHint && <span className="slash-arg"> {c.argumentHint}</span>}
            </b>
            {c.description && <small>{c.description}</small>}
          </span>
        </button>
      ))}
    </div>
  ) : null;

  return {
    menu,
    onKeyDown,
    inputProps: {
      onSelect: track,
      onInput: track,
      onBlur: () => setClosedFor(value),
      onFocus: () => setClosedFor(null),
      "aria-autocomplete": "list" as const,
      "aria-controls": open ? `slash-${repo}`.replace(/[^\w-]/g, "_") : undefined,
      "aria-activedescendant": open ? optionId(sel) : undefined,
    },
  };
}
