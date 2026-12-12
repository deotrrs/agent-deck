// Shared types used by both the API routes and the UI.

export type Scope = "project" | "user";

export interface AgentDef {
  name: string;
  description: string;
  model: string; // "inherit" when not set
  tools: string[]; // empty = all tools
  color?: string;
  prompt: string;
  scope: Scope;
  file: string; // path relative to the repo (project) or ~/.claude (user)
  git?: AgentGit; // project agents in a git repo only
}

/** tracked: in git. local: kept out via .git/info/exclude (this machine only). ignored: by .gitignore. new: untracked. */
export type AgentGit = "tracked" | "local" | "ignored" | "new";

export interface CommandDef {
  name: string;
  description: string;
  argumentHint?: string;
  body: string;
  scope: Scope;
}

export interface SkillDef {
  name: string;
  description: string;
  body: string;
  scope: Scope;
}

/** A slash command the reply box suggests after "/": a skill, a custom command, a plugin's skill or a built-in. */
export interface SlashCommand {
  name: string; // without the slash, e.g. "smart-commit" or "postman:api-testing"
  description: string;
  argumentHint?: string; // e.g. "[ticket ids]"
  builtin?: boolean;
}

export interface RepoInfo {
  id: string; // what the API takes: "cafe-ui" or "dev:my-app"
  name: string; // folder name
  root: string; // label of the projects folder it lives in
  isGit: boolean;
  hasClaude: boolean;
}

/** Repo id of "Just chat": general chats with no project, run in .data/chat. No real repo id starts with ":". */
export const CHAT_REPO = ":chat";

export interface RootInfo {
  label: string;
  path: string;
  exists: boolean;
}

export interface RepoSummary {
  id: string;
  name: string;
  root: string;
  path: string;
  branch: string | null;
  changedCount: number;
  agents: AgentDef[];
  commands: CommandDef[];
  skills: SkillDef[];
  hasClaudeMd: boolean;
  chat?: boolean; // "Just chat", not a project
}

export interface ChangedFile {
  path: string;
  status: string; // M, A, D, R, ?? ...
  added: number | null;
  removed: number | null;
}

/** "waiting": a live session between turns, so it's your turn. */
export type TaskStatus = "running" | "waiting" | "done" | "error" | "stopped" | "interrupted";
export type PermissionMode = "default" | "acceptEdits" | "plan" | "auto" | "bypassPermissions";

/**
 * Permission modes, in the order Claude Code's VS Code chat lists them. Chats use the same words as VS Code
 * (they can ask you with an approval card); one-off tasks can't ask, so what needs approval is refused.
 */
export const PERMISSION_MODES: { id: PermissionMode; label: string; hint: string; chatLabel: string; chatHint: string }[] = [
  {
    id: "default",
    label: "Ask (strict)",
    hint: "Headless runs can't ask, so anything needing approval is refused",
    chatLabel: "Ask before edits",
    chatHint: "Asks you before every edit and command",
  },
  {
    id: "acceptEdits",
    label: "Auto-accept edits",
    hint: "Edits files freely; commands outside the allowlist are refused",
    chatLabel: "Edit automatically",
    chatHint: "Edits files without asking; asks before commands outside the allowlist",
  },
  { id: "plan", label: "Plan only", hint: "Reads and plans, changes nothing", chatLabel: "Plan mode", chatHint: "Reads and plans, changes nothing until you approve the plan" },
  {
    id: "auto",
    label: "Auto mode",
    hint: "Claude checks each action, runs the lower-risk ones and blocks the rest. Not with Haiku",
    chatLabel: "Auto mode",
    chatHint: "Claude checks each action, runs the lower-risk ones without asking and blocks the rest",
  },
  {
    id: "bypassPermissions",
    label: "Bypass permissions",
    hint: "Runs everything without checks. Only for repos you trust",
    chatLabel: "Bypass permissions",
    chatHint: "Runs everything without asking. Only for repos you trust",
  },
];

/** Why a mode can't be used with a model, if it can't: Auto mode isn't available on every model (not Haiku). */
export const modeUnavailable = (mode: PermissionMode, model: ModelChoice | "" | undefined, models: ModelInfo[] = FALLBACK_MODELS) => {
  if (mode !== "auto" || !model) return undefined;
  const info = models.find((m) => m.value === model);
  return info && !info.autoMode ? `Auto mode isn't available with ${info.label}` : undefined;
};

/** A known permission mode, or undefined. */
export const asPermissionMode = (v: unknown) => PERMISSION_MODES.find((m) => m.id === v)?.id;

/**
 * A model you can pick, as the CLI lists it (the same list as Claude Code's model picker in VS Code).
 * `value` is what goes to `claude --model`: an alias like "opus" or an id like "claude-fable-5[1m]".
 */
export interface ModelInfo {
  value: string;
  label: string; // with the version, e.g. "Opus 5" or "Opus 5 with 1M context"
  detail?: string; // e.g. "Best for everyday, complex tasks · ~2× usage vs Sonnet"
  resolved?: string; // the model id it runs today, e.g. "claude-opus-5"
  efforts: Effort[]; // thinking effort levels it accepts; empty = none
  autoMode: boolean; // whether Auto mode works with it
}

/** A model value for `claude --model`. Any string the CLI listed; the format keeps it from reading as a flag. */
export type ModelChoice = string;
const MODEL_VALUE = /^[A-Za-z0-9][A-Za-z0-9._\-\[\]]{0,80}$/;

/** Thinking effort passed to `claude --effort`. */
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export const EFFORTS: { id: Effort; label: string; hint: string }[] = [
  { id: "low", label: "Low", hint: "Quick answers, fewest tokens" },
  { id: "medium", label: "Medium", hint: "Balanced" },
  { id: "high", label: "High", hint: "Thinks more on harder problems" },
  { id: "xhigh", label: "Extra high", hint: "Deep thinking for tough coding tasks" },
  { id: "max", label: "Max", hint: "Most thinking, most tokens" },
];

const ALL_EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

/** Used when the CLI can't be asked for its list. Versions are left out: they depend on the account and CLI. */
export const FALLBACK_MODELS: ModelInfo[] = [
  { value: "sonnet", label: "Sonnet", detail: "Fast and capable for everyday coding. Lighter on your limit", efforts: ALL_EFFORTS, autoMode: true },
  { value: "opus", label: "Opus", detail: "For complex coding and long tasks", efforts: ALL_EFFORTS, autoMode: true },
  { value: "fable", label: "Fable", detail: "Most capable, for the hardest work. Uses your limit fastest", efforts: ALL_EFFORTS, autoMode: true },
  { value: "haiku", label: "Haiku", detail: "Fastest and lightest, for quick questions", efforts: [], autoMode: false },
];

/** A well-formed model value, or undefined. Whether the CLI knows it is checked against its list (lib/models.ts). */
export const asModel = (v: unknown) => (typeof v === "string" && MODEL_VALUE.test(v) ? v : undefined);
/** A known effort level, or undefined for the default. */
export const asEffort = (v: unknown) => EFFORTS.find((e) => e.id === v)?.id;

export interface TaskEvent {
  t: number;
  kind: "text" | "tool" | "delegate" | "result" | "error" | "system" | "you";
  agent?: string;
  text: string;
  images?: string[]; // file names of images attached to a "you" event
  final?: boolean; // a subagent's report back to the session that gave it the task
}

/** One question from Claude's AskUserQuestion tool. */
export interface ApprovalQuestion {
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

/** Something a live session is waiting on you to approve or answer. */
export interface Approval {
  id: string; // the CLI's request_id
  agent?: string; // subagent asking, when it isn't the session itself
  tool: string;
  summary: string; // "Run pnpm lint-checktypes", "Edit src/table.tsx"
  detail?: string; // Claude's own description of the call
  questions?: ApprovalQuestion[]; // set for AskUserQuestion: answer instead of allow/deny
  rule?: string; // what "Always allow" adds for the rest of the session, e.g. "Bash(pnpm lint-checktypes)"
  t: number;
}

export type ApprovalDecision = "allow" | "always" | "deny" | "answer";

/** A message you sent while Claude was working. It waits for the turn to end. */
export interface QueuedMessage {
  id: string;
  text: string;
  images?: string[]; // file names in the task's uploads folder
  t: number;
}
export const MAX_QUEUED = 10;

/** A past Claude Code conversation in a repo, read from ~/.claude/projects (VS Code, terminal or SDK runs). */
export interface PastSession {
  id: string; // Claude Code's session id
  title: string; // your /rename title, else Claude's own title, else the first message
  agent: string | null; // the agent it ran as, if any
  source: string; // "VS Code", "Terminal", "Agent Deck", …
  branch?: string;
  startedAt: number;
  updatedAt: number;
  prompts: number; // messages you sent
}

/** An agent as the Tree page shows it. */
export type TreeAgent = Pick<AgentDef, "name" | "description" | "color">;

/** A project on the Tree page. Its sessions come from the task list and GET /api/history when it's expanded. */
export interface TreeProject {
  id: string; // repo id, or CHAT_REPO
  name: string;
  root: string; // label of its projects folder; "" for Just chat
  agents: TreeAgent[]; // the repo's own agents (.claude/agents); user-level ones show only where they have sessions
  hasHistory: boolean; // has Claude Code transcripts in ~/.claude/projects
}

/** Tokens a task or session used, summed over every request to Claude (subagents included). */
export interface TokenTotals {
  input: number; // new, uncached input
  cacheWrite: number; // input written to the prompt cache
  cacheRead: number; // input read back from the cache (the cheap part)
  output: number; // Claude's replies, thinking included
}

export interface TaskSummary {
  id: string;
  repo: string;
  agent: string | null; // null = let Claude choose
  direct?: boolean; // the agent ran as the session itself (claude --agent); older tasks delegated through a main session
  session?: boolean; // a live chat: one Claude Code process kept open between messages
  approvals?: Approval[]; // open requests in a live session, oldest first; it waits until you answer
  queued?: QueuedMessage[]; // sent while Claude was working; they go out together when the turn ends
  ranWith?: { model?: ModelChoice; effort?: Effort }; // picks the latest process started with (its prompt cache is for those)
  tokens?: TokenTotals;
  context?: number; // tokens in the conversation as of the latest request: how full the context window is
  contextWindow?: number; // the model's context window, when the CLI reports it
  importedFrom?: string; // the Claude Code session this chat continues; the first resume forks it, so the original stays as it was
  title: string;
  status: TaskStatus;
  permissionMode: PermissionMode;
  modelChoice?: ModelChoice; // what you picked; unset = the agent's or CLI default
  effort?: Effort; // unset = the CLI default
  startedAt: number;
  endedAt?: number;
  sessionId?: string;
  model?: string;
  costUsd?: number;
  durationMs?: number;
  turns?: number;
  activeAgents: string[];
  lastActivity: string;
  eventCount: number;
}

export interface TaskDetail extends TaskSummary {
  events: TaskEvent[];
}

/** Limits for images attached to a task or follow-up. */
export const IMAGE_LIMITS = { maxCount: 8, maxBytes: 5 * 1024 * 1024 };
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** One plan limit window, as Claude Code's /usage shows it. */
export interface UsageWindow {
  label: string; // "Session", "Week", "Opus week"…
  pct: number; // 0-100
  resetsAt?: string; // ISO time
}

/** Your claude.ai plan's limits (GET /api/usage). null when they don't apply (API key, Bedrock…) or the CLI can't say. */
export interface PlanUsage {
  plan: string | null; // "pro", "max"…
  windows: UsageWindow[];
  warning: number; // the % where Claude Code starts warning
  critical: number;
  at: number; // when it was read
}

/** Colour themes: each id is a `[data-theme]` block of variables in app/globals.css. The first is the default. */
export const THEMES = [
  { id: "violet", name: "Violet" },
  { id: "ocean", name: "Ocean" },
  { id: "teal", name: "Teal" },
  { id: "light", name: "Light" },
] as const;
export type ThemeId = (typeof THEMES)[number]["id"];
export const THEME_KEY = "agent-deck:theme";
