"use client";

// Tree page: every project, grouped by its projects folder, with its agents and each agent's sessions under them.
// Agent Deck's own tasks come from the polled task list; Claude Code history is read when a project is expanded.

import { useEffect, useMemo, useState } from "react";
import Avatar from "./Avatar";
import { api, q, timeAgo } from "./api";
import { statusOf } from "./SessionParts";
import { CHAT_REPO, type PastSession, type RootInfo, type TaskSummary, type TreeAgent, type TreeProject } from "@/lib/types";

interface Props {
  tasks: TaskSummary[]; // every repo's tasks
  currentRepo: string | null;
  onOpenProject: (repo: string) => void;
  onOpenAgent: (repo: string, agent: string | null) => void;
  onOpenTask: (t: TaskSummary) => void;
  onOpenPast: (repo: string, sessionId: string, agent: string | null) => void;
}

const LS_OPEN = "agent-deck:tree-open";
const LS_ALL = "agent-deck:tree-all";
const SHOWN = 5;
const MAIN = { name: "Main session", color: "purple" };

function readLS(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLS(key: string, v: string) {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* ignore */
  }
}

const isLive = (t: TaskSummary) => t.status === "running" || t.status === "waiting" || !!t.approvals?.length;

/** The most urgent status among some tasks, for a project or agent pill. */
function liveStatus(ts: TaskSummary[]) {
  const pick = ts.find((t) => t.approvals?.length) ?? ts.find((t) => t.status === "running") ?? ts.find((t) => t.status === "waiting");
  return pick ? statusOf(pick) : null;
}

type Leaf = { kind: "task"; t: TaskSummary; at: number } | { kind: "past"; s: PastSession; at: number };

function AgentNode({
  repo,
  agent,
  info,
  leaves,
  history,
  onOpenAgent,
  onOpenTask,
  onOpenPast,
}: {
  repo: string;
  agent: string | null;
  info?: TreeAgent;
  leaves: Leaf[];
  history: PastSession[] | null | undefined;
  onOpenAgent: Props["onOpenAgent"];
  onOpenTask: Props["onOpenTask"];
  onOpenPast: Props["onOpenPast"];
}) {
  const [all, setAll] = useState(false);
  const shown = all ? leaves : leaves.slice(0, SHOWN);
  const live = liveStatus(leaves.flatMap((l) => (l.kind === "task" ? [l.t] : [])));
  return (
    <li>
      <button
        className="tree-node agent"
        onClick={() => onOpenAgent(repo, agent)}
        title={agent ? `Chat with @${agent}${info?.description ? `\n${info.description}` : ""}` : "Chat with Claude"}
      >
        <Avatar name={agent ?? MAIN.name} color={agent ? info?.color : MAIN.color} size={22} />
        <b>{agent ? `@${agent}` : MAIN.name}</b>
        {leaves.length > 0 ? <span className="acc-count">{leaves.length}</span> : <small>{history === undefined || history ? "No sessions yet" : ""}</small>}
        {live && <i className={`side-dot ${live.cls}`} title={live.label} />}
      </button>
      {leaves.length > 0 && (
        <ul>
          {shown.map((l) =>
            l.kind === "task" ? (
              <li key={l.t.id}>
                <button className="tree-node leaf" onClick={() => onOpenTask(l.t)} title={l.t.title}>
                  <i className={`side-dot ${statusOf(l.t).cls}`} title={statusOf(l.t).label} />
                  <span className="clamp1">{l.t.title}</span>
                  {!l.t.session && <span className="row-tag">task</span>}
                  <small>{timeAgo(l.at)}</small>
                </button>
              </li>
            ) : (
              <li key={l.s.id}>
                <button
                  className="tree-node leaf past"
                  onClick={() => onOpenPast(repo, l.s.id, l.s.agent)}
                  title={`${l.s.title}\n${l.s.source} · ${l.s.prompts} ${l.s.prompts === 1 ? "message" : "messages"}`}
                >
                  <i className="side-dot" />
                  <span className="clamp1">{l.s.title}</span>
                  <span className="row-tag">{l.s.source}</span>
                  <small>{timeAgo(l.at)}</small>
                </button>
              </li>
            ),
          )}
          {leaves.length > SHOWN && (
            <li>
              <button className="tree-node leaf more" onClick={() => setAll((v) => !v)}>
                {all ? "Show fewer" : `Show all ${leaves.length}`}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

export default function TreeView({ tasks, currentRepo, onOpenProject, onOpenAgent, onOpenTask, onOpenPast }: Props) {
  const [data, setData] = useState<{ roots: RootInfo[]; projects: TreeProject[]; userAgents: TreeAgent[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(() => readLS(LS_ALL) === "1");
  // Expanded projects. null until we know: saved state, else the current repo and any project with a live task.
  const [open, setOpen] = useState<Set<string> | null>(null);
  // Claude Code history per repo: undefined = not asked, null = reading.
  const [history, setHistory] = useState<Record<string, PastSession[] | null>>({});

  useEffect(() => {
    api<{ roots: RootInfo[]; projects: TreeProject[]; userAgents: TreeAgent[] }>("/api/tree")
      .then(setData)
      .catch((e) => setErr(e.message));
  }, []);

  useEffect(() => {
    if (open) return;
    const saved = readLS(LS_OPEN);
    if (saved) {
      try {
        return setOpen(new Set(JSON.parse(saved) as string[]));
      } catch {
        /* fall through */
      }
    }
    const start = new Set(tasks.filter(isLive).map((t) => t.repo));
    if (currentRepo) start.add(currentRepo);
    setOpen(start);
  }, [open, tasks, currentRepo]);

  // Read the history of expanded projects, once each.
  useEffect(() => {
    if (!open || !data) return;
    for (const id of open) {
      if (id in history || !data.projects.some((p) => p.id === id && p.hasHistory)) continue;
      setHistory((h) => ({ ...h, [id]: null }));
      api<{ sessions: PastSession[] }>(`/api/history?${q(id)}`)
        .then((d) => setHistory((h) => ({ ...h, [id]: d.sessions })))
        .catch(() => setHistory((h) => ({ ...h, [id]: [] })));
    }
  }, [open, data, history]);

  const toggle = (id: string) =>
    setOpen((o) => {
      const next = new Set(o ?? []);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeLS(LS_OPEN, JSON.stringify([...next]));
      return next;
    });

  const tasksByRepo = useMemo(() => {
    const by = new Map<string, TaskSummary[]>();
    for (const t of tasks) {
      const list = by.get(t.repo);
      if (list) list.push(t);
      else by.set(t.repo, [t]);
    }
    return by;
  }, [tasks]);

  if (err) return <div className="banner error">{err}</div>;
  if (!data || !open) return <div className="loading">Reading your projects…</div>;

  const active = (p: TreeProject) => p.agents.length > 0 || p.hasHistory || tasksByRepo.has(p.id);
  const groups: { key: string; label: string; path?: string; projects: TreeProject[] }[] = [
    { key: CHAT_REPO, label: "Just chat", path: "No project", projects: data.projects.filter((p) => p.id === CHAT_REPO) },
    ...data.roots.map((r) => ({ key: r.label, label: r.label, path: r.path, projects: data.projects.filter((p) => p.id !== CHAT_REPO && p.root === r.label) })),
  ];

  const renderProject = (p: TreeProject) => {
    const repoTasks = tasksByRepo.get(p.id) ?? [];
    const past = history[p.id];
    const isOpen = open.has(p.id);
    const live = liveStatus(repoTasks);

    // Agents: main session, the repo's own, then any other agent a session ran as (user-level or removed).
    const names: (string | null)[] = [null, ...p.agents.map((a) => a.name)];
    const extra = new Set<string>();
    for (const t of repoTasks) if (t.agent && !names.includes(t.agent)) extra.add(t.agent);
    for (const s of past ?? []) if (s.agent && !names.includes(s.agent)) extra.add(s.agent);
    names.push(...[...extra].sort());
    const infoOf = (n: string) => p.agents.find((a) => a.name === n) ?? data.userAgents.find((a) => a.name === n);

    const leavesOf = (agent: string | null): Leaf[] =>
      [
        ...repoTasks.filter((t) => t.agent === agent).map((t): Leaf => ({ kind: "task", t, at: t.endedAt ?? t.startedAt })),
        ...(past ?? []).filter((s) => s.agent === agent).map((s): Leaf => ({ kind: "past", s, at: s.updatedAt })),
      ].sort((a, b) => b.at - a.at);

    const sessionCount = repoTasks.length + (past?.length ?? 0);
    const agentCount = p.agents.length;
    return (
      <li key={p.id} className={p.id === currentRepo ? "is-current" : undefined}>
        <div className="tree-project">
          <button className="tree-node project" aria-expanded={isOpen} onClick={() => toggle(p.id)}>
            <span className="acc-chev" aria-hidden />
            <span className={`repo-dot ${p.id === CHAT_REPO ? "chat" : ""}`}>{p.name[0]?.toUpperCase()}</span>
            <b className="clamp1">{p.name}</b>
            <small>
              {p.id !== CHAT_REPO && `${agentCount} ${agentCount === 1 ? "agent" : "agents"} · `}
              {past === undefined && p.hasHistory ? `${repoTasks.length}+` : sessionCount} {sessionCount === 1 ? "session" : "sessions"}
            </small>
            {live && (
              <span className={`status ${live.cls}`}>
                <i />
                {live.label}
              </span>
            )}
          </button>
          <button className="ghost small" onClick={() => onOpenProject(p.id)} title="Go to this project's overview">
            Open
          </button>
        </div>
        {isOpen && (
          <ul>
            {names.map((n) => (
              <AgentNode
                key={n ?? "__main"}
                repo={p.id}
                agent={n}
                info={n ? infoOf(n) : undefined}
                leaves={leavesOf(n)}
                history={past}
                onOpenAgent={onOpenAgent}
                onOpenTask={onOpenTask}
                onOpenPast={onOpenPast}
              />
            ))}
            {past === null && (
              <li>
                <span className="tree-note">Reading Claude Code history…</span>
              </li>
            )}
          </ul>
        )}
      </li>
    );
  };

  return (
    <div className="tree-page">
      <div className="section-head">
        <h2>Projects, agents and sessions</h2>
        <label className="tree-toggle">
          <input
            type="checkbox"
            checked={showAll}
            onChange={(e) => {
              setShowAll(e.target.checked);
              writeLS(LS_ALL, e.target.checked ? "1" : "0");
            }}
          />
          Show all projects
        </label>
      </div>
      {groups.map((g) => {
        const list = showAll ? g.projects : g.projects.filter(active);
        if (g.key === CHAT_REPO && !list.length) return null;
        return (
          <section key={g.key} className="card tree-group">
            <header className="tree-root">
              <b>{g.label}</b>
              {g.path && <small className="mono clamp1">{g.path}</small>}
              {g.key !== CHAT_REPO && (
                <span className="acc-count">
                  {g.projects.filter(active).length} of {g.projects.length} active
                </span>
              )}
            </header>
            {list.length ? <ul className="tree">{list.map(renderProject)}</ul> : <p className="tree-note">No agents or sessions here yet</p>}
          </section>
        );
      })}
    </div>
  );
}
