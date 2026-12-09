"use client";

// Pieces shared by the console (one-off tasks) and the chat window (sessions).

import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "./api";
import { AttachStrip, useImageAttach } from "./ImageAttach";
import { continueList, indentList } from "./listKeys";
import RunPicks from "./RunPicks";
import { useSlashMenu } from "./SlashMenu";
import { modelLabel, useModels } from "./useModels";
import {
  type Approval,
  type ApprovalDecision,
  type ApprovalQuestion,
  type Effort,
  type ModelChoice,
  type PermissionMode,
  type TaskDetail,
  type TaskEvent,
  type TaskSummary,
} from "@/lib/types";

export const who = (agent: string | null) => (agent ? `@${agent}` : "Main session");

/** Status pill class and label for a task, with "needs you" winning while an approval is open. */
export function statusOf(t: Pick<TaskSummary, "status" | "approvals">): { cls: string; label: string } {
  if (t.approvals?.length) return { cls: "waiting", label: "needs you" };
  switch (t.status) {
    case "running":
      return { cls: "working", label: "working" };
    case "waiting":
      return { cls: "waiting", label: "your turn" };
    case "done":
      return { cls: "done", label: "done" };
    case "error":
      return { cls: "error", label: "error" };
    default:
      return { cls: "idle", label: t.status };
  }
}

const fmtTokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/**
 * How full the conversation is (as of the latest request) and how many tokens the session used in all,
 * like Claude Code's context indicator. The bar turns yellow past 80%: Claude Code compacts the conversation
 * when it nears the limit.
 */
export function UsageMeter({ t }: { t: Pick<TaskSummary, "tokens" | "context" | "contextWindow"> }) {
  if (!t.tokens && !t.context) return null;
  const pct = t.context && t.contextWindow ? Math.min(100, Math.round((100 * t.context) / t.contextWindow)) : undefined;
  const k = t.tokens;
  const total = k ? k.input + k.cacheWrite + k.cacheRead + k.output : 0;
  const title = [
    t.context ? `Context: ${t.context.toLocaleString()} tokens${t.contextWindow ? ` of ${t.contextWindow.toLocaleString()}` : ""} in the conversation now.` : "",
    k
      ? `Used this session: ${total.toLocaleString()} tokens. ${k.cacheRead.toLocaleString()} read from cache (cheap), ` +
        `${k.cacheWrite.toLocaleString()} written to cache, ${k.input.toLocaleString()} new input, ${k.output.toLocaleString()} output.`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <span className="usage" title={title}>
      {t.context !== undefined && (
        <span className="usage-ctx">
          {pct !== undefined && (
            <span className="usage-bar" aria-hidden>
              <i className={pct >= 80 ? "high" : ""} style={{ width: `${Math.max(pct, 2)}%` }} />
            </span>
          )}
          Context {fmtTokens(t.context)}
          {t.contextWindow ? ` of ${fmtTokens(t.contextWindow)}` : ""}
          {pct !== undefined ? ` · ${pct}%` : ""}
        </span>
      )}
      {total > 0 && <span className="usage-total">{fmtTokens(total)} tokens used</span>}
    </span>
  );
}

// Claude Code keeps the prompt cache for an hour (5 minutes on API-key accounts). After that, the next message
// writes the whole conversation to the cache again, which costs about twice as much as sending it uncached.
const CACHE_TTL_MS = 60 * 60_000;
const COLD_WARN_TOKENS = 50_000;

const ago = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 120 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} hours` : `${Math.round(m / 1440)} days`;
};

/**
 * Shown above the reply box when a big conversation has been idle longer than the cache lasts: the next message
 * pays to cache all of it again. Work that doesn't need the history (a commit, a new question) is cheaper in a new chat.
 */
export function ColdCacheNote({ task, onNewChat }: { task: TaskDetail; onNewChat?: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  if (task.status === "running" || !task.context || task.context < COLD_WARN_TOKENS) return null;
  const last = Math.max(task.startedAt, task.endedAt ?? 0, task.events.at(-1)?.t ?? 0);
  const idle = now - last;
  if (idle < CACHE_TTL_MS) return null;
  return (
    <div className="cold-note" role="note">
      <span>
        This chat is <b>{fmtTokens(task.context)} tokens</b> and was last active {ago(idle)} ago. Its cache has expired, so your
        next message sends all of it again at a higher cost. For something that doesn&apos;t need this history, like a commit,
        start a new {onNewChat ? "chat" : "task"}.
      </span>
      {onNewChat && (
        <button className="ghost small" onClick={onNewChat}>
          New chat
        </button>
      )}
    </div>
  );
}

// Switching model (or maybe effort) on a chat this big makes the next turn write it all to the cache again.
const RECACHE_WARN_TOKENS = 20_000;

/**
 * Shown under the menus when the picked model or effort differs from what the conversation ran with: the next turn
 * starts a new process and writes the whole conversation to the prompt cache again. Undo goes back.
 */
export function RecacheNote({
  task,
  model,
  effort,
  onUndo,
}: {
  task: TaskSummary;
  model: ModelChoice | "";
  effort: Effort | "";
  onUndo: () => void;
}) {
  const models = useModels(task.repo);
  const ran = task.ranWith;
  if (!ran || !task.context || task.context < RECACHE_WARN_TOKENS) return null;
  const modelChanged = model !== (ran.model ?? "");
  const effortChanged = effort !== (ran.effort ?? "");
  if (!modelChanged && !effortChanged) return null;
  const size = `~${fmtTokens(task.context)} tokens`;
  return (
    <div className="cold-note" role="note">
      <span>
        {modelChanged ? (
          <>
            Switching to {modelLabel(models, model || undefined)} <b>re-caches {size}</b> on the next turn.
          </>
        ) : (
          <>
            Changing effort <b>may re-cache {size}</b> on the next turn.
          </>
        )}
      </span>
      <button className="ghost small" onClick={onUndo}>
        Undo
      </button>
    </div>
  );
}

/** Messages sent while Claude works. They go out together when the turn ends; × takes one back. */
export function QueuedList({ task, onError }: { task: TaskSummary; onError: (msg: string) => void }) {
  if (!task.queued?.length) return null;
  const remove = (qid: string) => api(`/api/tasks/${task.id}?queued=${encodeURIComponent(qid)}`, { method: "DELETE" }).catch((e) => onError(e.message));
  return (
    <div className="queued">
      <div className="queued-head">Queued · sends when Claude finishes this turn</div>
      {task.queued.map((m) => (
        <div key={m.id} className="queued-item">
          <span className="clamp1">{m.text}</span>
          {m.images?.length ? <small>{m.images.length === 1 ? "1 image" : `${m.images.length} images`}</small> : null}
          <button className="icon" aria-label="Remove from queue" title="Take this message back" onClick={() => remove(m.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * The model, effort and permission mode menus for an existing task. A change is saved on the task right away
 * (PATCH), also while it works: the mode switches live, model and effort apply from the next turn. The local
 * value shows until the task's own update arrives.
 */
export function useTaskPicks(task: TaskSummary | null, onError: (msg: string | null) => void) {
  const [model, setModel] = useState<ModelChoice | "" | null>(null);
  const [effort, setEffort] = useState<Effort | "" | null>(null);
  const [mode, setMode] = useState<PermissionMode | null>(null);
  const id = task?.id;
  useEffect(() => {
    setModel(null);
    setEffort(null);
    setMode(null);
  }, [id]);
  const save = async (body: Record<string, string>, reset: () => void) => {
    if (!id) return;
    onError(null);
    try {
      await api(`/api/tasks/${id}`, { method: "PATCH", body: JSON.stringify(body) });
    } catch (e) {
      onError((e as Error).message);
    } finally {
      reset();
    }
  };
  const pickedModel = model ?? task?.modelChoice ?? "";
  const pickedEffort = effort ?? task?.effort ?? "";
  const pickedMode: PermissionMode = mode ?? task?.permissionMode ?? "acceptEdits";
  return {
    pickedModel,
    pickedEffort,
    pickedMode,
    onModel: (m: ModelChoice | "") => {
      setModel(m);
      save({ model: m }, () => setModel(null));
    },
    onEffort: (e: Effort | "") => {
      setEffort(e);
      save({ effort: e }, () => setEffort(null));
    },
    onMode: (m: PermissionMode) => {
      setMode(m);
      save({ permissionMode: m }, () => setMode(null));
    },
    /** Back to what the conversation ran with, so the next turn keeps its cache. */
    undo: () => {
      const ran = task?.ranWith;
      if (!ran) return;
      setModel(ran.model ?? "");
      setEffort(ran.effort ?? "");
      save({ model: ran.model ?? "", effort: ran.effort ?? "" }, () => {
        setModel(null);
        setEffort(null);
      });
    },
  };
}

/** A task's summary and events, kept live over SSE. */
export function useTaskStream(id: string | null) {
  const [task, setTask] = useState<TaskDetail | null>(null);
  useEffect(() => {
    setTask(null);
    if (!id) return;
    const es = new EventSource(`/api/tasks/${id}/stream`);
    es.addEventListener("snapshot", (e) => setTask(JSON.parse((e as MessageEvent).data)));
    es.addEventListener("event", (e) => {
      const ev = JSON.parse((e as MessageEvent).data) as TaskEvent;
      setTask((t) => (t ? { ...t, events: [...t.events, ev].slice(-600) } : t));
    });
    es.addEventListener("update", (e) => {
      const s = JSON.parse((e as MessageEvent).data) as TaskSummary;
      // Replace, don't merge: fields left out of an update (no approvals, no end time) must clear too.
      setTask((t) => (t ? { ...s, events: t.events } : t));
    });
    es.onerror = () => {
      // Browser retries automatically; fall back to a one-off fetch so the view is never stale.
      api<TaskDetail>(`/api/tasks/${id}`).then(setTask).catch(() => {});
    };
    return () => es.close();
  }, [id]);
  return task;
}

export function EventImages({ taskId, images }: { taskId: string; images?: string[] }) {
  if (!images?.length) return null;
  return (
    <span className="ev-images">
      {images.map((name) => {
        const src = `/api/tasks/${taskId}/images/${encodeURIComponent(name)}`;
        return (
          <a key={name} href={src} target="_blank" rel="noreferrer">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt="Attached image" loading="lazy" />
          </a>
        );
      })}
    </span>
  );
}

const ICON: Record<TaskEvent["kind"], string> = {
  you: "›",
  text: "◆",
  tool: "⚙",
  delegate: "⇢",
  result: "✓",
  error: "✕",
  system: "·",
};

/** The result line repeats the last message word for word; show "Done" there instead. */
function repeatsLastText(events: TaskEvent[], i: number) {
  for (let j = i - 1; j >= 0 && events[j].kind !== "you"; j--) {
    if (events[j].kind === "text" && !events[j].agent) return events[j].text.trim() === events[i].text.trim();
  }
  return false;
}

/** Every event, one line each: the console view and the chat window's Activity tab. */
export function EventLog({ task }: { task: TaskDetail }) {
  return (
    <>
      {task.events.map((ev, i) => (
        <div key={i} className={`ev ev-${ev.kind}`}>
          <span className="ico">{ICON[ev.kind]}</span>
          {ev.agent && <span className="who">@{ev.agent}</span>}
          <span className="txt">
            {ev.kind === "result" && repeatsLastText(task.events, i) ? "Done" : ev.text}
            <EventImages taskId={task.id} images={ev.images} />
          </span>
        </div>
      ))}
      {task.status === "running" && !task.approvals?.length && <div className="ev ev-system blink">✱ working…</div>}
    </>
  );
}

/** Message box with images and model/effort picks. Throws from onSend are shown under it. */
export function ReplyBox({
  placeholder,
  model,
  effort,
  onModel,
  onEffort,
  onSend,
  defaultModel,
  autoFocus,
  label,
  mode,
  onMode,
  chatModes,
  repo,
  queueing,
  notice,
}: {
  repo: string; // for the CLI's model list
  queueing?: boolean; // Claude is working: the message waits for the turn to end
  notice?: ReactNode; // shown between the box and its errors, e.g. the re-cache note
  placeholder: string;
  model: ModelChoice | "";
  effort: Effort | "";
  onModel: (m: ModelChoice | "") => void;
  onEffort: (e: Effort | "") => void;
  onSend: (text: string, images: string[]) => Promise<void>;
  defaultModel?: string;
  autoFocus?: boolean;
  label?: string; // shown above the box, e.g. "To @dev"
  mode?: PermissionMode; // with onMode: show the permission mode picker
  onMode?: (m: PermissionMode) => void;
  chatModes?: boolean; // word the modes for a chat, which can ask you
}) {
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const attach = useImageAttach();
  const box = useRef<HTMLTextAreaElement>(null);
  const slash = useSlashMenu(repo, reply, box);

  // Grow with the text, up to the CSS max-height, then scroll.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [reply]);

  const send = async () => {
    if (busy || (!reply.trim() && !attach.images.length)) return;
    setBusy(true);
    setErr(null);
    try {
      await onSend(reply, attach.urls);
      setReply("");
      attach.clear();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className={`reply-wrap ${attach.dragging ? "over" : ""}`} {...attach.dropProps}>
        {label && (
          <div className="reply-top">
            <span className="reply-label">{label}</span>
          </div>
        )}
        <div className="reply">
          {slash.menu}
          <AttachStrip images={attach.images} onRemove={attach.remove} />
          <textarea
            ref={box}
            {...slash.inputProps}
            rows={1}
            value={reply}
            autoFocus={autoFocus}
            onChange={(e) => setReply(e.target.value)}
            onPaste={attach.onPaste}
            placeholder={attach.dragging ? "Drop images to attach" : placeholder}
            onKeyDown={(e) => {
              // Enter sends; Shift+Enter is a new line (the next item inside a list). Leave keys alone while an IME is composing.
              if (e.nativeEvent.isComposing || slash.onKeyDown(e)) return;
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              } else if (e.key === "Enter" && continueList(e.currentTarget)) e.preventDefault();
              else if (e.key === "Tab" && !e.altKey && !e.metaKey && !e.ctrlKey && indentList(e.currentTarget, e.shiftKey)) e.preventDefault();
            }}
          />
          <div className="reply-bar">
            <button className="icon" onClick={attach.pick} title="Attach images" aria-label="Attach images">
              ⊕
            </button>
            <RunPicks
              repo={repo}
              model={model}
              effort={effort}
              onModel={onModel}
              onEffort={onEffort}
              defaultModel={defaultModel}
              mode={mode}
              onMode={onMode}
              chatModes={chatModes}
            />
            <span className="grow" />
            <span className="reply-keys">{queueing ? "Enter to queue" : "Enter to send"} · Shift+Enter for a new line</span>
            <button
              className="primary small"
              onClick={send}
              disabled={busy || (!reply.trim() && !attach.images.length)}
              title={queueing ? "Sends when Claude finishes this turn" : undefined}
            >
              {queueing ? "Queue" : "Send"}
            </button>
          </div>
        </div>
        {attach.input}
      </div>
      {mode === "bypassPermissions" && onMode && (
        <p className="hint warn">Bypass runs every command without asking. Use only on repos you trust.</p>
      )}
      {notice}
      {attach.error && <p className="hint error">{attach.error}</p>}
      {err && <p className="hint error">{err}</p>}
    </>
  );
}

/** A request the session is waiting on: allow/deny a tool call, or answer Claude's question. */
export function ApprovalCard({
  taskId,
  a,
  sessionAgent,
  onError,
}: {
  taskId: string;
  a: Approval;
  sessionAgent: string | null; // the agent the session runs as, if any
  onError: (msg: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [own, setOwn] = useState<Record<string, string>>({});
  const asker = a.agent || sessionAgent ? `@${a.agent || sessionAgent}` : "Claude";

  const decide = async (decision: ApprovalDecision, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      await api(`/api/tasks/${taskId}/approve`, { method: "POST", body: JSON.stringify({ requestId: a.id, decision, ...extra }) });
    } catch (e) {
      onError((e as Error).message);
      setBusy(false);
    }
  };

  if (a.questions) {
    const answerFor = (q: ApprovalQuestion) => own[q.question]?.trim() || (picked[q.question] ?? []).join(", ");
    const ready = a.questions.every((q) => answerFor(q));
    const pick = (q: ApprovalQuestion, label: string) =>
      setPicked((p) => {
        const cur = p[q.question] ?? [];
        const next = q.multiSelect ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label];
        return { ...p, [q.question]: next };
      });
    return (
      <div className="approval">
        <div className="approval-head">
          <b>{asker} asks</b>
        </div>
        {a.questions.map((q) => (
          <div key={q.question} className="question">
            {q.header && <small>{q.header}</small>}
            <p>{q.question}</p>
            <div className="opts">
              {q.options.map((o) => (
                <button
                  key={o.label}
                  className={`chip ${(picked[q.question] ?? []).includes(o.label) ? "on" : ""}`}
                  title={o.description}
                  onClick={() => pick(q, o.label)}
                  disabled={busy}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <input
              value={own[q.question] ?? ""}
              onChange={(e) => setOwn((o) => ({ ...o, [q.question]: e.target.value }))}
              placeholder="Or write your own answer"
            />
          </div>
        ))}
        <div className="approval-actions">
          <button
            className="primary small"
            disabled={!ready || busy}
            onClick={() => decide("answer", { answers: Object.fromEntries(a.questions!.map((q) => [q.question, answerFor(q)])) })}
          >
            Send answer
          </button>
          <button className="ghost small" disabled={busy} onClick={() => decide("deny")}>
            Skip
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="approval">
      <div className="approval-head">
        <b>{asker} needs your OK</b>
      </div>
      <div className="approval-what">{a.summary}</div>
      {a.detail && <p className="approval-detail">{a.detail}</p>}
      <div className="approval-actions">
        <button className="primary small" disabled={busy} onClick={() => decide("allow")}>
          Allow
        </button>
        {a.rule && (
          <button className="ghost small" disabled={busy} title={`Allows ${a.rule} for the rest of this session`} onClick={() => decide("always")}>
            Always allow
          </button>
        )}
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason, if you deny (optional)" />
        <button className="danger small" disabled={busy} onClick={() => decide("deny", { message: reason })}>
          Deny
        </button>
      </div>
    </div>
  );
}
