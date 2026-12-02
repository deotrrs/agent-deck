"use client";

// Docked console for one-off tasks. Sessions (Ask) open in the chat window instead.

import { useEffect, useRef, useState } from "react";
import { api, duration, money } from "./api";
import { ApprovalCard, ColdCacheNote, EventLog, ReplyBox, UsageMeter, statusOf, useTaskStream, who } from "./SessionParts";
import { EFFORTS, type Effort, type ModelChoice, type PermissionMode, type TaskSummary } from "@/lib/types";

interface Props {
  tasks: TaskSummary[];
  open: string[];
  active: string;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onStarted: (t: TaskSummary) => void;
  onRemoved: (id: string) => void;
  onOpenInChat: (t: TaskSummary) => void; // move it to the chat window
}

function TaskPane({
  id,
  onStarted,
  onRemoved,
  onOpenInChat,
}: {
  id: string;
  onStarted: (t: TaskSummary) => void;
  onRemoved: (id: string) => void;
  onOpenInChat: (t: TaskSummary) => void;
}) {
  const task = useTaskStream(id);
  const [err, setErr] = useState<string | null>(null);
  // null = keep what the task used last time.
  const [model, setModel] = useState<ModelChoice | "" | null>(null);
  const [effort, setEffort] = useState<Effort | "" | null>(null);
  const [perm, setPerm] = useState<PermissionMode | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = log.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [task?.events.length]);

  if (!task) return <div className="console-body loading">Connecting…</div>;

  const pickedModel = model ?? task.modelChoice ?? "";
  const pickedEffort = effort ?? task.effort ?? "";
  const pickedMode = perm ?? task.permissionMode;
  const pill = statusOf(task);
  const stop = () => api(`/api/tasks/${id}`, { method: "DELETE" }).catch((e) => setErr(e.message));
  const remove = async () => {
    if (!window.confirm(`Delete "${task.title}" from Agent Deck?`)) return;
    try {
      await api(`/api/tasks/${id}?remove=1`, { method: "DELETE" });
      onRemoved(id);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const end = () => api(`/api/tasks/${id}?end=1`, { method: "DELETE" }).catch((e) => setErr(e.message));
  // A one-off task becomes a chat first: its next message then starts a live session that resumes it.
  const openInChat = async () => {
    try {
      onOpenInChat(task.session ? task : await api<TaskSummary>(`/api/tasks/${id}`, { method: "PATCH", body: JSON.stringify({ session: true }) }));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const waiting = task.session && task.status === "waiting"; // a live session, your turn
  const placeholder = !task.session
    ? "Send a follow-up to continue this conversation (starts a new run)… paste or drop images"
    : waiting
      ? `Message ${who(task.agent)}… paste or drop images`
      : `Message ${who(task.agent)} to pick the session up again…`;
  const send = async (prompt: string, images: string[]) => {
    setErr(null);
    const t = await api<TaskSummary>(`/api/tasks/${id}`, {
      method: "POST",
      body: JSON.stringify({ prompt, images, model: pickedModel, effort: pickedEffort, permissionMode: pickedMode }),
    });
    setPerm(null);
    onStarted(t);
  };

  return (
    <div className="console-body">
      <div className="console-meta">
        <span className={`status ${pill.cls}`}>
          <i />
          {pill.label}
        </span>
        <span>{task.session ? `Session · ${who(task.agent)}` : who(task.agent)}</span>
        {task.activeAgents.length > 0 && <span>active: {task.activeAgents.map((a) => "@" + a).join(", ")}</span>}
        {task.model && <span>{task.model}</span>}
        {task.effort && <span>{EFFORTS.find((e) => e.id === task.effort)?.label.toLowerCase()} effort</span>}
        <span>{task.permissionMode}</span>
        <span>{duration(task.durationMs ?? (task.status === "running" ? Date.now() - task.startedAt : undefined))}</span>
        <span>{money(task.costUsd)}</span>
        <UsageMeter t={task} />
        <span className="grow" />
        <button
          className="ghost small"
          onClick={openInChat}
          title={task.session ? "Show this session in the chat window" : "Continue this conversation as a chat: it stays open between messages and asks you before risky steps"}
        >
          Open in chat
        </button>
        {task.status === "running" ? (
          <button className="danger small" onClick={stop}>
            ■ Stop
          </button>
        ) : waiting ? (
          <button className="ghost small" onClick={end} title="Close the session; your next message picks it up again">
            End session
          </button>
        ) : (
          // A one-off task's process (or an ended session's) has already exited; nothing is left running.
          <span className="console-ended">Not running</span>
        )}
        {task.status !== "running" && (
          <button className="ghost small" onClick={remove} title="Remove this task and its images from Agent Deck">
            Delete
          </button>
        )}
      </div>
      <div
        className="log"
        ref={log}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        <EventLog task={task} />
      </div>
      {task.approvals && task.approvals.length > 0 && (
        <div className="approvals">
          {task.approvals.map((a) => (
            <ApprovalCard key={a.id} taskId={id} a={a} sessionAgent={task.direct ? task.agent : null} onError={setErr} />
          ))}
        </div>
      )}
      {task.status !== "running" && (task.sessionId || task.session) && <ColdCacheNote task={task} />}
      {task.status !== "running" && (task.sessionId || task.session) && (
        <ReplyBox
          placeholder={placeholder}
          model={pickedModel}
          effort={pickedEffort}
          onModel={setModel}
          onEffort={setEffort}
          onSend={send}
          mode={pickedMode}
          onMode={setPerm}
          chatModes={!!task.session}
          repo={task.repo}
        />
      )}
      {err && <p className="hint error">{err}</p>}
    </div>
  );
}

export default function Console({ tasks, open, active, onSelect, onClose, onStarted, onRemoved, onOpenInChat }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return (
    <section className={`console ${collapsed ? "collapsed" : ""}`}>
      <div className="console-tabs">
        {open.map((id) => {
          const t = byId.get(id);
          const dot = t?.approvals?.length ? "wait" : t?.status === "running" ? "live" : t?.status === "error" ? "bad" : "";
          return (
            <div key={id} className={`ctab ${id === active ? "on" : ""}`} onClick={() => onSelect(id)}>
              <i className={dot} />
              <span className="clamp1">{t ? `${t.agent ? "@" + t.agent + " " : ""}${t.title}` : id}</span>
              <button
                aria-label="Close"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(id);
                }}
              >
                ×
              </button>
            </div>
          );
        })}
        <span className="grow" />
        <button className="icon" onClick={() => setCollapsed((c) => !c)} aria-label={collapsed ? "Expand" : "Collapse"}>
          {collapsed ? "▴" : "▾"}
        </button>
      </div>
      {!collapsed && <TaskPane key={active} id={active} onStarted={onStarted} onRemoved={onRemoved} onOpenInChat={onOpenInChat} />}
    </section>
  );
}
