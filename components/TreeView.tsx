"use client";

// Tree page: every project, grouped by its projects folder, with its agents and each agent's sessions under them.
// Agent Deck's own tasks come from the polled task list; Claude Code history is read when a project is expanded or
// focused. Two views of the same data: a hub-and-spoke diagram (the default) and the indented list.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
const LS_VIEW = "agent-deck:tree-view";
const LS_FOCUS = "agent-deck:tree-focus";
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

/* ---------- diagram ---------- */

// The overview is hub and spoke: a projects folder in the middle, its projects on ellipses (orbits) around it. A focused
// project or agent reads top to bottom. Node sizes are fixed in CSS, so positions are computed here and nothing is
// measured after render.

type Box = { w: number; h: number };
const SIZE = {
  root: { w: 124, h: 124 },
  project: { w: 168, h: 100 },
  agent: { w: 108, h: 108 },
  leaf: { w: 168, h: 64 },
  more: { w: 112, h: 34 },
} satisfies Record<string, Box>;
const DG_SHOWN = 3; // sessions per agent under a project; the rest are one "+N more" node
const MAX_RY = 320; // an orbit grows to this, then a new orbit starts outside it

// Orbits are ellipses rx = aspect·ry. With points at even parametric angles t, neighbours are about rx·dt apart at the
// top and bottom (where boxes sit side by side) and ry·dt at the sides (where they stack), so the aspect that fits a
// box best is its width over its height.
type Ring = { rx: number; ry: number };
/** The ry an orbit needs for each radian between nodes of size b. */
const reach = (b: Box, aspect: number) => Math.max((b.w + 16) / aspect, b.h + 16);
const onRing = (r: Ring, t: number) => ({ x: r.rx * Math.cos(t), y: r.ry * Math.sin(t) });

/** n points on orbits around 0,0, newest first from the top, clockwise. Returns the points and the orbits used. */
function orbit(n: number, b: Box, minRy: number, aspect = 2) {
  const per = reach(b, aspect) / (2 * Math.PI);
  const pts: { x: number; y: number; ring: number }[] = [];
  const rings: Ring[] = [];
  let ry = Math.max(minRy, Math.min(MAX_RY, n * per));
  let left = n;
  while (left > 0) {
    const k = Math.min(left, Math.max(1, Math.floor(ry / per)));
    const ring = { rx: aspect * ry, ry };
    // Two nodes go left and right of the hub; outer orbits are turned so their nodes sit between the inner ones.
    const start = k === 2 && !rings.length ? Math.PI : -Math.PI / 2 + (rings.length % 2 ? Math.PI / k : 0);
    for (let i = 0; i < k; i++) pts.push({ ...onRing(ring, start + (2 * Math.PI * i) / k), ring: rings.length });
    rings.push(ring);
    left -= k;
    ry += b.h + 72;
  }
  return { pts, rings };
}

interface PlotNode {
  key: string;
  x: number;
  y: number;
  size: Box;
  el: ReactNode;
}
interface PlotLine {
  key: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Draws positioned nodes over their lines and orbits, in a canvas just big enough for them. */
function Plot({ nodes, lines, rings }: { nodes: PlotNode[]; lines: PlotLine[]; rings: Ring[] }) {
  const scroller = useRef<HTMLDivElement>(null);
  const pad = 16;
  let minX = 0,
    maxX = 0,
    minY = 0,
    maxY = 0;
  for (const n of nodes) {
    minX = Math.min(minX, n.x - n.size.w / 2);
    maxX = Math.max(maxX, n.x + n.size.w / 2);
    minY = Math.min(minY, n.y - n.size.h / 2);
    maxY = Math.max(maxY, n.y + n.size.h / 2);
  }
  const ox = pad - minX;
  const oy = pad - minY;
  const w = maxX - minX + pad * 2;
  const h = maxY - minY + pad * 2;
  // Wider than the card: start scrolled to the hub.
  useEffect(() => {
    const el = scroller.current;
    if (el && el.scrollWidth > el.clientWidth) el.scrollLeft = ox - el.clientWidth / 2;
  }, [ox]);
  return (
    <div className="dg-scroll" ref={scroller}>
      <div className="dg-canvas" style={{ width: w, height: h }}>
        <svg className="dg-edges" width={w} height={h} aria-hidden>
          <g transform={`translate(${ox} ${oy})`}>
            {rings.map((r, i) => (
              <ellipse key={i} className="dg-orbit" cx={0} cy={0} rx={r.rx} ry={r.ry} />
            ))}
            {lines.map((l) => (
              <line key={l.key} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />
            ))}
          </g>
        </svg>
        {nodes.map((n) => (
          <div key={n.key} className="dg-at" style={{ left: n.x + ox, top: n.y + oy, width: n.size.w, height: n.size.h }}>
            {n.el}
          </div>
        ))}
      </div>
    </div>
  );
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const leafKey = (l: Leaf) => (l.kind === "task" ? l.t.id : l.s.id);

/** A session as a box (row: false) or as a one-line row in a list. */
function LeafNode({
  l,
  repo,
  row,
  onOpenTask,
  onOpenPast,
}: {
  l: Leaf;
  repo: string;
  row?: boolean;
  onOpenTask: Props["onOpenTask"];
  onOpenPast: Props["onOpenPast"];
}) {
  if (l.kind === "task") {
    const st = statusOf(l.t);
    return (
      <button className={`dg-leaf ${st.cls}${row ? " row" : ""}`} onClick={() => onOpenTask(l.t)} title={`${l.t.title}\n${st.label}`}>
        <b>{l.t.title}</b>
        <small>
          <i className={`side-dot ${st.cls}`} />
          {st.label} · {timeAgo(l.at)}
          {!l.t.session && <span className="row-tag">task</span>}
        </small>
      </button>
    );
  }
  return (
    <button
      className={`dg-leaf past${row ? " row" : ""}`}
      onClick={() => onOpenPast(repo, l.s.id, l.s.agent)}
      title={`${l.s.title}\n${l.s.source} · ${plural(l.s.prompts, "message")}`}
    >
      <b>{l.s.title}</b>
      <small>
        <i className="side-dot" />
        {timeAgo(l.at)}
        <span className="row-tag">{l.s.source}</span>
      </small>
    </button>
  );
}

export default function TreeView({ tasks, currentRepo, onOpenProject, onOpenAgent, onOpenTask, onOpenPast }: Props) {
  const [data, setData] = useState<{ roots: RootInfo[]; projects: TreeProject[]; userAgents: TreeAgent[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(() => readLS(LS_ALL) === "1");
  const [view, setView] = useState<"diagram" | "list">(() => (readLS(LS_VIEW) === "list" ? "list" : "diagram"));
  // Diagram focus: a project in the middle (agent undefined), or one agent of it with all its sessions around it.
  const [focus, setFocusState] = useState<{ repo: string; agent?: string | null } | null>(() => {
    try {
      return JSON.parse(readLS(LS_FOCUS) ?? "null");
    } catch {
      return null;
    }
  });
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

  // Read the history of expanded projects (and, in the diagram, the focused one and Just chat), once each.
  useEffect(() => {
    if (!open || !data) return;
    const want = new Set(open);
    if (view === "diagram") {
      want.add(CHAT_REPO);
      if (focus) want.add(focus.repo);
    }
    for (const id of want) {
      if (id in history || !data.projects.some((p) => p.id === id && p.hasHistory)) continue;
      setHistory((h) => ({ ...h, [id]: null }));
      api<{ sessions: PastSession[] }>(`/api/history?${q(id)}`)
        .then((d) => setHistory((h) => ({ ...h, [id]: d.sessions })))
        .catch(() => setHistory((h) => ({ ...h, [id]: [] })));
    }
  }, [open, data, history, view, focus]);

  const setFocus = (f: { repo: string; agent?: string | null } | null) => {
    setFocusState(f);
    writeLS(LS_FOCUS, JSON.stringify(f));
  };

  // Escape steps out of the diagram focus, one level at a time.
  useEffect(() => {
    if (view !== "diagram" || !focus) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".chat-backdrop")) return;
      setFocus(focus.agent !== undefined ? { repo: focus.repo } : null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, focus]);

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

  const modelOf = (p: TreeProject) => {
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
    const counts = past === undefined && p.hasHistory ? `${repoTasks.length}+ sessions` : plural(sessionCount, "session");
    return { repoTasks, past, isOpen, live, names, infoOf, leavesOf, sessionCount, agentCount, counts };
  };

  const renderProject = (p: TreeProject) => {
    const { repoTasks, past, isOpen, live, names, infoOf, leavesOf, sessionCount, agentCount } = modelOf(p);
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

  /* ----- diagram ----- */

  const projectNode = (p: TreeProject, hub: boolean) => {
    const { live, agentCount, counts } = modelOf(p);
    return (
      <div className={`dg-node project${hub ? " hub" : ""}${p.id === currentRepo ? " is-current" : ""}`}>
        <button
          className="dg-main"
          onClick={() => (hub ? onOpenProject(p.id) : setFocus({ repo: p.id }))}
          title={hub ? "Go to this project's overview" : "Show its agents and sessions"}
        >
          <span className={`repo-dot ${p.id === CHAT_REPO ? "chat" : ""}`}>{p.name[0]?.toUpperCase()}</span>
          <b className="clamp1">{p.name}</b>
          <small>
            {p.id !== CHAT_REPO && `${plural(agentCount, "agent")} · `}
            {counts}
          </small>
        </button>
        {live && <i className={`side-dot ${live.cls}`} title={live.label} />}
        {!hub && (
          <button className="dg-open" onClick={() => onOpenProject(p.id)} title="Go to this project's overview">
            Open
          </button>
        )}
      </div>
    );
  };

  const agentNode = (p: TreeProject, n: string | null, leaves: Leaf[], hub: boolean) => {
    const info = n ? modelOf(p).infoOf(n) : undefined;
    const alive = liveStatus(leaves.flatMap((l) => (l.kind === "task" ? [l.t] : [])));
    return (
      <button
        className={`dg-node agent${hub ? " hub" : ""}`}
        onClick={() => onOpenAgent(p.id, n)}
        title={n ? `Chat with @${n}${info?.description ? `\n${info.description}` : ""}` : "Chat with Claude"}
      >
        <Avatar name={n ?? MAIN.name} color={n ? info?.color : MAIN.color} size={hub ? 34 : 30} />
        <b>{n ? `@${n}` : MAIN.name}</b>
        <small>{leaves.length ? plural(leaves.length, "session") : "No sessions yet"}</small>
        {alive && <i className={`side-dot ${alive.cls}`} title={alive.label} />}
      </button>
    );
  };

  // A projects folder: the folder in the middle, its projects around it. Clicking a project focuses it.
  const folderPlot = (g: (typeof groups)[number], list: TreeProject[]) => {
    const { pts, rings } = orbit(list.length, SIZE.project, 140);
    return (
      <Plot
        rings={rings}
        lines={pts.filter((pt) => pt.ring === 0).map((pt, i) => ({ key: list[i].id, x1: 0, y1: 0, x2: pt.x, y2: pt.y }))}
        nodes={[
          {
            key: "hub",
            x: 0,
            y: 0,
            size: SIZE.root,
            el: (
              <div className="dg-node root hub">
                <b>{g.label}</b>
                <small>{plural(list.length, "project")}</small>
              </div>
            ),
          },
          ...list.map((p, i) => ({ key: p.id, x: pts[i].x, y: pts[i].y, size: SIZE.project, el: projectNode(p, false) })),
        ]}
      />
    );
  };

  // A project, top to bottom: the project, its agents in a row joined by a bus line, and each agent's latest sessions
  // stacked in a column under it. An agent with more than DG_SHOWN gets a "+N more" node that focuses it.
  const projectPlot = (p: TreeProject) => {
    const { names, leavesOf } = modelOf(p);
    const colW = SIZE.leaf.w + 28;
    const busY = SIZE.project.h / 2 + 34;
    const agentY = busY + 34 + SIZE.agent.h / 2;
    const firstLeafY = agentY + SIZE.agent.h / 2 + 30 + SIZE.leaf.h / 2;
    const xs = names.map((_, i) => (i - (names.length - 1) / 2) * colW);
    const nodes: PlotNode[] = [{ key: "hub", x: 0, y: 0, size: SIZE.project, el: projectNode(p, true) }];
    const lines: PlotLine[] = [
      { key: "stem", x1: 0, y1: 0, x2: 0, y2: busY },
      { key: "bus", x1: xs[0], y1: busY, x2: xs[xs.length - 1], y2: busY },
    ];
    names.forEach((n, i) => {
      const key = n ?? "__main";
      const x = xs[i];
      const leaves = leavesOf(n);
      const shown = leaves.slice(0, DG_SHOWN);
      nodes.push({ key, x, y: agentY, size: SIZE.agent, el: agentNode(p, n, leaves, false) });
      lines.push({ key, x1: x, y1: busY, x2: x, y2: agentY });
      let y = agentY; // centre of the last node in the column
      shown.forEach((l, j) => {
        y = firstLeafY + j * (SIZE.leaf.h + 12);
        nodes.push({ key: `${key}/${leafKey(l)}`, x, y, size: SIZE.leaf, el: <LeafNode l={l} repo={p.id} onOpenTask={onOpenTask} onOpenPast={onOpenPast} /> });
      });
      if (leaves.length > DG_SHOWN) {
        y += (SIZE.leaf.h + SIZE.more.h) / 2 + 12;
        nodes.push({
          key: `${key}/more`,
          x,
          y,
          size: SIZE.more,
          el: (
            <button className="dg-more" onClick={() => setFocus({ repo: p.id, agent: n })} title="Show all of this agent's sessions">
              +{leaves.length - DG_SHOWN} more
            </button>
          ),
        });
      }
      // One spine down the column; the boxes sit on it.
      if (shown.length) lines.push({ key: `${key}/spine`, x1: x, y1: agentY, x2: x, y2: y });
    });
    return <Plot nodes={nodes} lines={lines} rings={[]} />;
  };

  // An agent: the agent, then all its sessions as a list under it, newest first, on one rail like the List view.
  const agentPlot = (p: TreeProject, n: string | null) => {
    const leaves = modelOf(p).leavesOf(n);
    return (
      <div className="dg-list">
        <div className="dg-list-head" style={{ width: SIZE.agent.w, height: SIZE.agent.h }}>
          {agentNode(p, n, leaves, true)}
        </div>
        {leaves.length > 0 && (
          <ul className="dg-rows">
            {leaves.map((l) => (
              <li key={leafKey(l)}>
                <LeafNode l={l} repo={p.id} row onOpenTask={onOpenTask} onOpenPast={onOpenPast} />
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  const focused = view === "diagram" && focus ? data.projects.find((p) => p.id === focus.repo) : undefined;

  const renderFocus = (p: TreeProject, agent: string | null | undefined) => {
    const past = history[p.id];
    return (
      <>
        <nav className="dg-crumbs" aria-label="Diagram">
          <button onClick={() => setFocus(null)}>All projects</button>
          <span aria-hidden>›</span>
          {agent === undefined ? <b>{p.name}</b> : <button onClick={() => setFocus({ repo: p.id })}>{p.name}</button>}
          {agent !== undefined && (
            <>
              <span aria-hidden>›</span>
              <b>{agent ? `@${agent}` : MAIN.name}</b>
            </>
          )}
          <small>Esc to go back</small>
        </nav>
        <section className="card tree-group">
          {past === null && <p className="tree-note">Reading Claude Code history…</p>}
          {agent === undefined ? projectPlot(p) : agentPlot(p, agent)}
        </section>
      </>
    );
  };

  return (
    <div className="tree-page">
      <div className="section-head">
        <h2>Projects, agents and sessions</h2>
        <div className="tree-controls">
          <div className="seg" role="group" aria-label="View">
            {(["diagram", "list"] as const).map((v) => (
              <button
                key={v}
                className={view === v ? "on" : undefined}
                aria-pressed={view === v}
                onClick={() => {
                  setView(v);
                  writeLS(LS_VIEW, v);
                }}
              >
                {v === "diagram" ? "Diagram" : "List"}
              </button>
            ))}
          </div>
          {!focused && (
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
          )}
        </div>
      </div>
      {focused && renderFocus(focused, focus?.agent)}
      {!focused &&
        groups.map((g) => {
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
              {!list.length ? (
                <p className="tree-note">No agents or sessions here yet</p>
              ) : view === "list" ? (
                <ul className="tree">{list.map(renderProject)}</ul>
              ) : g.key === CHAT_REPO ? (
                projectPlot(list[0])
              ) : (
                folderPlot(g, list)
              )}
            </section>
          );
        })}
    </div>
  );
}
