"use client";

import { useEffect, useState } from "react";
import Avatar from "./Avatar";
import Picker, { type PickerOption } from "./Picker";
import { api } from "./api";
import { modelLabel, useModels } from "./useModels";
import type { AgentDef, AgentGit, TaskSummary } from "@/lib/types";

const GIT_LABEL: Record<AgentGit, string> = { tracked: "in git", local: "local only", ignored: "gitignored", new: "not committed" };

const EMPTY = { name: "", description: "", model: "inherit", tools: "", color: "", prompt: "" };
const COLORS = ["", "purple", "blue", "cyan", "green", "yellow", "orange", "red", "pink"];

export default function AgentsView({
  repo,
  agents,
  tasks,
  initial,
  onSaved,
  hasGit,
}: {
  hasGit: boolean;
  repo: string;
  agents: AgentDef[];
  tasks: TaskSummary[];
  initial: string | null;
  onSaved: () => void;
}) {
  const [sel, setSel] = useState<string | null>(initial ?? agents[0]?.name ?? "__new__");
  const [form, setForm] = useState(EMPTY);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const current = agents.find((a) => a.name === sel);
  // Keep the agent file out of git (.git/info/exclude). New agents in a git repo show the choice too.
  const isGit = hasGit;
  const [local, setLocal] = useState(false);

  useEffect(() => {
    if (initial) setSel(initial);
  }, [initial]);

  useEffect(() => {
    setMsg(null);
    setLocal(current?.git === "local" || current?.git === "ignored");
    if (sel === "__new__" || !current) setForm(EMPTY);
    else
      setForm({
        name: current.name,
        description: current.description,
        model: current.model,
        tools: current.tools.join(", "),
        color: current.color ?? "",
        prompt: current.prompt,
      });
  }, [sel, current]);

  const readOnly = current?.scope === "user";
  // Committed agents and ones a .gitignore already covers can't be switched here.
  const gitChoice = isGit && !readOnly && (!current || current.git === "new" || current.git === "local");
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const save = async () => {
    setMsg(null);
    try {
      const r = await api<{ name: string; git?: AgentGit; gitError?: string }>("/api/agents", {
        method: "POST",
        body: JSON.stringify({
          repo,
          ...form,
          previousName: current?.scope === "project" ? current.name : undefined,
          local: gitChoice ? local : undefined,
        }),
      });
      if (r.gitError) setMsg({ ok: false, text: `Saved .claude/agents/${r.name}.md, but ${r.gitError}` });
      else setMsg({ ok: true, text: `Saved .claude/agents/${r.name}.md${r.git === "local" ? " (only on this machine)" : ""}` });
      setSel(r.name);
      onSaved();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  };

  const runs = (name: string) => tasks.filter((t) => t.agent === name || t.activeAgents.includes(name)).length;

  // Aliases from the CLI's list, with versions ("Opus 5"). Full IDs like "claude-fable-5[1m]" are left out:
  // the CLI doesn't check an agent's model until it runs, and agent files are only known to work with aliases.
  const models = useModels(repo);
  const modelOptions: PickerOption<string>[] = [
    { id: "inherit", label: "Default (inherit)", hint: "Uses the model of the session that runs it" },
    ...models.filter((m) => !m.value.startsWith("claude-")).map((m) => ({ id: m.value, label: m.label, hint: m.detail })),
  ];
  // A value already in the agent file but not offered here (an ID, or an alias this account doesn't list) stays as is.
  if (form.model && !modelOptions.some((o) => o.id === form.model)) {
    const known = models.find((m) => m.resolved === form.model);
    modelOptions.push({ id: form.model, label: known?.label ?? form.model, hint: "As written in the agent file" });
  }

  return (
    <div className="split">
      <aside className="list card">
        <button className={`list-item new ${sel === "__new__" ? "on" : ""}`} onClick={() => setSel("__new__")}>
          ＋ New agent
        </button>
        {agents.map((a) => (
          <button key={a.name} className={`list-item ${sel === a.name ? "on" : ""}`} onClick={() => setSel(a.name)}>
            <Avatar name={a.name} color={a.color} size={32} />
            <div>
              <strong>{a.name}</strong>
              <small>
                {a.scope === "user" ? "user · " : a.git === "local" ? "local · " : ""}
                {modelLabel(models, a.model)} · {runs(a.name)} runs
              </small>
            </div>
          </button>
        ))}
      </aside>

      <section className="card editor">
        <div className="editor-head">
          <Avatar name={form.name || "new"} color={form.color} size={56} />
          <div>
            <h2>{sel === "__new__" ? "New agent" : form.name}</h2>
            <small>{current ? (current.scope === "user" ? `~/.claude/${current.file} (read-only here)` : current.file) : "Saved to .claude/agents/<name>.md"}</small>
          </div>
        </div>

        <div className="form">
          <label>
            Name
            <input value={form.name} onChange={set("name")} placeholder="e.g. reviewer" disabled={readOnly} />
          </label>
          <label>
            Description <em>Claude reads this to decide when to hand work to the agent</em>
            <textarea rows={2} value={form.description} onChange={set("description")} disabled={readOnly} placeholder="Code reviewer. Use proactively after any code change to review for bugs and style." />
          </label>
          <div className="row3">
            <label>
              Model
              <Picker
                title="Model"
                value={form.model}
                options={modelOptions}
                onChange={(model) => setForm((f) => ({ ...f, model }))}
                disabled={readOnly}
                down
              />
            </label>
            <label>
              Color
              <select value={form.color} onChange={set("color")} disabled={readOnly}>
                {COLORS.map((c) => (
                  <option key={c} value={c}>
                    {c || "Auto"}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Tools <em>blank = all</em>
              <input value={form.tools} onChange={set("tools")} disabled={readOnly} placeholder="Read, Grep, Glob, Bash" />
            </label>
          </div>
          <label>
            System prompt
            <textarea rows={12} className="mono" value={form.prompt} onChange={set("prompt")} disabled={readOnly} placeholder="You are…" />
          </label>
          {isGit && !readOnly && (
            <label className="check-row">
              <input type="checkbox" checked={local} disabled={!gitChoice} onChange={(e) => setLocal(e.target.checked)} />
              <span>
                Keep out of git <em>{gitNote(current?.git)}</em>
              </span>
            </label>
          )}
        </div>
        <div className="editor-foot">
          {msg && <span className={msg.ok ? "ok" : "error"}>{msg.text}</span>}
          <span className="grow" />
          {!readOnly && (
            <button className="primary" onClick={save} disabled={!form.name.trim() || !form.description.trim()}>
              Save agent
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

function gitNote(git: AgentGit | undefined) {
  if (git === "tracked") return "Already committed. Remove it from git (git rm --cached) to keep it local.";
  if (git === "ignored") return "The repo's .gitignore already leaves it out.";
  return "Only on this machine: added to .git/info/exclude, never to .gitignore" + (git ? ` · now ${GIT_LABEL[git]}` : "");
}
