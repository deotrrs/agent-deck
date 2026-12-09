"use client";

import { useEffect, useRef, useState } from "react";
import Avatar from "./Avatar";
import { AttachStrip, useImageAttach } from "./ImageAttach";
import { continueList, indentList } from "./listKeys";
import RunPicks from "./RunPicks";
import { useSlashMenu } from "./SlashMenu";
import { modelLabel, useModels } from "./useModels";
import { api, timeAgo } from "./api";
import { PERMISSION_MODES, type AgentDef, type Effort, type ModelChoice, type PermissionMode, type RepoSummary, type TaskSummary } from "@/lib/types";

interface Props {
  repo: string;
  summary: RepoSummary;
  tasks: TaskSummary[];
  working: number;
  draft: { text: string; agent: string | null; n: number } | null;
  onStarted: (t: TaskSummary) => void;
  onOpenTask: (id: string) => void;
  onAsk: (agent: string | null) => void;
  onChatStarted: (t: TaskSummary) => void; // a session started from the New task box with @agent
  onAddAgent: () => void;
  onChanged: () => void;
}

const MODES = PERMISSION_MODES;

function statusFor(agent: string | null, tasks: TaskSummary[]) {
  const mine = tasks.filter((t) =>
    agent === null ? t.agent === null : t.agent === agent || t.activeAgents.includes(agent)
  );
  const running = mine.find((t) => t.status === "running" && (agent === null || t.activeAgents.includes(agent) || t.agent === agent));
  const waiting = mine.find((t) => t.status === "waiting" && t.agent === agent);
  return { running, waiting, latest: mine[0] };
}

const ACTIVITY_LABEL: Record<string, string> = { done: "Finished", waiting: "Your turn" };

function AgentCard({
  name,
  subtitle,
  model,
  tools,
  color,
  tasks,
  agent,
  selected,
  onSelect,
  onOpenTask,
  onAsk,
}: {
  name: string;
  subtitle: string;
  model: string;
  tools: string;
  color?: string;
  tasks: TaskSummary[];
  agent: string | null;
  selected: boolean;
  onSelect: () => void;
  onOpenTask: (id: string) => void;
  onAsk: () => void;
}) {
  const { running, waiting, latest } = statusFor(agent, tasks);
  const task = running ?? waiting ?? latest;
  let pill = { cls: "idle", text: "Idle" };
  if (running?.approvals?.length) pill = { cls: "waiting", text: "Needs you" };
  else if (running) pill = { cls: "working", text: "Working" };
  else if (waiting) pill = { cls: "waiting", text: "Your turn" };
  else if (latest?.status === "error") pill = { cls: "error", text: "Needs a look" };
  else if (latest && latest.status === "done" && latest.endedAt && Date.now() - latest.endedAt < 30 * 60_000)
    pill = { cls: "done", text: "Done" };

  return (
    <div
      className={`card agent-card ${running ? "is-working" : ""} ${selected ? "is-selected" : ""}`}
      onClick={onSelect}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => e.key === "Enter" && onSelect()}
    >
      <div className="agent-head">
        <Avatar name={name} color={color} />
        <div className="agent-id">
          <h3>{name}</h3>
          <p className="clamp2">{subtitle}</p>
        </div>
        <span className={`status ${pill.cls}`}>
          <i />
          {pill.text}
        </span>
      </div>
      {task && <div className="task-title clamp1">{task.title}</div>}
      <button
        className={`activity ${running ? "live" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          if (task) onOpenTask(task.id);
        }}
        disabled={!task}
        title={task ? "Open in console" : undefined}
      >
        {running ? running.lastActivity : task ? `${ACTIVITY_LABEL[task.status] ?? task.status} · ${timeAgo(task.endedAt ?? task.startedAt)}` : "Ready when you are."}
      </button>
      <div className="agent-foot">
        <span>
          {model} · {tools}
        </span>
        <button
          className="ghost small ask"
          onClick={(e) => {
            e.stopPropagation();
            onAsk();
          }}
          title={waiting || running?.session ? "Open the live session" : "Start a chat that stays open between messages"}
        >
          Ask
        </button>
      </div>
    </div>
  );
}

// "@name" at the very start, then the message (which may be empty).
const MENTION = /^@([A-Za-z0-9_-]+)(?:\s+([\s\S]*))?$/;

export default function Overview({ repo, summary, tasks, working, draft, onStarted, onOpenTask, onAsk, onChatStarted, onAddAgent, onChanged }: Props) {
  // Sessions waiting for your next message or for an approval.
  const yourTurn = tasks.filter((t) => t.status === "waiting" || t.approvals?.length).length;
  const [prompt, setPrompt] = useState("");
  const [agent, setAgent] = useState<string | null>(null);
  const [starterLocal, setStarterLocal] = useState(false);
  const [mode, setMode] = useState<PermissionMode>("acceptEdits");
  const [model, setModel] = useState<ModelChoice | "">("");
  const [effort, setEffort] = useState<Effort | "">("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [cmdMode, setCmdMode] = useState(false);
  const [cmd, setCmd] = useState("");
  const [args, setArgs] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const attach = useImageAttach(!cmdMode);

  useEffect(() => {
    if (!draft) return;
    setCmdMode(false);
    setPrompt(draft.text);
    setAgent(draft.agent);
    box.current?.focus();
  }, [draft]);

  const agents = summary.agents;
  const models = useModels(repo);
  // Enter here is a new line, so it always picks; "@dev /skill" works too, since the mention is stripped.
  const slash = useSlashMenu(repo, prompt, box, { down: true, afterMention: true, enterSends: false });
  const toolsLabel = (a: AgentDef) => (a.tools.length ? `${a.tools.length} tools` : "all tools");

  const submit = async () => {
    const text = cmdMode ? (cmd ? `/${cmd}${args.trim() ? " " + args.trim() : ""}` : "") : prompt.trim();
    const images = cmdMode ? [] : attach.urls;
    if (!text && !images.length) return;
    setErr(null);

    // "@agent message" starts a chat with that agent; "@claude message" one with the main session.
    const mention = cmdMode ? null : MENTION.exec(text);
    let chatWith: string | null | undefined; // undefined = not a chat
    let chatText = text;
    if (mention) {
      const name = mention[1];
      if (name.toLowerCase() === "claude") chatWith = null;
      else if (agents.some((a) => a.name === name)) chatWith = name;
      else {
        const known = [...agents.map((a) => `@${a.name}`), "@claude"].join(", ");
        setErr(`There's no agent called @${name} in this repo. Start with ${known}, or remove the @ to run it as a task.`);
        return;
      }
      chatText = (mention[2] ?? "").trim();
      if (!chatText && !images.length) {
        // Just the name: open the chat and let them type there.
        onAsk(chatWith);
        setPrompt("");
        return;
      }
    }

    setBusy(true);
    try {
      const t = await api<TaskSummary>("/api/tasks", {
        method: "POST",
        body: JSON.stringify(
          chatWith !== undefined
            ? { repo, prompt: chatText, images, agent: chatWith, permissionMode: mode, model, effort, session: true }
            : { repo, prompt: text, images, agent: cmdMode ? null : agent, permissionMode: mode, model, effort },
        ),
      });
      if (chatWith !== undefined) onChatStarted(t);
      else onStarted(t);
      setPrompt("");
      if (!cmdMode) attach.clear();
      setArgs("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const addStarter = async () => {
    try {
      const r = await api<{ created: string[]; gitError?: string }>("/api/agents", {
        method: "POST",
        body: JSON.stringify({ repo, starter: true, local: summary.branch != null && starterLocal }),
      });
      if (r.gitError) setErr(`Team added, but ${r.gitError}`);
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const selectedCmd = summary.commands.find((c) => c.name === cmd);
  // Who a leading "@name" will start a chat with, so the button can say so.
  const typed = cmdMode ? null : MENTION.exec(prompt.trim());
  const chatTarget = typed
    ? typed[1].toLowerCase() === "claude"
      ? "Claude"
      : agents.some((a) => a.name === typed[1])
        ? `@${typed[1]}`
        : null
    : null;
  const agentModel = !cmdMode && agent ? agents.find((a) => a.name === agent)?.model : undefined;
  const defaultModel = agentModel && agentModel !== "inherit" ? `@${agent}'s model (${modelLabel(models, agentModel)})` : "Default model";

  return (
    <div className="overview">
      {summary.chat ? (
        <section className="hero">
          <small>No project</small>
          <h1>Just chat</h1>
          <div className="meta">
            <span>Ask Claude anything. Runs in agent-deck/.data/chat with your user-level agents, skills and settings.</span>
          </div>
        </section>
      ) : (
        <section className="hero">
          <small>Your workspace</small>
          <h1>{summary.name}</h1>
          <div className="meta">
            {summary.branch && <span>⎇ {summary.branch}</span>}
            <span>{summary.changedCount} changed files</span>
            <span>{agents.length} agents</span>
            {!summary.hasClaudeMd && <span className="warn">no CLAUDE.md</span>}
          </div>
        </section>
      )}

      <section>
        <div className="section-head">
          <h2>
            Your agents <span className={`badge ${working ? "hot" : ""}`}>{working ? `${working} working` : "all idle"}</span>
            {yourTurn > 0 && <span className="badge turn">{yourTurn === 1 ? "1 needs you" : `${yourTurn} need you`}</span>}
          </h2>
          {!summary.chat && (
            <button className="ghost" onClick={onAddAgent}>
              ＋ Add an agent
            </button>
          )}
        </div>
        <div className="agent-grid">
          <AgentCard
            name="Main session"
            subtitle="Claude Code decides who does what and delegates to your agents."
            model="Default model"
            tools="all tools"
            color="purple"
            tasks={tasks}
            agent={null}
            selected={agent === null}
            onSelect={() => setAgent(null)}
            onOpenTask={onOpenTask}
            onAsk={() => onAsk(null)}
          />
          {agents.map((a) => (
            <AgentCard
              key={a.name}
              name={a.name}
              subtitle={a.description || "No description"}
              model={modelLabel(models, a.model)}
              tools={toolsLabel(a)}
              color={a.color}
              tasks={tasks}
              agent={a.name}
              selected={agent === a.name}
              onSelect={() => setAgent(a.name)}
              onOpenTask={onOpenTask}
              onAsk={() => onAsk(a.name)}
            />
          ))}
          {agents.length === 0 && !summary.chat && (
            <div className="card starter">
              <h3>No agents in this repo yet</h3>
              <p>Start with a small team: lead, dev, qa and designer. They're saved as editable files in .claude/agents.</p>
              {summary.branch != null && (
                <label className="check-row">
                  <input type="checkbox" checked={starterLocal} onChange={(e) => setStarterLocal(e.target.checked)} />
                  <span>
                    Keep out of git <em>Only on this machine: added to .git/info/exclude</em>
                  </span>
                </label>
              )}
              <button className="primary" onClick={addStarter}>
                Add starter team
              </button>
            </div>
          )}
        </div>
      </section>

      <section className="card composer">
        <div className="composer-head">
          <h2>✦ New task</h2>
          <div className="seg">
            <button className={!cmdMode ? "on" : ""} onClick={() => setCmdMode(false)}>
              ✎ Write a task
            </button>
            <button className={cmdMode ? "on" : ""} onClick={() => setCmdMode(true)} disabled={!summary.commands.length} title={!summary.commands.length ? "No commands in this repo" : undefined}>
              ⌘ Run a command
            </button>
          </div>
        </div>

        {!cmdMode ? (
          <div className={`dropzone ${attach.dragging ? "over" : ""}`} {...attach.dropProps}>
            <textarea
              ref={box}
              {...slash.inputProps}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onPaste={attach.onPaste}
              placeholder={`Describe what you want built or changed in this repository… Paste or drop images here.\nStart with ${agents[0] ? `@${agents[0].name}` : "@claude"} to chat with an agent instead.`}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
                else if (slash.onKeyDown(e)) return;
                else if (e.key === "Enter" && !e.shiftKey && continueList(e.currentTarget)) e.preventDefault();
                else if (e.key === "Tab" && !e.altKey && !e.metaKey && !e.ctrlKey && indentList(e.currentTarget, e.shiftKey)) e.preventDefault();
              }}
              rows={4}
            />
            {slash.menu}
            <AttachStrip images={attach.images} onRemove={attach.remove} />
            {attach.dragging && <div className="drop-hint">Drop images to attach</div>}
            {attach.input}
          </div>
        ) : (
          <div className="cmd-row">
            <select value={cmd} onChange={(e) => setCmd(e.target.value)}>
              <option value="">Choose a command…</option>
              {summary.commands.map((c) => (
                <option key={c.name} value={c.name}>
                  /{c.name}
                </option>
              ))}
            </select>
            <input
              value={args}
              onChange={(e) => setArgs(e.target.value)}
              placeholder={selectedCmd?.argumentHint || "Arguments (optional)"}
              onKeyDown={(e) => e.key === "Enter" && submit()}
            />
            {selectedCmd && <p className="hint">{selectedCmd.description}</p>}
          </div>
        )}

        <div className="composer-foot">
          {!cmdMode && (
            <div className="handoff">
              <span>Hand it to</span>
              <button className={`chip ${agent === null ? "on" : ""}`} onClick={() => setAgent(null)}>
                ✦ Let Claude choose
              </button>
              {agents.map((a) => (
                <button key={a.name} className={`chip ${agent === a.name ? "on" : ""}`} onClick={() => setAgent(a.name)}>
                  <Avatar name={a.name} color={a.color} size={20} />@{a.name}
                </button>
              ))}
            </div>
          )}
          <div className="run-row">
            {!cmdMode && (
              <button className="ghost" onClick={attach.pick} title="Attach images">
                ⊕ Images{attach.images.length ? ` (${attach.images.length})` : ""}
              </button>
            )}
            {/* A chat can ask you, so the modes are worded for a chat once the text starts with @agent. */}
            <RunPicks
              repo={repo}
              model={model}
              effort={effort}
              onModel={setModel}
              onEffort={setEffort}
              defaultModel={defaultModel}
              mode={mode}
              onMode={setMode}
              chatModes={!!chatTarget}
            />
            <button className="primary" onClick={submit} disabled={busy || (cmdMode ? !cmd : !prompt.trim() && !attach.images.length)}>
              {busy ? "Starting…" : chatTarget ? `Chat with ${chatTarget}` : "▶ Run"}
            </button>
          </div>
        </div>
        {mode === "bypassPermissions" && <p className="hint warn">Bypass runs every command without asking. Use only on repos you trust.</p>}
        {!cmdMode && attach.error && <p className="hint error">{attach.error}</p>}
        {err && <p className="hint error">{err}</p>}
        <p className="hint">
          {chatTarget
            ? `Opens a chat with ${chatTarget} that stays open between messages. Anything the mode doesn't allow asks you first.`
            : `⌘/Ctrl + Enter to run · start with @agent to chat instead · ${MODES.find((m) => m.id === mode)?.hint}`}
        </p>
      </section>
    </div>
  );
}
