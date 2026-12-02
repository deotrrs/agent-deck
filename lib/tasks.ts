import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CHAT_DIR, CLAUDE_BIN, DATA_DIR } from "./config";
import { describeTool, short } from "./describe";
import { cachedModels } from "./models";
import { removeImages, saveImages, taskUploadDir, type ImageUpload } from "./uploads";
import {
  MAX_QUEUED,
  PERMISSION_MODES,
  asPermissionMode,
  modeUnavailable,
  type Approval,
  type ApprovalDecision,
  type ApprovalQuestion,
  type Effort,
  type ModelChoice,
  type PastSession,
  type PermissionMode,
  type QueuedMessage,
  type TaskDetail,
  type TaskEvent,
  type TaskSummary,
  type TokenTotals,
} from "./types";

/** How a permission mode reads: sessions can ask you ("Ask first"), one-off tasks can't ("Ask (strict)"). */
const modeLabel = (mode: PermissionMode, session?: boolean) => {
  const m = PERMISSION_MODES.find((x) => x.id === mode);
  return (session ? m?.chatLabel : m?.label) ?? mode;
};

const MAX_EVENTS = 600;
const HISTORY_EVENTS = 200;
const HISTORY_FILE = path.join(DATA_DIR, "history.json");
const MAX_LIVE = 6; // live session processes kept open at once
// Close a live session after this long without a message. AGENT_DECK_IDLE_MS shortens it for testing.
const IDLE_MS = Number(process.env.AGENT_DECK_IDLE_MS) || 30 * 60_000;
// Deny an approval nobody answers, so a forgotten session doesn't wait forever.
const APPROVAL_MS = 10 * 60_000;

/** An open can_use_tool request from the CLI, with what we need to answer it. */
interface Pending {
  approval: Approval;
  input: Record<string, unknown>;
  rules: unknown[]; // the CLI's addRules suggestions, sent back scoped to the session for "Always allow"
  timer: NodeJS.Timeout;
}

/** The result line's per-model totals for the process. */
interface ModelUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  contextWindow?: number;
}

interface Usage {
  input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  output_tokens?: number;
}

interface Task extends TaskDetail {
  repoPath: string;
  proc?: ChildProcess;
  toolAgents: Map<string, string>; // Task tool_use id -> subagent name
  background: Map<string, string>; // tool_use id of a background subagent -> its task id ("" until launched)
  failed?: boolean;
  live?: boolean; // proc reads messages from stdin and stays open between turns
  announced?: boolean; // "Session started" already shown for the current process
  costBase?: number; // cost of earlier processes: total_cost_usd only counts the current one
  tokensBase?: TokenTotals; // tokens of earlier processes: modelUsage only counts the current one
  ending?: "you" | "idle" | "limit"; // why we closed a live session's stdin
  idleTimer?: NodeJS.Timeout;
  pending?: Map<string, Pending>; // open approval requests by request_id
  interrupting?: boolean; // we asked the CLI to stop the current turn
  usageById?: Map<string, Usage>; // per API request (message id): a reply can arrive in several parts
  queue?: QueuedMessage[]; // messages sent while it was working
  procMode?: PermissionMode; // the mode the live process is in now (t.permissionMode can be ahead of it)
}

interface Store {
  tasks: Map<string, Task>;
  bus: EventEmitter;
  loaded: boolean;
}

// Keep one store across hot reloads in dev.
const g = globalThis as unknown as { __agentDeck?: Store };
const store: Store = (g.__agentDeck ??= { tasks: new Map(), bus: new EventEmitter(), loaded: false });
store.bus.setMaxListeners(200);

function load() {
  if (store.loaded) return;
  store.loaded = true;
  try {
    const raw = JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8")) as TaskDetail[];
    for (const t of raw) {
      if (store.tasks.has(t.id)) continue;
      store.tasks.set(t.id, {
        ...t,
        status: t.status === "running" || t.status === "waiting" ? "interrupted" : t.status,
        approvals: undefined, // requests died with their process
        queued: undefined, // nothing is left running to send them after
        ranWith: t.ranWith ?? { model: t.modelChoice, effort: t.effort },
        activeAgents: [],
        repoPath: "",
        toolAgents: new Map(),
        background: new Map(),
      });
    }
  } catch {
    /* no history yet */
  }
}

let saveTimer: NodeJS.Timeout | null = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const all = [...store.tasks.values()]
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, 300)
        .map((t) => ({ ...detail(t), events: t.events.slice(-HISTORY_EVENTS) }));
      fs.writeFileSync(HISTORY_FILE, JSON.stringify(all), "utf8");
    } catch (err) {
      console.error("[agent-deck] could not save history", err);
    }
  }, 500);
}

export function summary(t: Task): TaskSummary {
  return {
    id: t.id,
    repo: t.repo,
    agent: t.agent,
    direct: t.direct,
    session: t.session,
    importedFrom: t.importedFrom,
    title: t.title,
    status: t.status,
    permissionMode: t.permissionMode,
    modelChoice: t.modelChoice,
    effort: t.effort,
    startedAt: t.startedAt,
    endedAt: t.endedAt,
    sessionId: t.sessionId,
    model: t.model,
    costUsd: t.costUsd,
    durationMs: t.durationMs,
    turns: t.turns,
    activeAgents: t.activeAgents,
    approvals: t.pending?.size ? [...t.pending.values()].map((p) => p.approval) : undefined,
    queued: t.queue?.length ? t.queue : undefined,
    ranWith: t.ranWith,
    tokens: t.tokens,
    context: t.context,
    contextWindow: t.contextWindow,
    lastActivity: t.lastActivity,
    eventCount: t.eventCount,
  };
}

function detail(t: Task): TaskDetail {
  return { ...summary(t), events: t.events };
}

function push(t: Task, ev: Omit<TaskEvent, "t">) {
  const full: TaskEvent = { t: Date.now(), ...ev };
  t.events.push(full);
  if (t.events.length > MAX_EVENTS) t.events.splice(0, t.events.length - MAX_EVENTS);
  t.eventCount++;
  if (ev.kind !== "you") t.lastActivity = ev.text.split("\n")[0].slice(0, 200);
  store.bus.emit(`event:${t.id}`, full);
  changed(t);
}

function changed(t: Task) {
  store.bus.emit(`update:${t.id}`, summary(t));
  store.bus.emit("tasks", summary(t));
  save();
}

/* ---------- stream-json parsing ---------- */

interface ContentBlock {
  type: string;
  text?: string;
  name?: string;
  id?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

/** The task id in a background agent's launch receipt ("agentId: a92b…"), used to match its task_notification. */
function launchedTaskId(content: unknown): string {
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((c) => (c as ContentBlock).text ?? "").join("\n")
        : "";
  return /agentId:\s*([\w-]+)/.exec(text)?.[1] ?? "";
}

/** Text of a tool result, without the agentId/usage lines the CLI appends for the parent session. */
function resultText(content: unknown): string {
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((c) => (c as ContentBlock).text ?? "").join("\n")
        : "";
  return text
    .replace(/<usage>[\s\S]*?<\/usage>/g, "")
    .split(/\n\s*agentId:/)[0]
    .trim();
}

/** Mark a subagent as done. A missing status means it returned normally. */
function subagentDone(t: Task, toolId: string, status?: string) {
  t.background.delete(toolId);
  const sub = t.toolAgents.get(toolId);
  if (!sub) return;
  t.activeAgents = t.activeAgents.filter((a) => a !== sub);
  const text =
    !status || status === "completed"
      ? `@${sub} finished`
      : status === "failed"
        ? `@${sub} failed`
        : `@${sub} stopped before finishing`;
  push(t, { kind: "system", agent: sub, text });
}

function handleLine(t: Task, line: string) {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(line);
  } catch {
    if (line.trim()) push(t, { kind: "system", text: line.trim() });
    return;
  }
  const type = msg.type as string;
  const parent = (msg.parent_tool_use_id as string | null) || null;
  const agent = parent ? t.toolAgents.get(parent) : undefined;

  // The approval channel of a live session (--permission-prompt-tool stdio).
  if (type === "control_request") {
    onControlRequest(t, msg);
    return;
  }
  if (type === "control_cancel_request") {
    dropApproval(t, msg.request_id as string, "Request withdrawn");
    return;
  }
  if (type === "control_response") {
    // The CLI answering our interrupt or mode switch; only a refusal is worth showing.
    const res = msg.response as { subtype?: string; error?: string } | undefined;
    if (res?.subtype === "error") push(t, { kind: "error", text: `Claude Code refused: ${res.error ?? "unknown error"}` });
    return;
  }

  // The CLI reports mode changes, including ones it makes itself (leaving plan mode once you approve a plan).
  if (type === "system" && msg.subtype === "status" && typeof msg.permissionMode === "string") {
    const mode = asPermissionMode(msg.permissionMode);
    if (mode) t.procMode = mode;
    if (mode && mode !== t.permissionMode) {
      t.permissionMode = mode;
      changed(t);
    }
    return;
  }

  if (type === "system" && msg.subtype === "init") {
    t.sessionId = (msg.session_id as string) || t.sessionId;
    t.model = (msg.model as string) || t.model;
    if (!t.contextWindow && t.model?.includes("[1m]")) t.contextWindow = 1_000_000;
    // A live session sends init again on every turn; say it once per process.
    if (t.announced) return;
    t.announced = true;
    const as = t.direct && t.agent ? ` as @${t.agent}` : "";
    push(t, { kind: "system", text: `Session started${as}${t.model ? ` · ${t.model}` : ""}` });
    return;
  }

  // A background subagent ended. Match it by tool_use id, or by the task id from its launch receipt.
  if (type === "system" && msg.subtype === "task_notification") {
    const taskId = msg.task_id as string | undefined;
    const toolId =
      (msg.tool_use_id as string | undefined) || [...t.background].find(([, id]) => id && id === taskId)?.[0];
    if (toolId && t.background.has(toolId)) subagentDone(t, toolId, msg.status as string | undefined);
    return;
  }

  if (type === "assistant") {
    countUsage(t, msg.message as { id?: string; usage?: Usage } | undefined, !parent);
    const content = ((msg.message as { content?: ContentBlock[] })?.content || []) as ContentBlock[];
    for (const block of content) {
      if (block.type === "text" && block.text?.trim()) {
        push(t, { kind: "text", agent, text: block.text.trim() });
      } else if (block.type === "tool_use" && block.name) {
        const input = block.input || {};
        const sub = (input.subagent_type as string) || undefined;
        if ((block.name === "Task" || block.name === "Agent") && sub) {
          const bg = input.run_in_background === true;
          if (block.id) {
            t.toolAgents.set(block.id, sub);
            if (bg) t.background.set(block.id, "");
          }
          if (!t.activeAgents.includes(sub)) t.activeAgents = [...t.activeAgents, sub];
          const how = bg ? " in the background" : "";
          push(t, { kind: "delegate", agent, text: `Handing to @${sub}${how}: ${short(input.description || input.prompt, 160)}` });
        } else {
          push(t, { kind: "tool", agent, text: describeTool(block.name, input) });
        }
      }
    }
    return;
  }

  if (type === "user") {
    const content = ((msg.message as { content?: ContentBlock[] | string })?.content || []) as ContentBlock[] | string;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block.type === "tool_result" && block.tool_use_id && t.toolAgents.has(block.tool_use_id)) {
          const id = block.tool_use_id;
          if (t.background.has(id) && !block.is_error) {
            // Only the launch receipt: the agent keeps working until its task_notification.
            t.background.set(id, launchedTaskId(block.content));
            const sub = t.toolAgents.get(id)!;
            push(t, { kind: "system", agent: sub, text: `@${sub} is working in the background` });
          } else {
            // The subagent's final message is the tool result: keep it as its report back.
            const report = resultText(block.content);
            if (report && !block.is_error) push(t, { kind: "text", agent: t.toolAgents.get(id), text: report, final: true });
            subagentDone(t, id, block.is_error ? "failed" : undefined);
          }
        }
      }
    }
    return;
  }

  if (type === "result") {
    // The CLI reports each model's context window here.
    const usageByModel = msg.modelUsage as Record<string, ModelUsage> | undefined;
    const window = (t.model && usageByModel?.[t.model]?.contextWindow) || Math.max(0, ...Object.values(usageByModel ?? {}).map((m) => m.contextWindow ?? 0));
    if (window > 0) t.contextWindow = window;
    // The exact totals for this process, subagents included. The assistant lines only give a running estimate:
    // their output_tokens are counted when the reply starts, so they leave out most of the output.
    if (usageByModel && Object.keys(usageByModel).length) {
      const base = t.tokensBase ?? { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
      const sum = (k: keyof ModelUsage) => Object.values(usageByModel).reduce((n, m) => n + (Number(m[k]) || 0), 0);
      t.tokens = {
        input: base.input + sum("inputTokens"),
        cacheWrite: base.cacheWrite + sum("cacheCreationInputTokens"),
        cacheRead: base.cacheRead + sum("cacheReadInputTokens"),
        output: base.output + sum("outputTokens"),
      };
    }
    // total_cost_usd adds up within one process and starts over in the next, so add earlier processes back in.
    // duration_ms and num_turns are per turn.
    if (typeof msg.total_cost_usd === "number") t.costUsd = (t.costBase ?? 0) + msg.total_cost_usd;
    if (typeof msg.duration_ms === "number") t.durationMs = (t.durationMs ?? 0) + msg.duration_ms;
    if (typeof msg.num_turns === "number") t.turns = (t.turns ?? 0) + msg.num_turns;
    t.sessionId = (msg.session_id as string) || t.sessionId;
    if (t.interrupting) {
      // The turn we stopped: not an error, and the session goes on.
      t.interrupting = false;
      push(t, { kind: "system", text: "Stopped by you" });
    } else {
      const isError = Boolean(msg.is_error) || (msg.subtype && msg.subtype !== "success");
      const text = typeof msg.result === "string" && msg.result.trim() ? msg.result.trim() : isError ? `Ended: ${msg.subtype}` : "Done";
      push(t, { kind: isError ? "error" : "result", text });
      if (isError) t.failed = true;
    }
    if (t.live && t.proc) turnDone(t);
  }
}

/**
 * Add one request's tokens to the task. A reply can arrive in several parts with the same message id, so the
 * latest numbers for an id replace the earlier ones. Only the main thread's requests set the context size:
 * subagents have their own.
 */
function countUsage(t: Task, message: { id?: string; usage?: Usage } | undefined, mainThread: boolean) {
  const u = message?.usage;
  if (!u || !message?.id) return;
  t.usageById ??= new Map();
  const before = t.usageById.get(message.id);
  t.usageById.set(message.id, u);
  const delta = (k: keyof Usage) => (u[k] ?? 0) - (before?.[k] ?? 0);
  const tok = (t.tokens ??= { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
  tok.input += delta("input_tokens");
  tok.cacheWrite += delta("cache_creation_input_tokens");
  tok.cacheRead += delta("cache_read_input_tokens");
  tok.output += delta("output_tokens");
  if (mainThread) t.context = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  changed(t);
}

/* ---------- live sessions ---------- */

function clearIdle(t: Task) {
  if (t.idleTimer) clearTimeout(t.idleTimer);
  t.idleTimer = undefined;
}

/** A live session finished a turn: send what you queued meanwhile, or wait for you with the process open. */
function turnDone(t: Task) {
  // Ending the session (End) lets the turn finish and the process exit; what you queued isn't sent then.
  if (!t.ending && sendQueued(t)) return;
  t.status = "waiting";
  t.endedAt = Date.now();
  // Background subagents keep working between turns.
  t.activeAgents = [...new Set([...t.background.keys()].map((id) => t.toolAgents.get(id)).filter((a): a is string => !!a))];
  clearIdle(t);
  t.idleTimer = setTimeout(() => {
    if (t.status === "waiting" && t.proc) closeLive(t, "idle");
  }, IDLE_MS);
  t.idleTimer.unref?.();
  changed(t);
}

/** Close a live session's stdin so the CLI finishes its turn and exits; kill it if it hangs. */
function closeLive(t: Task, why: NonNullable<Task["ending"]>) {
  const p = t.proc;
  if (!p) return;
  t.ending = why;
  clearIdle(t);
  p.stdin?.end();
  setTimeout(() => {
    if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL");
  }, 5000).unref?.();
}

/** Keep at most MAX_LIVE live processes: close the one that has waited longest. */
function makeRoom(except?: Task) {
  const live = [...store.tasks.values()].filter((x) => x.live && x.proc && x !== except);
  if (live.length < MAX_LIVE) return;
  const idle = live.filter((x) => x.status === "waiting").sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))[0];
  if (!idle) throw new Error(`${MAX_LIVE} sessions are busy. End one first.`);
  closeLive(idle, "limit");
}

function writeJson(t: Task, msg: unknown) {
  t.proc?.stdin?.write(JSON.stringify(msg) + "\n");
}

function sendLine(t: Task, text: string) {
  writeJson(t, { type: "user", message: { role: "user", content: [{ type: "text", text }] } });
}

/* ---------- approvals ---------- */

/** What the agent wants to do, in a few words. */
function approvalSummary(tool: string, input: Record<string, unknown>): string {
  switch (tool) {
    case "Bash":
      return `Run ${short(input.command, 300)}`;
    case "Edit":
    case "MultiEdit":
      return `Edit ${short(input.file_path, 200)}`;
    case "Write":
      return `Write ${short(input.file_path, 200)}`;
    case "NotebookEdit":
      return `Edit ${short(input.notebook_path, 200)}`;
    case "WebFetch":
      return `Fetch ${short(input.url, 200)}`;
    case "WebSearch":
      return `Search the web for ${short(input.query, 200)}`;
    case "AskUserQuestion":
      return "Asks you a question";
    case "ExitPlanMode":
      return "Finish planning and start on this plan";
    default:
      return `Use ${tool}`;
  }
}

function asQuestions(v: unknown): ApprovalQuestion[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const qs = v
    .filter((q) => q && typeof q.question === "string" && Array.isArray(q.options))
    .map((q) => ({
      question: String(q.question),
      header: typeof q.header === "string" ? q.header : undefined,
      multiSelect: q.multiSelect === true,
      options: (q.options as unknown[])
        .filter((o): o is { label: string; description?: string } => !!o && typeof (o as { label?: unknown }).label === "string")
        .map((o) => ({ label: o.label, description: typeof o.description === "string" ? o.description : undefined })),
    }));
  return qs.length ? qs : undefined;
}

function onControlRequest(t: Task, msg: Record<string, unknown>) {
  const requestId = msg.request_id as string;
  const req = (msg.request ?? {}) as Record<string, unknown>;
  if (!requestId) return;
  if (req.subtype !== "can_use_tool") {
    // Nothing else is supported yet; answer so the CLI doesn't wait on us.
    writeJson(t, { type: "control_response", response: { subtype: "error", request_id: requestId, error: "Not supported by Agent Deck" } });
    return;
  }
  const tool = String(req.tool_name ?? "tool");
  const input = (req.input ?? {}) as Record<string, unknown>;
  const suggestions = Array.isArray(req.permission_suggestions) ? (req.permission_suggestions as Record<string, unknown>[]) : [];
  // Only the rule itself: other suggestions (like switching the whole session to acceptEdits) go further than one approval.
  const rules = suggestions.filter((s) => s.type === "addRules" && s.behavior === "allow");
  const firstRule = (rules[0]?.rules as { toolName?: string; ruleContent?: string }[] | undefined)?.[0];
  const questions = tool === "AskUserQuestion" ? asQuestions(input.questions) : undefined;
  const parent = (req.agent_id as string) || undefined;
  const approval: Approval = {
    id: requestId,
    agent: parent && t.toolAgents.get(parent),
    tool,
    summary: approvalSummary(tool, input),
    detail:
      tool === "ExitPlanMode" && typeof input.plan === "string"
        ? input.plan // the plan you're approving
        : typeof req.description === "string"
          ? req.description
          : typeof input.description === "string"
            ? input.description
            : undefined,
    questions,
    rule: firstRule?.toolName ? (firstRule.ruleContent ? `${firstRule.toolName}(${firstRule.ruleContent})` : firstRule.toolName) : undefined,
    t: Date.now(),
  };
  t.pending ??= new Map();
  const timer = setTimeout(() => {
    if (t.pending?.has(requestId)) answerApproval(t.id, requestId, "deny", { message: "No answer within 10 minutes, so it was declined.", auto: true });
  }, APPROVAL_MS);
  timer.unref?.();
  t.pending.set(requestId, { approval, input, rules, timer });
  push(t, { kind: "system", agent: approval.agent, text: questions ? "Asked you a question" : `Waiting for your OK: ${approval.summary}` });
}

/** Forget an open request without answering it (the CLI withdrew it, or the process is gone). */
function dropApproval(t: Task, requestId: string, why?: string) {
  const p = t.pending?.get(requestId);
  if (!p) return;
  clearTimeout(p.timer);
  t.pending!.delete(requestId);
  if (why) push(t, { kind: "system", agent: p.approval.agent, text: `${why}: ${p.approval.summary}` });
  else changed(t);
}

function dropAllApprovals(t: Task) {
  for (const id of [...(t.pending?.keys() ?? [])]) dropApproval(t, id);
}

/**
 * Answer an open request. Only a request_id the CLI sent on this task, and that is still open, is accepted.
 * answers is for AskUserQuestion: question text -> chosen label(s) or your own words.
 */
export function answerApproval(
  taskId: string,
  requestId: string,
  decision: ApprovalDecision,
  opts: { message?: string; answers?: Record<string, string>; auto?: boolean } = {},
) {
  const t = store.tasks.get(taskId);
  const p = t?.pending?.get(requestId);
  if (!t || !p || !t.proc) throw new Error("This request is no longer open");
  const { approval, input } = p;

  let response: Record<string, unknown>;
  let note: string;
  if (decision === "deny") {
    const message = opts.message?.trim().slice(0, 2000) || (approval.questions ? "The user skipped the question." : "The user declined this.");
    response = { behavior: "deny", message };
    note = opts.auto ? message : approval.questions ? "You skipped the question" : `You declined: ${approval.summary}`;
  } else if (decision === "answer") {
    if (!approval.questions) throw new Error("There is no question to answer");
    const answers: Record<string, string> = {};
    for (const q of approval.questions) {
      const a = opts.answers?.[q.question];
      if (typeof a !== "string" || !a.trim()) throw new Error(`Answer "${q.question}" first`);
      answers[q.question] = a.trim().slice(0, 2000);
    }
    response = { behavior: "allow", updatedInput: { ...input, answers } };
    note = `You answered: ${Object.values(answers).join("; ")}`;
  } else {
    if (approval.questions) throw new Error("Answer the question instead");
    response = { behavior: "allow", updatedInput: input };
    if (decision === "always" && p.rules.length) {
      // Scope the rule to this session: the CLI's suggestion would write it into the repo's settings file.
      response.updatedPermissions = p.rules.map((r) => ({ ...(r as object), destination: "session" }));
    }
    note = decision === "always" && approval.rule ? `You allowed ${approval.rule} for this session` : `You allowed: ${approval.summary}`;
  }

  writeJson(t, { type: "control_response", response: { subtype: "success", request_id: requestId, response } });
  clearTimeout(p.timer);
  t.pending!.delete(requestId);
  push(t, { kind: "system", agent: approval.agent, text: note });
  return summary(t);
}

/* ---------- running ---------- */

/** Tell Claude where the attached images are. */
function withImages(t: Task, prompt: string, names: string[]) {
  if (!names.length) return prompt;
  const dir = taskUploadDir(t.id);
  const list = names.map((n) => `- ${path.join(dir, n)}`).join("\n");
  return `${prompt}\n\nAttached images (open each with the Read tool before you start; pass these paths on if you delegate):\n${list}`;
}

function run(t: Task, prompt: string, resume?: string) {
  // A session keeps the process open and reads each message from stdin; a task gets one prompt and exits.
  const live = Boolean(t.session);
  const args = live
    ? // --permission-prompt-tool stdio: instead of refusing what the permission mode doesn't allow, the CLI asks us (onControlRequest).
      ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--permission-mode", t.permissionMode, "--permission-prompt-tool", "stdio"]
    : ["-p", prompt, "--output-format", "stream-json", "--verbose", "--permission-mode", t.permissionMode];
  if (resume) args.push("--resume", resume);
  // A conversation continued from Claude Code's history: fork it on the first resume, so the original
  // (maybe still open in VS Code) is never written to. The fork's new id replaces sessionId from its init.
  if (resume && t.importedFrom && resume === t.importedFrom) args.push("--fork-session");
  // Run the chosen agent as the session itself, so there is no main session relaying its work.
  if (t.direct && t.agent) args.push("--agent", t.agent);
  if (t.modelChoice) args.push("--model", t.modelChoice);
  if (t.effort) args.push("--effort", t.effort);
  // Just chat runs inside agent-deck/.data: load only user settings, so agent-deck's own CLAUDE.md stays out.
  if (t.repoPath === CHAT_DIR) args.push("--setting-sources", "user");
  t.background ??= new Map(); // tasks loaded before a dev hot reload don't have it yet
  // Let Claude read this task's images, including ones from earlier turns.
  // A live process is started once, so create the folder up front for images sent later.
  const uploads = taskUploadDir(t.id);
  if (live) fs.mkdirSync(uploads, { recursive: true });
  if (fs.existsSync(uploads)) args.push("--add-dir", uploads);

  t.status = "running";
  t.failed = false;
  t.endedAt = undefined;
  t.live = live;
  t.announced = false;
  t.ending = undefined;
  t.costBase = t.costUsd ?? 0;
  t.tokensBase = t.tokens ? { ...t.tokens } : undefined;
  t.usageById = undefined;
  t.interrupting = false;
  t.ranWith = { model: t.modelChoice, effort: t.effort };
  t.procMode = t.permissionMode;
  dropAllApprovals(t); // anything still open belonged to the previous process
  clearIdle(t);
  t.activeAgents = [];
  if (t.agent) t.activeAgents = [t.agent];
  changed(t);

  let proc: ChildProcess;
  try {
    proc = spawn(CLAUDE_BIN, args, { cwd: t.repoPath, env: process.env, stdio: [live ? "pipe" : "ignore", "pipe", "pipe"] });
  } catch (err) {
    finish(t, "error", `Could not start Claude Code: ${(err as Error).message}`);
    return;
  }
  t.proc = proc;
  if (live) {
    proc.stdin?.on("error", () => {}); // EPIPE if the process is already gone; "close" reports why
    sendLine(t, prompt);
  }

  let buf = "";
  proc.stdout?.setEncoding("utf8");
  const current = () => t.proc === proc; // ignore output from a process we already stopped
  proc.stdout?.on("data", (chunk: string) => {
    if (!current()) return;
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      if (line.trim()) handleLine(t, line);
    }
  });
  let stderr = "";
  proc.stderr?.setEncoding("utf8");
  proc.stderr?.on("data", (c: string) => {
    stderr += c;
    if (stderr.length > 8000) stderr = stderr.slice(-8000);
  });
  proc.on("error", (err: NodeJS.ErrnoException) => {
    if (!current()) return;
    const msg =
      err.code === "ENOENT"
        ? `Claude Code CLI not found ("${CLAUDE_BIN}"). Install it with: npm install -g @anthropic-ai/claude-code — or set CLAUDE_BIN in .env.local to its full path (run: which claude).`
        : `Could not start Claude Code: ${err.message}`;
    finish(t, "error", msg);
  });
  proc.on("close", (code, signal) => {
    if (!current()) return;
    if (buf.trim()) handleLine(t, buf);
    buf = "";
    // A live session that closed between turns.
    if (t.live && t.status === "waiting") {
      const again = "Your next message picks the session up again.";
      const why =
        t.ending === "you"
          ? "Session ended"
          : t.ending === "idle"
            ? `Session closed after sitting idle. ${again}`
            : t.ending === "limit"
              ? `Session closed to make room for another. ${again}`
              : `Session process exited. ${again}`;
      finish(t, t.ending ? "done" : "interrupted", why);
      return;
    }
    if (t.status !== "running") {
      t.proc = undefined;
      return;
    }
    if (signal) finish(t, "stopped", "Stopped");
    else if (code === 0) finish(t, t.failed ? "error" : "done");
    else finish(t, "error", stderr.trim() || `Claude Code exited with code ${code}`);
  });
}

function finish(t: Task, status: Task["status"], message?: string) {
  // Background subagents still listed here were cut off when the process ended.
  for (const id of [...t.background.keys()]) subagentDone(t, id, "stopped");
  clearIdle(t);
  dropAllApprovals(t); // nobody is left to answer them
  t.interrupting = false;
  if (message) push(t, { kind: status === "error" ? "error" : "system", text: message });
  t.status = status;
  t.endedAt = Date.now();
  t.activeAgents = [];
  t.proc = undefined;
  changed(t);
  // What you queued goes out as the next run, unless this one failed, was stopped or you ended the session.
  if (t.queue?.length) {
    if (status === "done" && !t.ending) sendQueued(t);
    else dropQueue(t, status === "done" ? "the session was ended" : `the run ended (${status})`);
  }
}

export function startTask(opts: {
  repo: string;
  repoPath: string;
  agent: string | null;
  prompt: string;
  images?: ImageUpload[];
  permissionMode: PermissionMode;
  modelChoice?: ModelChoice;
  effort?: Effort;
  session?: boolean;
}): TaskSummary {
  load();
  const unavailable = modeUnavailable(opts.permissionMode, opts.modelChoice, cachedModels(opts.repoPath));
  if (unavailable) throw new Error(`${unavailable}. Pick another model or mode.`);
  if (opts.session) makeRoom();
  const id = randomUUID().slice(0, 8);
  const t: Task = {
    id,
    repo: opts.repo,
    repoPath: opts.repoPath,
    agent: opts.agent,
    direct: opts.agent ? true : undefined,
    session: opts.session || undefined,
    title: opts.prompt.split("\n")[0].slice(0, 120),
    status: "running",
    permissionMode: opts.permissionMode,
    modelChoice: opts.modelChoice,
    effort: opts.effort,
    startedAt: Date.now(),
    activeAgents: [],
    lastActivity: "Starting…",
    eventCount: 0,
    events: [],
    toolAgents: new Map(),
    background: new Map(),
  };
  const images = saveImages(id, opts.images ?? []);
  store.tasks.set(id, t);
  push(t, { kind: "you", text: opts.prompt, ...(images.length ? { images } : {}) });
  run(t, withImages(t, opts.prompt, images));
  return summary(t);
}

export interface Picks {
  modelChoice?: ModelChoice | null; // null = back to the default, undefined = keep
  effort?: Effort | null;
  permissionMode?: PermissionMode;
}

const isBypass = (m?: PermissionMode) => m === "bypassPermissions";

/** Model, effort and bypass are set when a process starts; changing them means resuming in a new one. */
function needsRestart(t: Task) {
  return (
    (t.ranWith?.model ?? "") !== (t.modelChoice ?? "") ||
    (t.ranWith?.effort ?? "") !== (t.effort ?? "") ||
    isBypass(t.procMode) !== isBypass(t.permissionMode)
  );
}

function setProcMode(t: Task) {
  t.procMode = t.permissionMode;
  writeJson(t, {
    type: "control_request",
    request_id: `mode-${randomUUID().slice(0, 8)}`,
    request: { subtype: "set_permission_mode", mode: t.permissionMode },
  });
}

/**
 * Change a task's model, effort or permission mode, also while it works. A live process switches the mode right
 * away (except into or out of bypass); everything else applies from the next turn.
 */
function applyPicks(t: Task, repoPath: string, picks: Picks) {
  const nextModel = picks.modelChoice !== undefined ? (picks.modelChoice ?? undefined) : t.modelChoice;
  const nextEffort = picks.effort !== undefined ? (picks.effort ?? undefined) : t.effort;
  const nextMode = picks.permissionMode ?? t.permissionMode;
  const unavailable = modeUnavailable(nextMode, nextModel, cachedModels(repoPath));
  if (unavailable) throw new Error(`${unavailable}. Pick another model or mode.`);
  const alive = Boolean(t.proc);
  const later = alive ? " (from the next turn)" : "";
  if (nextModel !== t.modelChoice && alive) push(t, { kind: "system", text: `Model: ${nextModel ?? "default"}${later}` });
  if (nextEffort !== t.effort && alive) push(t, { kind: "system", text: `Effort: ${nextEffort ?? "default"}${later}` });
  t.modelChoice = nextModel;
  t.effort = nextEffort;
  if (nextMode !== t.permissionMode) {
    t.permissionMode = nextMode;
    const now = t.live && alive && !isBypass(t.procMode) && !isBypass(nextMode);
    if (now) setProcMode(t);
    push(t, { kind: "system", text: `Permission mode: ${modeLabel(nextMode, t.session)}${now ? "" : later}` });
  }
  changed(t);
}

/** Send a message as the next turn: in the open process if it can take it, else resume in a new one. */
function dispatch(t: Task, text: string) {
  const p = t.proc;
  if (t.live && p && !needsRestart(t)) {
    t.status = "running";
    t.endedAt = undefined;
    if (t.agent && !t.activeAgents.includes(t.agent)) t.activeAgents = [t.agent, ...t.activeAgents];
    clearIdle(t);
    changed(t);
    if (t.procMode !== t.permissionMode) setProcMode(t);
    sendLine(t, text);
  } else if (t.live && p) {
    // Let this process exit and resume the conversation in a new one with the new picks.
    t.proc = undefined; // the current() guard now ignores the old process
    clearIdle(t);
    t.status = "running";
    changed(t);
    let started = false;
    p.once("close", () => {
      if (started) return;
      started = true;
      if (t.status === "running" && !t.proc) run(t, text, t.sessionId); // not if you stopped it meanwhile
    });
    p.stdin?.end();
    setTimeout(() => {
      if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL");
    }, 5000).unref?.();
  } else {
    run(t, text, t.sessionId);
  }
}

/** Before a message that starts a process: a task needs a conversation to resume, a session a free slot. */
function readyToStart(t: Task) {
  if (t.live && t.proc) return;
  // A session whose first process died before it started can begin again; a task can't.
  if (!t.sessionId && !t.session) throw new Error("This task has no session to continue");
  if (t.session) makeRoom(t);
}

/** Send everything queued as one message, so it is one turn. Returns false when nothing was queued. */
function sendQueued(t: Task): boolean {
  const q = t.queue;
  if (!q?.length) return false;
  t.queue = undefined;
  try {
    readyToStart(t);
  } catch (err) {
    t.queue = q;
    dropQueue(t, (err as Error).message.toLowerCase());
    return false;
  }
  for (const m of q) push(t, { kind: "you", text: m.text, ...(m.images?.length ? { images: m.images } : {}) });
  dispatch(t, q.map((m) => withImages(t, m.text, m.images ?? [])).join("\n\n"));
  return true;
}

function dropQueue(t: Task, why: string) {
  const q = t.queue;
  if (!q?.length) return;
  t.queue = undefined;
  push(t, { kind: "system", text: `Not sent, because ${why}: ${q.map((m) => `"${short(m.text, 120)}"`).join(", ")}` });
}

/** Change the picks without a message (the menus in the reply box). */
export function setPicks(id: string, repoPath: string, picks: Picks): TaskSummary {
  load();
  const t = store.tasks.get(id);
  if (!t) throw new Error("Task not found");
  t.repoPath = repoPath;
  applyPicks(t, repoPath, picks);
  return summary(t);
}

/** Take back a message that is still queued. */
export function unqueue(id: string, queuedId: string): TaskSummary {
  const t = store.tasks.get(id);
  if (!t) throw new Error("Task not found");
  if (!t.queue?.some((m) => m.id === queuedId)) throw new Error("That message was already sent");
  t.queue = t.queue.filter((m) => m.id !== queuedId);
  changed(t);
  return summary(t);
}

/** A follow-up. While Claude works it is queued and goes out when the turn ends. */
export function replyTask(id: string, repoPath: string, prompt: string, uploads: ImageUpload[] = [], picks: Picks = {}): TaskSummary {
  load();
  const t = store.tasks.get(id);
  if (!t) throw new Error("Task not found");
  const working = t.status === "running";
  if (!working && !t.sessionId && !t.session) throw new Error("This task has no session to continue");
  if (working && (t.queue?.length ?? 0) >= MAX_QUEUED) throw new Error(`${MAX_QUEUED} messages are already waiting`);
  t.repoPath = repoPath;
  if (!working) readyToStart(t);
  applyPicks(t, repoPath, picks);
  const images = saveImages(id, uploads);
  if (working) {
    const m: QueuedMessage = { id: randomUUID().slice(0, 8), text: prompt, t: Date.now(), ...(images.length ? { images } : {}) };
    t.queue = [...(t.queue ?? []), m];
    changed(t);
    return summary(t);
  }
  push(t, { kind: "you", text: prompt, ...(images.length ? { images } : {}) });
  dispatch(t, withImages(t, prompt, images));
  return summary(t);
}

/**
 * Continue a one-off task as a chat. Nothing restarts now: its next message starts a live process that resumes
 * the same conversation, with approvals and live mode switches like any session.
 */
export function makeSession(id: string) {
  load();
  const t = store.tasks.get(id);
  if (!t) throw new Error("Task not found");
  if (!t.session) {
    t.session = true;
    push(t, { kind: "system", text: "Continued as a chat" });
  }
  return summary(t);
}

/**
 * Continue a past Claude Code conversation in Agent Deck: a session that shows its history and resumes it
 * (as a fork) with your next message. Continuing the same conversation again reuses that session.
 */
export function importSession(opts: { repo: string; repoPath: string; past: PastSession; agent: string | null; events: TaskEvent[] }) {
  load();
  const existing = [...store.tasks.values()].find((x) => x.repo === opts.repo && x.importedFrom === opts.past.id);
  if (existing) return summary(existing);
  const id = randomUUID().slice(0, 8);
  const note: TaskEvent = {
    t: Date.now(),
    kind: "system",
    text: `Continued from Claude Code (${opts.past.source}). Agent Deck works on a copy; the original conversation stays as it was.`,
  };
  const t: Task = {
    id,
    repo: opts.repo,
    repoPath: opts.repoPath,
    agent: opts.agent,
    direct: opts.agent ? true : undefined,
    session: true,
    importedFrom: opts.past.id,
    sessionId: opts.past.id,
    title: opts.past.title,
    status: "done",
    permissionMode: "acceptEdits",
    startedAt: opts.past.startedAt,
    endedAt: opts.past.updatedAt,
    activeAgents: [],
    lastActivity: note.text,
    eventCount: opts.events.length + 1,
    events: [...opts.events, note],
    toolAgents: new Map(),
    background: new Map(),
  };
  store.tasks.set(id, t);
  changed(t);
  return summary(t);
}

/** End a live session: it finishes the current turn, if any, then exits. */
export function endSession(id: string) {
  const t = store.tasks.get(id);
  if (!t?.session || !t.proc || !t.live) return false;
  closeLive(t, "you");
  return true;
}

export function stopTask(id: string) {
  const t = store.tasks.get(id);
  if (!t || t.status !== "running") return false;
  dropQueue(t, "you stopped Claude");
  const p = t.proc;
  if (t.live && p) {
    // Ask the CLI to stop the turn: the session stays open and goes back to your turn.
    // If no result arrives, fall back to ending the process.
    if (t.interrupting) return true;
    t.interrupting = true;
    dropAllApprovals(t);
    writeJson(t, { type: "control_request", request_id: `interrupt-${randomUUID().slice(0, 8)}`, request: { subtype: "interrupt" } });
    push(t, { kind: "system", text: "Stopping…" });
    setTimeout(() => {
      if (t.proc === p && t.interrupting && t.status === "running") {
        p.kill("SIGKILL");
        finish(t, "stopped", "Stopped by you");
      }
    }, 15_000).unref?.();
    return true;
  }
  p?.kill("SIGINT");
  setTimeout(() => {
    if (p && p.exitCode === null) p.kill("SIGKILL");
  }, 4000);
  finish(t, "stopped", "Stopped by you");
  return true;
}

/**
 * Delete a task or session from Agent Deck: stop its process if it has one, drop it from history and remove its
 * images. Claude Code's own transcript in ~/.claude/projects is left alone.
 */
export function removeTask(id: string) {
  load();
  const t = store.tasks.get(id);
  if (!t) return false;
  const p = t.proc;
  t.proc = undefined; // the current() guard now ignores the process
  clearIdle(t);
  for (const pending of t.pending?.values() ?? []) clearTimeout(pending.timer);
  t.pending?.clear();
  if (p && p.exitCode === null && p.signalCode === null) {
    p.stdin?.end();
    p.kill("SIGTERM");
    setTimeout(() => {
      if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL");
    }, 4000).unref?.();
  }
  store.tasks.delete(id);
  save();
  try {
    removeImages(id);
  } catch (err) {
    console.error("[agent-deck] could not remove images for", id, err);
  }
  return true;
}

export function listTasks(repo?: string): TaskSummary[] {
  load();
  return [...store.tasks.values()]
    .filter((t) => !repo || t.repo === repo)
    .sort((a, b) => b.startedAt - a.startedAt)
    .map(summary);
}

export function getTask(id: string): TaskDetail | null {
  load();
  const t = store.tasks.get(id);
  return t ? detail(t) : null;
}

export function subscribe(id: string, onEvent: (e: TaskEvent) => void, onUpdate: (s: TaskSummary) => void) {
  store.bus.on(`event:${id}`, onEvent);
  store.bus.on(`update:${id}`, onUpdate);
  return () => {
    store.bus.off(`event:${id}`, onEvent);
    store.bus.off(`update:${id}`, onUpdate);
  };
}
