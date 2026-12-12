"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, q } from "@/components/api";
import Overview from "@/components/Overview";
import AgentsView from "@/components/AgentsView";
import { CommandsView, SkillsView } from "@/components/LibraryViews";
import InstructionsView from "@/components/InstructionsView";
import ChangesView from "@/components/ChangesView";
import AnalyticsView from "@/components/AnalyticsView";
import Console from "@/components/Console";
import ChatWindow from "@/components/ChatWindow";
import RepoMenu from "@/components/RepoMenu";
import MapView from "@/components/MapView";
import PlanMeter from "@/components/PlanMeter";
import ThemePicker from "@/components/ThemePicker";
import { CHAT_REPO, type RepoInfo, type RepoSummary, type RootInfo, type TaskSummary } from "@/lib/types";

type Tab = "overview" | "map" | "analytics" | "agents" | "commands" | "skills" | "instructions" | "changes";

const LS_REPO = "agent-deck:repo";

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

export default function Home() {
  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [repos, setRepos] = useState<RepoInfo[]>([]);
  const [repo, setRepo] = useState<string | null>(null);
  const [summary, setSummary] = useState<RepoSummary | null>(null);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [tab, setTab] = useState<Tab>("overview");
  const [error, setError] = useState<string | null>(null);
  const [openTasks, setOpenTasks] = useState<string[]>([]);
  const [activeTask, setActiveTask] = useState<string | null>(null);
  // The chat window: the repo it belongs to, who you're talking to and which session (null = a new chat).
  // pastId opens a Claude Code conversation from the repo's history instead.
  const [chat, setChat] = useState<{ repo: string; agent: string | null; taskId: string | null; pastId?: string } | null>(null);
  const [editAgent, setEditAgent] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ text: string; agent: string | null; n: number } | null>(null);

  // Load repos once.
  useEffect(() => {
    api<{ roots: RootInfo[]; repos: RepoInfo[] }>("/api/repos")
      .then((d) => {
        setRoots(d.roots);
        setRepos(d.repos);
        const saved = readLS(LS_REPO);
        if (saved === CHAT_REPO) return setRepo(CHAT_REPO);
        const pick = d.repos.find((r) => r.id === saved) ?? d.repos.find((r) => r.hasClaude) ?? d.repos[0];
        setRepo(pick?.id ?? CHAT_REPO);
      })
      .catch((e) => setError(e.message));
  }, []);

  const refreshSummary = useCallback(() => {
    if (!repo) return;
    api<RepoSummary>(`/api/repo?${q(repo)}`)
      .then((s) => {
        setSummary(s);
        setError(null);
      })
      .catch((e) => setError(e.message));
  }, [repo]);

  useEffect(() => {
    if (!repo) return;
    writeLS(LS_REPO, repo);
    setSummary(null);
    refreshSummary();
  }, [repo, refreshSummary]);

  // Poll tasks; poll faster while something runs or a live session is open, so cards follow along.
  const running = tasks.some((t) => t.status === "running");
  const busy = running || tasks.some((t) => t.status === "waiting");
  useEffect(() => {
    let alive = true;
    const load = () =>
      api<{ tasks: TaskSummary[] }>("/api/tasks")
        .then((d) => alive && setTasks(d.tasks))
        .catch(() => {});
    load();
    const id = setInterval(load, busy ? 1500 : 5000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [busy]);

  // Refresh repo summary (changes count etc.) while agents are working and when they finish.
  useEffect(() => {
    if (!running) {
      refreshSummary();
      return;
    }
    const id = setInterval(refreshSummary, 6000);
    return () => clearInterval(id);
  }, [running, refreshSummary]);

  const chatOnly = repo === CHAT_REPO;
  const repoTasks = useMemo(() => tasks.filter((t) => t.repo === repo), [tasks, repo]);
  const current = repos.find((r) => r.id === repo);
  const missingRoots = roots.filter((r) => !r.exists);
  const working = repoTasks.filter((t) => t.status === "running").length;

  const upsertTask = (t: TaskSummary) => setTasks((ts) => [t, ...ts.filter((x) => x.id !== t.id)]);

  const showInConsole = (id: string) => {
    setOpenTasks((o) => (o.includes(id) ? o : [...o, id]));
    setActiveTask(id);
  };
  // By default sessions open in the chat window and one-off tasks in the console.
  const openTask = (id: string) => {
    const t = tasks.find((x) => x.id === id);
    if (t?.session) setChat({ repo: t.repo, agent: t.agent, taskId: id });
    else showInConsole(id);
  };
  const closeTask = (id: string) => {
    setOpenTasks((o) => o.filter((x) => x !== id));
    setActiveTask((a) => (a === id ? null : a));
  };

  // Moving between the two views: either one can show any task or session.
  const openInConsole = (id: string) => {
    setChat(null);
    showInConsole(id);
  };
  const openInChat = (t: TaskSummary) => {
    upsertTask(t);
    closeTask(t.id);
    setRepo(t.repo); // the console can hold tasks from any repo
    setChat({ repo: t.repo, agent: t.agent, taskId: t.id });
  };

  // A task started or continued from the New task box or the console stays in the console.
  const onStarted = (t: TaskSummary) => {
    upsertTask(t);
    showInConsole(t.id);
  };

  // Ask: open the agent's chat on its newest open session, or on a new chat.
  const ask = (agent: string | null, inRepo = repo) => {
    if (!inRepo) return;
    const live = tasks.find(
      (t) => t.repo === inRepo && t.session && t.agent === agent && (t.status === "waiting" || t.status === "running"),
    );
    setRepo(inRepo);
    setChat({ repo: inRepo, agent, taskId: live?.id ?? null });
  };

  const onRemoved = (id: string) => {
    setTasks((ts) => ts.filter((x) => x.id !== id));
    closeTask(id);
  };

  // A chat belongs to the repo it was opened in: picking another repo closes it. The Map page switches the repo
  // and opens a chat in the same click, so a chat for the new repo stays.
  useEffect(() => setChat((c) => (c && c.repo !== repo ? null : c)), [repo]);
  // Leave a tab that Just chat doesn't have.
  useEffect(() => {
    if (chatOnly && (tab === "agents" || tab === "instructions" || tab === "changes")) setTab("overview");
  }, [chatOnly, tab]);

  // Just chat has no project files: no agents to edit, no CLAUDE.md, no git changes.
  const allTabs: { id: Tab; label: string; count?: number }[] = [
    { id: "overview", label: "Overview" },
    { id: "map", label: "Map" },
    { id: "analytics", label: "Analytics" },
    { id: "agents", label: "Agents", count: summary?.agents.length },
    { id: "commands", label: "Commands", count: summary?.commands.length },
    { id: "skills", label: "Skills", count: summary?.skills.length },
    { id: "instructions", label: "Instructions" },
    { id: "changes", label: "Changes", count: summary?.changedCount },
  ];
  const tabs = chatOnly ? allTabs.filter((t) => t.id === "overview" || t.id === "map" || t.id === "analytics" || t.id === "commands" || t.id === "skills") : allTabs;

  return (
    <div className={`shell ${openTasks.length ? "with-console" : ""}`}>
      <header className="topbar">
        <div className="brand">
          <div className="logo">A</div>
          <span>Agent Deck</span>
        </div>
        <nav className="tabs">
          {tabs.map((t) => (
            <button key={t.id} className={`pill ${tab === t.id ? "active" : ""}`} onClick={() => setTab(t.id)}>
              {t.label}
              {t.count ? <span className="count">{t.count}</span> : null}
            </button>
          ))}
        </nav>
        <PlanMeter running={running} />
        <ThemePicker />
        <RepoMenu
          roots={roots}
          repos={repos}
          repo={repo}
          branch={summary?.branch ?? (summary ? "not a git repo" : "…")}
          onPick={setRepo}
          onAdded={(id, list) => {
            setRepos(list);
            setRepo(id);
            setTab("overview");
          }}
        />
      </header>

      <main className="content">
        {error && <div className="banner error">{error}</div>}
        {missingRoots.length > 0 && (
          <div className="banner error">
            Folder not found: {missingRoots.map((r) => r.path).join(", ")}. Check <code>PROJECTS_ROOTS</code> in <code>.env</code>.
          </div>
        )}
        {!repos.length && !error && roots.length > 0 && (
          <div className="empty">
            <h2>No projects found</h2>
            <p>
              Agent Deck looks for git repos in {roots.map((r) => r.path).join(", ")}. Set <code>PROJECTS_ROOTS</code> in{" "}
              <code>.env</code> to change it.
            </p>
          </div>
        )}
        {/* The Map covers every repo, so it doesn't wait for the selected repo's summary. */}
        {tab === "map" && (
          <MapView
            tasks={tasks}
            currentRepo={repo}
            onOpenProject={(id) => {
              setRepo(id);
              setTab("overview");
            }}
            onOpenAgent={(id, agent) => ask(agent, id)}
            onOpenTask={(t) => {
              setRepo(t.repo);
              openTask(t.id);
            }}
            onOpenPast={(id, sessionId, agent) => {
              setRepo(id);
              setChat({ repo: id, agent, taskId: null, pastId: sessionId });
            }}
          />
        )}
        {repo && summary && tab !== "map" && (
          <>
            {tab === "overview" && (
              <Overview
                repo={repo}
                summary={summary}
                tasks={repoTasks}
                working={working}
                draft={draft}
                onStarted={onStarted}
                onOpenTask={openTask}
                onAsk={ask}
                onChatStarted={(t) => {
                  upsertTask(t);
                  setChat({ repo: t.repo, agent: t.agent, taskId: t.id });
                }}
                onAddAgent={() => {
                  setEditAgent("__new__");
                  setTab("agents");
                }}
                onChanged={refreshSummary}
              />
            )}
            {tab === "agents" && (
              <AgentsView
                repo={repo}
                agents={summary.agents}
                tasks={repoTasks}
                initial={editAgent}
                hasGit={summary.branch != null}
                onSaved={() => {
                  setEditAgent(null);
                  refreshSummary();
                }}
              />
            )}
            {tab === "commands" && (
              <CommandsView
                commands={summary.commands}
                onUse={(text) => {
                  setDraft({ text, agent: null, n: Date.now() });
                  setTab("overview");
                }}
              />
            )}
            {tab === "skills" && <SkillsView skills={summary.skills} />}
            {tab === "instructions" && <InstructionsView repo={repo} onSaved={refreshSummary} />}
            {tab === "changes" && <ChangesView repo={repo} running={running} />}
            {tab === "analytics" && <AnalyticsView tasks={repoTasks} allTasks={tasks} repo={repo} onOpenTask={openTask} />}
          </>
        )}
        {repo && !summary && !error && tab !== "map" && <div className="loading">Loading {repo}…</div>}
      </main>

      {openTasks.length > 0 && (
        <Console
          tasks={tasks}
          open={openTasks}
          active={activeTask ?? openTasks[openTasks.length - 1]}
          onSelect={setActiveTask}
          onClose={closeTask}
          onStarted={onStarted}
          onRemoved={onRemoved}
          onOpenInChat={openInChat}
        />
      )}

      {/* Only once the summary is for the chat's repo, so one repo's agents are never shown with another's chats. */}
      {chat && chat.repo === repo && summary?.id === repo && (
        <ChatWindow
          repo={chat.repo}
          agents={summary.agents}
          tasks={repoTasks}
          agent={chat.agent}
          taskId={chat.taskId}
          pastId={chat.pastId}
          onSelect={(agent, taskId) => setChat((c) => c && { repo: c.repo, agent, taskId })}
          onStarted={upsertTask}
          onRemoved={onRemoved}
          onOpenInConsole={openInConsole}
          onClose={() => setChat(null)}
        />
      )}
    </div>
  );
}
