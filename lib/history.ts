import fs from "node:fs";
import path from "node:path";
import { USER_CLAUDE_DIR } from "./config";
import { describeTool, short } from "./describe";
import type { PastSession, TaskEvent } from "./types";

// Past Claude Code conversations for a repo, read from Claude Code's own transcripts in ~/.claude/projects/<repo>.
// Those files can be large (tens of MB, mostly request logs), so each one is read once and its summary cached until
// the file changes, and only the lines that matter are parsed.

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_EVENTS = 300;

const SOURCES: Record<string, string> = {
  "claude-vscode": "VS Code",
  cli: "Terminal",
  "sdk-cli": "Agent Deck",
  "sdk-ts": "Agent SDK",
  "sdk-py": "Agent SDK",
};

/** Claude Code keeps a repo's transcripts in a folder named after its path, with every other character a dash. */
export function projectDir(repoPath: string) {
  return path.join(USER_CLAUDE_DIR, "projects", repoPath.replace(/[^a-zA-Z0-9]/g, "-"));
}

/** A transcript file for a session id in this repo, or null. The id format keeps it inside the folder. */
export function transcriptFile(repoPath: string, sessionId: string) {
  if (!SESSION_ID.test(sessionId)) return null;
  const file = path.join(projectDir(repoPath), `${sessionId}.jsonl`);
  return fs.existsSync(file) ? file : null;
}

interface Line {
  type?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  isCompactSummary?: boolean;
  timestamp?: string;
  entrypoint?: string;
  gitBranch?: string;
  customTitle?: string;
  aiTitle?: string;
  agentSetting?: string;
  message?: { content?: unknown };
}

interface Block {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
}

/** What you typed, or null for lines that aren't a prompt (tool results, reminders, local command output). */
function promptText(content: unknown): string | null {
  const parts =
    typeof content === "string"
      ? [content]
      : Array.isArray(content)
        ? (content as Block[]).filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text!)
        : [];
  const kept: string[] = [];
  for (const part of parts) {
    const t = part.trim();
    if (!t) continue;
    // A slash command: <command-name>/review</command-name> … <command-args>x</command-args>
    const cmd = /<command-name>([^<]+)<\/command-name>/.exec(t);
    if (cmd) {
      const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(t)?.[1]?.trim();
      return `${cmd[1].startsWith("/") ? cmd[1] : "/" + cmd[1]}${args ? " " + args : ""}`;
    }
    // Tagged blocks are context Claude Code adds next to your words (the file open in VS Code, reminders,
    // command output); skip those and keep what you typed.
    if (t.startsWith("<")) continue;
    kept.push(t);
  }
  return kept.length ? kept.join("\n") : null;
}

/**
 * Lines worth parsing: messages and the title/agent records. The big request logs are skipped unparsed.
 * Records start with their type. In a message line the top-level type can come after the whole message, but the
 * message's role is always near the start, so either marks a line to parse.
 */
const WANTED = /"type":"(user|assistant|custom-title|ai-title|agent-setting|system)"|"role":"(user|assistant)"/;

function* lines(file: string): Generator<Line> {
  const text = fs.readFileSync(file, "utf8");
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    // Records (titles, request logs) start with their type; messages have it within the first ~150 characters.
    // Checking only the start skips the huge request logs without reading them.
    const head = text.slice(start, Math.min(end, start + 600));
    const line = WANTED.test(head) ? text.slice(start, end) : "";
    start = end + 1;
    if (!line) continue;
    try {
      yield JSON.parse(line) as Line;
    } catch {
      /* a partly written last line */
    }
  }
}

function summarize(file: string, id: string, mtime: number): PastSession | null {
  let custom: string | undefined;
  let ai: string | undefined;
  let agent: string | null = null;
  let first: string | undefined;
  let source: string | undefined;
  let branch: string | undefined;
  let started: number | undefined;
  let prompts = 0;
  for (const m of lines(file)) {
    if (m.type === "custom-title" && m.customTitle) custom = m.customTitle;
    else if (m.type === "ai-title" && m.aiTitle) ai = m.aiTitle;
    else if (m.type === "agent-setting") agent = m.agentSetting || null;
    else if (m.type === "user" && !m.isMeta && !m.isSidechain && !m.isCompactSummary) {
      const text = promptText(m.message?.content);
      if (!text) continue;
      prompts++;
      first ??= text;
      started ??= m.timestamp ? Date.parse(m.timestamp) : undefined;
      source ??= m.entrypoint;
      branch ??= m.gitBranch;
    }
  }
  if (!prompts) return null;
  return {
    id,
    title: (custom || ai || first || "Untitled").split("\n")[0].slice(0, 120),
    agent,
    source: (source && SOURCES[source]) || source || "Claude Code",
    branch,
    startedAt: started ?? mtime,
    updatedAt: mtime,
    prompts,
  };
}

// Summaries by file, kept while the file's size and time stay the same. Survives dev hot reloads.
const g = globalThis as unknown as { __agentDeckHistory?: Map<string, { key: string; session: PastSession | null }> };
const cache = (g.__agentDeckHistory ??= new Map());

/** Whether the repo has any Claude Code transcripts. Only lists the folder, so it's cheap enough for every repo. */
export function hasPastSessions(repoPath: string) {
  try {
    return fs.readdirSync(projectDir(repoPath)).some((n) => n.endsWith(".jsonl") && SESSION_ID.test(n.slice(0, -6)));
  } catch {
    return false;
  }
}

/** The repo's past Claude Code conversations, newest first. */
export function listPastSessions(repoPath: string): PastSession[] {
  const dir = projectDir(repoPath);
  if (!fs.existsSync(dir)) return [];
  const out: PastSession[] = [];
  for (const name of fs.readdirSync(dir)) {
    const id = name.replace(/\.jsonl$/, "");
    if (!name.endsWith(".jsonl") || !SESSION_ID.test(id)) continue;
    const file = path.join(dir, name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    const key = `${stat.size}:${stat.mtimeMs}`;
    let hit = cache.get(file);
    if (!hit || hit.key !== key) {
      let session: PastSession | null = null;
      try {
        session = summarize(file, id, stat.mtimeMs);
      } catch (err) {
        console.error("[agent-deck] could not read", file, err);
      }
      hit = { key, session };
      cache.set(file, hit);
    }
    if (hit.session) out.push(hit.session);
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * A past conversation as Agent Deck events, so the chat window can show it: your messages, Claude's replies,
 * the tools it used, and the agents it handed work to (with their reports). The last MAX_EVENTS are kept.
 */
export function readPastEvents(repoPath: string, sessionId: string): TaskEvent[] | null {
  const file = transcriptFile(repoPath, sessionId);
  if (!file) return null;
  const events: TaskEvent[] = [];
  const subagents = new Map<string, string>(); // Agent tool_use id -> agent name
  const add = (ev: TaskEvent) => {
    events.push(ev);
    if (events.length > MAX_EVENTS * 2) events.splice(0, events.length - MAX_EVENTS);
  };
  for (const m of lines(file)) {
    if (m.isSidechain) continue; // older transcripts kept subagent turns inline
    const t = m.timestamp ? Date.parse(m.timestamp) : 0;
    if (m.type === "system" && m.isCompactSummary) continue;
    if (m.type === "user") {
      if (m.isCompactSummary) {
        add({ t, kind: "system", text: "Earlier messages were summarized to save space" });
        continue;
      }
      if (m.isMeta) continue;
      const text = promptText(m.message?.content);
      if (text) add({ t, kind: "you", text });
      // A subagent's report comes back as the tool result of its Agent call.
      if (Array.isArray(m.message?.content)) {
        for (const b of m.message.content as Block[]) {
          const sub = b.type === "tool_result" && b.tool_use_id ? subagents.get(b.tool_use_id) : undefined;
          if (!sub) continue;
          const report =
            typeof b.content === "string"
              ? b.content
              : Array.isArray(b.content)
                ? (b.content as Block[]).map((c) => c.text ?? "").join("\n")
                : "";
          const clean = report.replace(/<usage>[\s\S]*?<\/usage>/g, "").split(/\n\s*agentId:/)[0].trim();
          if (clean) add({ t, kind: "text", agent: sub, text: clean, final: true });
          add({ t, kind: "system", agent: sub, text: `@${sub} finished` });
        }
      }
    } else if (m.type === "assistant" && Array.isArray(m.message?.content)) {
      for (const b of m.message.content as Block[]) {
        if (b.type === "text" && b.text?.trim()) add({ t, kind: "text", text: b.text.trim() });
        else if (b.type === "tool_use" && b.name) {
          const input = b.input ?? {};
          const sub = typeof input.subagent_type === "string" ? input.subagent_type : undefined;
          if ((b.name === "Agent" || b.name === "Task") && sub) {
            if (b.id) subagents.set(b.id, sub);
            add({ t, kind: "delegate", text: `Handing to @${sub}: ${short(input.description || input.prompt, 160)}` });
          } else {
            add({ t, kind: "tool", text: describeTool(b.name, input) });
          }
        }
      }
    }
  }
  return events.slice(-MAX_EVENTS);
}
