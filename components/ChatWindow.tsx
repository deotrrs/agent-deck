"use client";

// Chat window for sessions: pick a conversation on the left, talk in the middle, see who's helping on the right.

import { useEffect, useMemo, useRef, useState } from "react";
import Avatar from "./Avatar";
import { Markdown } from "./Markdown";
import { api, money, q, timeAgo } from "./api";
import {
  ApprovalCard,
  ColdCacheNote,
  EventImages,
  EventLog,
  QueuedList,
  RecacheNote,
  ReplyBox,
  UsageMeter,
  statusOf,
  useTaskPicks,
  useTaskStream,
} from "./SessionParts";
import type { AgentDef, Effort, ModelChoice, PastSession, PermissionMode, TaskDetail, TaskEvent, TaskSummary } from "@/lib/types";

interface Props {
  repo: string;
  agents: AgentDef[];
  tasks: TaskSummary[]; // this repo's tasks
  agent: string | null; // who you're talking to: an agent, or null for the main session
  taskId: string | null; // the open session, or null for a new chat
  pastId?: string; // open on a Claude Code conversation from the repo's history (from the Tree page)
  onSelect: (agent: string | null, taskId: string | null) => void;
  onStarted: (t: TaskSummary) => void;
  onRemoved: (id: string) => void;
  onOpenInConsole: (id: string) => void; // move the open session to the docked console
  onClose: () => void;
}

const MAIN_AVATAR = { name: "Main session", color: "purple" };
const LS_HISTORY_OPEN = "agent-deck:history-open";
function readLS(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLS(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private window or blocked storage: the section just won't remember */
  }
}
const nameOf = (agent: string | null) => (agent ? `@${agent}` : "Claude");
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const isLive = (t: TaskSummary) => t.status === "running" || t.status === "waiting";

/* ---------- events -> chat items ---------- */

type TaskState = "working" | "done" | "failed" | "stopped";
type Item =
  | { type: "you"; ev: TaskEvent }
  | { type: "msg"; ev: TaskEvent; from: string | null; to?: string | null }
  | { type: "work"; steps: TaskEvent[] }
  | { type: "task"; sub: string; title: string; background: boolean; steps: TaskEvent[]; state: TaskState; t: number }
  | { type: "note"; ev: TaskEvent }
  | { type: "error"; ev: TaskEvent };

// System lines worth showing in the conversation itself; the rest go under "Show work".
const NOTE = /^(Session started|Session ended|Session closed|Session process exited|Stopped by you|You allowed|You declined|You answered|You skipped|No answer within|Permission mode|Continued as a chat|Continued from Claude Code|Earlier messages were summarized)/;
const DELEGATE = /^Handing to @([\w-]+)( in the background)?: ([\s\S]*)$/;
const SUB_END = /^@[\w-]+ (finished|failed|stopped before finishing)$/;

function toItems(events: TaskEvent[], speaker: string | null): Item[] {
  const items: Item[] = [];
  let lastText = "";
  const work = () => {
    const last = items[items.length - 1];
    if (last?.type === "work") return last;
    const w: Item = { type: "work", steps: [] };
    items.push(w);
    return w;
  };
  const cardFor = (sub: string) => {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.type === "task" && it.sub === sub) return it;
    }
    return undefined;
  };

  for (const ev of events) {
    // Work done by a subagent goes on its task card.
    if (ev.agent && ev.kind !== "delegate") {
      const card = cardFor(ev.agent);
      if (ev.kind === "text" && ev.final) {
        items.push({ type: "msg", ev, from: ev.agent, to: speaker });
        continue;
      }
      const end = ev.kind === "system" ? SUB_END.exec(ev.text) : null;
      if (end && card) {
        card.state = end[1] === "finished" ? "done" : end[1] === "failed" ? "failed" : "stopped";
        continue;
      }
      if (card) card.steps.push(ev);
      else work().steps.push(ev);
      continue;
    }
    switch (ev.kind) {
      case "you":
        items.push({ type: "you", ev });
        break;
      case "delegate": {
        const m = DELEGATE.exec(ev.text);
        if (m) items.push({ type: "task", sub: m[1], title: m[3], background: !!m[2], steps: [], state: "working", t: ev.t });
        else work().steps.push(ev);
        break;
      }
      case "text":
        items.push({ type: "msg", ev, from: speaker });
        lastText = ev.text.trim();
        break;
      case "result":
        // The result repeats the last message; show it only when it says something new.
        if (ev.text.trim() !== lastText && ev.text !== "Done") items.push({ type: "msg", ev, from: speaker });
        lastText = "";
        break;
      case "error":
        items.push({ type: "error", ev });
        break;
      case "system":
        if (ev.text === "Stopping…") break;
        if (NOTE.test(ev.text)) items.push({ type: "note", ev });
        else work().steps.push(ev);
        break;
      default:
        work().steps.push(ev);
    }
  }
  return items;
}

/* ---------- pieces ---------- */

function Bubble({ item, taskId, agents }: { item: Extract<Item, { type: "msg" }>; taskId: string; agents: AgentDef[] }) {
  const from = item.from;
  const color = from ? agents.find((a) => a.name === from)?.color : MAIN_AVATAR.color;
  return (
    <div className="chat-row">
      <Avatar name={from ?? MAIN_AVATAR.name} color={color} size={32} />
      <div className="bubble">
        <div className="bubble-head">
          <b>{nameOf(from)}</b>
          {item.to !== undefined && <span>to {nameOf(item.to)}</span>}
          <time>{clock(item.ev.t)}</time>
        </div>
        <Markdown className="bubble-text" text={item.ev.text} />
        <EventImages taskId={taskId} images={item.ev.images} />
      </div>
    </div>
  );
}

function WorkRow({ steps, live }: { steps: TaskEvent[]; live: boolean }) {
  const last = steps[steps.length - 1];
  return (
    <details className={`work ${live ? "live" : ""}`}>
      <summary>
        <span className="work-dot" />
        <span className="clamp1">{live ? last.text : `${steps.length} ${steps.length === 1 ? "step" : "steps"} · ${last.text}`}</span>
        <span className="work-toggle">Show work</span>
      </summary>
      <ul>
        {steps.map((s, i) => (
          <li key={i}>{s.text}</li>
        ))}
      </ul>
    </details>
  );
}

const TASK_PILL: Record<TaskState, { cls: string; label: string }> = {
  working: { cls: "working", label: "Working" },
  done: { cls: "done", label: "Done" },
  failed: { cls: "error", label: "Failed" },
  stopped: { cls: "idle", label: "Stopped" },
};

function TaskCard({ item, speaker, running, agents }: { item: Extract<Item, { type: "task" }>; speaker: string | null; running: boolean; agents: AgentDef[] }) {
  const [open, setOpen] = useState(false);
  // A card still "working" after the session stopped was cut off.
  const state: TaskState = item.state === "working" && !running ? "stopped" : item.state;
  const pill = TASK_PILL[state];
  return (
    <div className="task-card">
      <Avatar name={item.sub} color={agents.find((a) => a.name === item.sub)?.color} size={30} />
      <div className="task-body">
        <div>
          <b>@{item.sub}</b> <span className="task-what">{item.title}</span>
        </div>
        <small>
          {nameOf(speaker)} gave @{item.sub} a task{item.background ? " in the background" : ""}
          {item.steps.length > 0 && (
            <>
              {" · "}
              <button className="link" onClick={() => setOpen((o) => !o)}>
                {open ? "Hide work" : `Show work (${item.steps.length})`}
              </button>
            </>
          )}
        </small>
        {open && (
          <ul className="task-steps">
            {item.steps.map((s, i) => (
              <li key={i}>{s.text}</li>
            ))}
          </ul>
        )}
      </div>
      <span className={`status ${pill.cls}`}>
        <i />
        {pill.label}
      </span>
    </div>
  );
}

/** Who took part in this session: the host, and each agent it handed work to. */
function Participants({ items, speaker, task, agents }: { items: Item[]; speaker: string | null; task: TaskDetail; agents: AgentDef[] }) {
  const subs = new Map<string, number>();
  for (const it of items) if (it.type === "task") subs.set(it.sub, (subs.get(it.sub) ?? 0) + 1);
  if (!subs.size) return null;
  const active = new Set(task.activeAgents);
  return (
    <aside className="chat-people">
      <h4>Participants</h4>
      <div className="person host">
        <Avatar name={speaker ?? MAIN_AVATAR.name} color={speaker ? agents.find((a) => a.name === speaker)?.color : MAIN_AVATAR.color} size={30} />
        <div>
          <b>{nameOf(speaker)}</b>
          <small>Host</small>
        </div>
      </div>
      {[...subs].map(([sub, n]) => (
        <div key={sub} className="person">
          <Avatar name={sub} color={agents.find((a) => a.name === sub)?.color} size={30} />
          <div>
            <b>@{sub}</b>
            <small>
              {active.has(sub) ? "Working · " : ""}
              {n} {n === 1 ? "task" : "tasks"}
            </small>
          </div>
        </div>
      ))}
    </aside>
  );
}

/** The conversation as bubbles, work rows, task cards and notes. */
function Thread({ items, taskId, speaker, running, agents }: { items: Item[]; taskId: string; speaker: string | null; running: boolean; agents: AgentDef[] }) {
  const lastIndex = items.length - 1;
  return (
    <>
      {items.map((it, i) => {
        switch (it.type) {
          case "you":
            return (
              <div key={i} className="chat-row mine">
                <div className="bubble">
                  <Markdown className="bubble-text" text={it.ev.text} />
                  <EventImages taskId={taskId} images={it.ev.images} />
                  <time>{clock(it.ev.t)}</time>
                </div>
              </div>
            );
          case "msg":
            return <Bubble key={i} item={it} taskId={taskId} agents={agents} />;
          case "work":
            return <WorkRow key={i} steps={it.steps} live={running && i === lastIndex} />;
          case "task":
            return <TaskCard key={i} item={it} speaker={speaker} running={running} agents={agents} />;
          case "note":
            return (
              <div key={i} className="chat-note">
                {it.ev.text}
              </div>
            );
          case "error":
            return (
              <div key={i} className="chat-note bad">
                {it.ev.text}
              </div>
            );
        }
      })}
    </>
  );
}

/* ---------- the conversation ---------- */

function Conversation({
  repo,
  agent,
  taskId,
  agents,
  onStarted,
  onSelect,
  onLive,
}: {
  repo: string;
  agent: string | null;
  taskId: string | null;
  agents: AgentDef[];
  onStarted: (t: TaskSummary) => void;
  onSelect: (agent: string | null, taskId: string | null) => void;
  onLive: (t: TaskSummary) => void; // the open session's latest status, sooner than the task list polls
}) {
  const task = useTaskStream(taskId);
  useEffect(() => {
    if (task) onLive(task);
    // Only status changes matter to the header and sidebar.
  }, [task?.id, task?.status, task?.approvals?.length]);
  const [tab, setTab] = useState<"chat" | "activity">("chat");
  const [err, setErr] = useState<string | null>(null);
  // Before the first message the picks are local; after that they live on the task (useTaskPicks).
  const [model, setModel] = useState<ModelChoice | "">("");
  const [effort, setEffort] = useState<Effort | "">("");
  const [perm, setPerm] = useState<PermissionMode>("acceptEdits");
  const picks = useTaskPicks(task, setErr);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const speaker = task ? (task.direct ? task.agent : null) : agent;
  const items = useMemo(() => (task ? toItems(task.events, speaker) : []), [task, speaker]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, task?.events.length, task?.approvals?.length, tab]);

  const target = nameOf(agent);
  const label = agent ? `To ${target} (direct)` : "To Claude";

  const start = async (prompt: string, images: string[]) => {
    const t = await api<TaskSummary>("/api/tasks", {
      method: "POST",
      body: JSON.stringify({ repo, prompt, images, agent, model, effort, permissionMode: perm, session: true }),
    });
    onStarted(t);
    onSelect(agent, t.id);
  };

  if (!taskId) {
    return (
      <div className="chat-main">
        <div className="chat-scroll">
          <div className="chat-empty">
            <Avatar name={agent ?? MAIN_AVATAR.name} color={agent ? agents.find((a) => a.name === agent)?.color : MAIN_AVATAR.color} size={56} />
            <h3>Start a session with {target}</h3>
            <p>
              {agent
                ? `You talk to ${target} directly. The session stays open between messages, so follow-ups start right away.`
                : "Claude reads your request and hands parts of it to your agents. You'll see each hand-off here."}
            </p>
          </div>
        </div>
        <ReplyBox
          label={label}
          placeholder={`Message ${target}… paste or drop images`}
          model={model}
          effort={effort}
          onModel={setModel}
          onEffort={setEffort}
          onSend={start}
          autoFocus
          mode={perm}
          onMode={setPerm}
          chatModes
          repo={repo}
        />
      </div>
    );
  }

  if (!task) return <div className="chat-main loading">Connecting…</div>;

  const running = task.status === "running";
  const send = async (prompt: string, images: string[]) => {
    setErr(null);
    // A one-off task becomes a chat first, so this message starts a session that resumes its conversation.
    if (!task.session) await api(`/api/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ session: true }) });
    // The picks are already on the task; a message only carries the text.
    const t = await api<TaskSummary>(`/api/tasks/${task.id}`, { method: "POST", body: JSON.stringify({ prompt, images }) });
    onStarted(t);
  };
  const stop = () => api(`/api/tasks/${task.id}`, { method: "DELETE" }).catch((e) => setErr(e.message));
  const lastIndex = items.length - 1;

  return (
    <>
    <div className="chat-main">
      <div className="chat-tabs">
        <div className="seg">
          <button className={tab === "chat" ? "on" : ""} onClick={() => setTab("chat")}>
            Chat
          </button>
          <button className={tab === "activity" ? "on" : ""} onClick={() => setTab("activity")}>
            Activity
          </button>
        </div>
        <span className="chat-meta">
          <UsageMeter t={task} />
          {task.model && <span>{task.model}</span>}
          <span>{money(task.costUsd)}</span>
        </span>
        {running && (
          <button
            className="danger small"
            onClick={stop}
            title={`Stop this answer; the session stays open${task.queued?.length ? ". Queued messages are dropped" : ""}`}
          >
            ■ Stop
          </button>
        )}
      </div>
      <div
        className="chat-scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        {tab === "activity" ? (
          <div className="log">
            <EventLog task={task} />
          </div>
        ) : (
          <div className="chat-thread">
            <Thread items={items} taskId={task.id} speaker={speaker} running={running} agents={agents} />
            {running && !task.approvals?.length && items[lastIndex]?.type !== "work" && (
              <div className="chat-note blink">{nameOf(speaker)} is working…</div>
            )}
          </div>
        )}
      </div>
      {task.approvals && task.approvals.length > 0 && (
        <div className="approvals">
          {task.approvals.map((a) => (
            <ApprovalCard key={a.id} taskId={task.id} a={a} sessionAgent={task.direct ? task.agent : null} onError={setErr} />
          ))}
        </div>
      )}
      <QueuedList task={task} onError={setErr} />
      {!running && <ColdCacheNote task={task} onNewChat={() => onSelect(agent, null)} />}
      <ReplyBox
        label={label}
        placeholder={
          running
            ? `${nameOf(speaker)} is working. Your message waits for this turn to end…`
            : !task.session
              ? `Message ${target} to continue this task as a chat…`
              : task.status === "waiting"
                ? `Message ${target}… paste or drop images`
                : `Message ${target} to pick this session up again…`
        }
        model={picks.pickedModel}
        effort={picks.pickedEffort}
        onModel={picks.onModel}
        onEffort={picks.onEffort}
        mode={picks.pickedMode}
        onMode={picks.onMode}
        chatModes
        repo={repo}
        onSend={send}
        queueing={running}
        autoFocus={task.status === "waiting"}
        notice={<RecacheNote task={task} model={picks.pickedModel} effort={picks.pickedEffort} onUndo={picks.undo} />}
      />
      {err && <p className="hint error">{err}</p>}
    </div>
    {tab === "chat" && <Participants items={items} speaker={speaker} task={task} agents={agents} />}
    </>
  );
}

/* ---------- a past Claude Code conversation ---------- */

/**
 * Read a conversation from Claude Code's own history (VS Code, terminal, SDK), and continue it here. Continuing
 * imports it as a session whose first message resumes a fork, so the original stays as it was.
 */
function PastConversation({
  repo,
  id,
  agents,
  onContinued,
}: {
  repo: string;
  id: string;
  agents: AgentDef[];
  onContinued: (t: TaskSummary) => void;
}) {
  const [data, setData] = useState<{ session: PastSession; events: TaskEvent[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [model, setModel] = useState<ModelChoice | "">("");
  const [effort, setEffort] = useState<Effort | "">("");
  const [mode, setMode] = useState<PermissionMode>("acceptEdits");
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setData(null);
    setErr(null);
    api<{ session: PastSession; events: TaskEvent[] }>(`/api/history/${id}?${q(repo)}`)
      .then(setData)
      .catch((e) => setErr((e as Error).message));
  }, [id, repo]);

  // Open at the latest messages, like any chat.
  useEffect(() => {
    const el = scroller.current;
    if (el && data) el.scrollTop = el.scrollHeight;
  }, [data]);

  if (err) return <div className="chat-main loading">{err}</div>;
  if (!data) return <div className="chat-main loading">Reading the conversation…</div>;

  const { session } = data;
  const speaker = session.agent;
  const items = toItems(data.events, speaker);
  const continueHere = async (prompt: string, images: string[]) => {
    const t = await api<TaskSummary>(`/api/history/${id}?${q(repo)}`, { method: "POST" });
    const sent = await api<TaskSummary>(`/api/tasks/${t.id}`, {
      method: "POST",
      body: JSON.stringify({ prompt, images, model, effort, permissionMode: mode }),
    });
    onContinued(sent);
  };

  return (
    <div className="chat-main">
      <div className="chat-tabs past-banner">
        <span>
          From Claude Code in <b>{session.source}</b> · {new Date(session.startedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} ·{" "}
          {session.prompts} {session.prompts === 1 ? "message" : "messages"}
          {session.branch ? ` · ⎇ ${session.branch}` : ""}
        </span>
      </div>
      <div className="chat-scroll" ref={scroller}>
        <div className="chat-thread">
          {data.events.length >= 300 && <div className="chat-note">Showing the latest part of a long conversation</div>}
          <Thread items={items} taskId="" speaker={speaker} running={false} agents={agents} />
        </div>
      </div>
      <ReplyBox
        repo={repo}
        label={`Continue it here${speaker ? ` as @${speaker}` : ""}: Agent Deck works on a copy, the original stays as it was`}
        placeholder="Send a message to continue this conversation… paste or drop images"
        model={model}
        effort={effort}
        onModel={setModel}
        onEffort={setEffort}
        onSend={continueHere}
        mode={mode}
        onMode={setMode}
        chatModes
      />
    </div>
  );
}

/* ---------- the window ---------- */

export default function ChatWindow({ repo, agents, tasks: polled, agent, taskId, pastId: openPast, onSelect, onStarted, onRemoved, onOpenInConsole, onClose }: Props) {
  const [err, setErr] = useState<string | null>(null);
  // The open session's status straight from its stream, laid over the polled list.
  const [live, setLive] = useState<TaskSummary | null>(null);
  const tasks = live
    ? polled.map((t) => (t.id === live.id ? { ...t, status: live.status, approvals: live.approvals, endedAt: live.endedAt } : t))
    : polled;

  // Claude Code's own past conversations in this repo, and the one being read (if any).
  const [history, setHistory] = useState<PastSession[] | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const [pastId, setPastId] = useState<string | null>(openPast ?? null);
  // Opened on a past conversation: show the history section so you can see where it sits.
  const [historyOpen, setHistoryOpen] = useState(() => !!openPast || readLS(LS_HISTORY_OPEN) === "1");
  useEffect(() => {
    if (!openPast) return;
    setPastId(openPast);
    setHistoryOpen(true);
  }, [openPast]);
  const [groupOpen, setGroupOpen] = useState<Record<string, boolean>>({});
  const [groupAll, setGroupAll] = useState<Record<string, boolean>>({});
  useEffect(() => {
    api<{ sessions: PastSession[] }>(`/api/history?${q(repo)}`)
      .then((d) => setHistory(d.sessions))
      .catch(() => setHistory([]));
  }, [repo, historyKey]);
  const past = pastId ? history?.find((s) => s.id === pastId) : undefined;
  // History grouped by where it ran. Agent Deck's own runs (ones no longer in its task list) go last.
  const groups = useMemo(() => {
    const by = new Map<string, PastSession[]>();
    for (const sess of history ?? []) {
      const list = by.get(sess.source);
      if (list) list.push(sess);
      else by.set(sess.source, [sess]);
    }
    return [...by].sort(([a, x], [b, y]) => (a === "Agent Deck" ? 1 : b === "Agent Deck" ? -1 : y.length - x.length));
  }, [history]);
  const toggleHistory = () =>
    setHistoryOpen((open) => {
      writeLS(LS_HISTORY_OPEN, open ? "0" : "1");
      return !open;
    });
  // Picking a person or a session leaves the history view.
  const select = (a: string | null, id: string | null) => {
    setPastId(null);
    onSelect(a, id);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const sessionsOf = (a: string | null) => tasks.filter((t) => t.agent === a);
  const people: { agent: string | null; color?: string; hint: string }[] = [
    { agent: null, color: MAIN_AVATAR.color, hint: "Hands work to your agents" },
    ...agents.map((a) => ({ agent: a.name, color: a.color, hint: a.description })),
  ];
  const current = !past && taskId ? tasks.find((t) => t.id === taskId) : undefined;
  const headPill = past ? { cls: "idle", label: "history" } : current ? statusOf(current) : { cls: "idle", label: "new chat" };
  const headAgent = past ? past.agent : agent;

  const end = (id: string) => api(`/api/tasks/${id}?end=1`, { method: "DELETE" }).catch((e) => setErr(e.message));
  const remove = async (t: TaskSummary) => {
    const live = isLive(t) ? " It is still open and will be stopped." : "";
    if (!window.confirm(`Delete "${t.title}" from Agent Deck?${live}`)) return;
    try {
      await api(`/api/tasks/${t.id}?remove=1`, { method: "DELETE" });
      onRemoved(t.id);
      if (t.id === taskId) onSelect(agent, null);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="chat-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="chat-window" role="dialog" aria-label={`Chat with ${nameOf(agent)}`}>
        <header className="chat-head">
          <Avatar name={headAgent ?? MAIN_AVATAR.name} color={headAgent ? agents.find((a) => a.name === headAgent)?.color : MAIN_AVATAR.color} size={36} />
          <b>{past ? past.title : nameOf(agent)}</b>
          <span className={`status ${headPill.cls}`}>
            <i />
            {headPill.label}
          </span>
          <span className="grow" />
          {current && (
            <button className="ghost small" onClick={() => onOpenInConsole(current.id)} title="Show this session in the console below: every step, one line each">
              Open in console
            </button>
          )}
          {current && isLive(current) && (
            <button className="ghost small" onClick={() => end(current.id)} title="Finish the current turn, then close the session">
              End session
            </button>
          )}
          <button className="icon" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        <div className="chat-body">
          <nav className="chat-side">
            {people.map((p, i) => {
              const sessions = sessionsOf(p.agent);
              const live = sessions.find(isLive);
              const selected = p.agent === agent;
              const pill = live ? statusOf(live) : null;
              return (
                <div key={p.agent ?? "__main"}>
                  {i === 0 && <h4>Team</h4>}
                  {i === 1 && <h4>Direct messages</h4>}
                  <button
                    className={`person-row ${selected ? "on" : ""}`}
                    onClick={() => select(p.agent, live?.id ?? null)}
                  >
                    <Avatar name={p.agent ?? MAIN_AVATAR.name} color={p.color} size={32} />
                    <span className="person-text">
                      <b>{nameOf(p.agent)}</b>
                      <small className="clamp1">{pill ? `${pill.label} · ${live!.title}` : sessions.length ? `${sessions.length} ${sessions.length === 1 ? "conversation" : "conversations"}` : p.hint || "Start a session"}</small>
                    </span>
                    {pill && <i className={`side-dot ${pill.cls}`} />}
                  </button>
                  {selected && !past && (
                    <div className="session-list">
                      <button className={`session-row new ${taskId === null ? "on" : ""}`} onClick={() => select(p.agent, null)}>
                        ＋ New chat
                      </button>
                      {sessions.map((s) => {
                        const sp = statusOf(s);
                        return (
                          <div key={s.id} className={`session-row ${s.id === taskId ? "on" : ""}`} onClick={() => select(p.agent, s.id)}>
                            <i className={`side-dot ${sp.cls}`} title={sp.label} />
                            <span className="clamp1">{s.title}</span>
                            {!s.session && (
                              <span className="row-tag" title="A one-off task from the New task box. Send it a message to continue it as a chat.">
                                task
                              </span>
                            )}
                            <small>{timeAgo(s.endedAt ?? s.startedAt)}</small>
                            <span className="session-actions">
                              {isLive(s) && (
                                <button
                                  title="End this session"
                                  aria-label="End this session"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    end(s.id);
                                  }}
                                >
                                  ■
                                </button>
                              )}
                              <button
                                title="Delete this session"
                                aria-label="Delete this session"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  remove(s);
                                }}
                              >
                                ×
                              </button>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}

            <button
              className="accordion-head"
              aria-expanded={historyOpen}
              onClick={toggleHistory}
              title="Past conversations in this repo from Claude Code itself: VS Code, the terminal, and other tools"
            >
              <span className="acc-chev" aria-hidden />
              Claude Code history
              {history && history.length > 0 && <span className="acc-count">{history.length}</span>}
            </button>
            {historyOpen && (
              <div className="history-list">
                {history === null && <div className="side-empty">Reading…</div>}
                {history?.length === 0 && <div className="side-empty">No other conversations in this repo</div>}
                {groups.map(([source, list]) => {
                  // Agent Deck's leftovers start closed; a group holding the open conversation stays open.
                  const open = groupOpen[source] ?? (source !== "Agent Deck" || list.some((x) => x.id === pastId));
                  const shown = groupAll[source] ? list : list.slice(0, 8);
                  return (
                    <div key={source} className="history-group">
                      <button
                        className="group-head"
                        aria-expanded={open}
                        onClick={() => setGroupOpen((g) => ({ ...g, [source]: !open }))}
                        title={source === "Agent Deck" ? "Agent Deck runs that aren't in its task list any more (deleted or cleared)" : undefined}
                      >
                        <span className="acc-chev" aria-hidden />
                        {source}
                        <span className="acc-count">{list.length}</span>
                      </button>
                      {open && (
                        <>
                          {shown.map((x) => (
                            <button
                              key={x.id}
                              className={`session-row past ${x.id === pastId ? "on" : ""}`}
                              onClick={() => setPastId(x.id)}
                              title={`${x.title}\n${x.source}${x.agent ? ` · as @${x.agent}` : ""} · ${x.prompts} ${x.prompts === 1 ? "message" : "messages"}`}
                            >
                              <span className="clamp1">{x.title}</span>
                              <small>
                                {x.agent ? `@${x.agent} · ` : ""}
                                {timeAgo(x.updatedAt)} · {x.prompts} {x.prompts === 1 ? "message" : "messages"}
                              </small>
                            </button>
                          ))}
                          {list.length > 8 && (
                            <button className="session-row new" onClick={() => setGroupAll((g) => ({ ...g, [source]: !g[source] }))}>
                              {groupAll[source] ? "Show fewer" : `Show all ${list.length}`}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </nav>

          {pastId ? (
            <PastConversation
              key={pastId}
              repo={repo}
              id={pastId}
              agents={agents}
              onContinued={(t) => {
                setPastId(null);
                setHistoryKey((k) => k + 1); // it's an Agent Deck chat now, so it leaves the history list
                onStarted(t);
                onSelect(t.agent, t.id);
              }}
            />
          ) : (
          <Conversation
            key={`${agent ?? ""}:${taskId ?? "new"}`}
            repo={repo}
            agent={agent}
            taskId={taskId}
            agents={agents}
            onStarted={onStarted}
            onSelect={select}
            onLive={setLive}
          />
          )}
        </div>
        {err && <p className="hint error chat-err">{err}</p>}
      </div>
    </div>
  );
}
