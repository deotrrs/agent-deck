"use client";

// The repo picker in the top bar: "Just chat" (no project) pinned first, then a searchable list grouped by
// projects folder, plus "Clone a repo" and "New folder" to add a project.

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "./api";
import { CHAT_REPO, type RepoInfo, type RootInfo } from "@/lib/types";

type AddMode = "clone" | "create";

function nameFromUrl(url: string) {
  const last = url.trim().replace(/[/\\]+$/, "").split(/[/:]/).pop() ?? "";
  return last.replace(/\.git$/, "");
}

export default function RepoMenu({
  roots,
  repos,
  repo,
  branch,
  onPick,
  onAdded,
}: {
  roots: RootInfo[];
  repos: RepoInfo[];
  repo: string | null;
  branch: string; // second line under the name
  onPick: (id: string) => void;
  onAdded: (id: string, repos: RepoInfo[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [hi, setHi] = useState(0); // highlighted row for the keyboard
  const [adding, setAdding] = useState<AddMode | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const chat = repo === CHAT_REPO;
  const current = repos.find((r) => r.id === repo);
  const multi = roots.length > 1;

  const s = query.trim().toLowerCase();
  const shown = useMemo(
    () => (s ? repos.filter((r) => r.name.toLowerCase().includes(s) || (multi && r.root.toLowerCase().includes(s))) : repos),
    [repos, s, multi],
  );
  const chatShown = !s || "just chat".includes(s) || "no project".includes(s);
  // Every row in display order, for the keyboard.
  const ids = useMemo(() => [...(chatShown ? [CHAT_REPO] : []), ...shown.map((r) => r.id)], [chatShown, shown]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setHi(repo === CHAT_REPO ? 0 : repos.findIndex((r) => r.id === repo) + 1);
    search.current?.focus();
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Keep the highlighted row in view.
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: "nearest" });
  }, [hi, open]);

  const pick = (id: string) => {
    onPick(id);
    setOpen(false);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setHi((h) => Math.min(ids.length - 1, h + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHi((h) => Math.max(0, h - 1));
    } else if (e.key === "Enter" && ids[hi]) {
      e.preventDefault();
      pick(ids[hi]);
    }
  };

  // Rows grouped by projects folder, keeping each row's index in `ids` for the keyboard.
  let i = chatShown ? 0 : -1;
  const groups = roots
    .map((root) => ({ root, items: shown.filter((r) => r.root === root.label) }))
    .filter((g) => g.items.length);

  return (
    <div className="repo-menu" ref={box}>
      <button
        type="button"
        className={`repo-picker ${open ? "on" : ""}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Repository: ${chat ? "Just chat" : current?.name ?? "none"}`}
      >
        <div className={`repo-dot ${chat ? "chat" : ""}`}>{chat ? "✦" : current?.name[0]?.toUpperCase() ?? "?"}</div>
        <div className="repo-text">
          <strong>{chat ? "Just chat" : current?.name ?? "No repo"}</strong>
          <small>
            {chat ? "no project" : (
              <>
                {multi && current ? `${current.root} · ` : ""}
                {branch}
              </>
            )}
          </small>
        </div>
        <span className="chev">▾</span>
      </button>

      {open && (
        <div className="repo-pop" onKeyDown={onKey}>
          <input
            ref={search}
            className="repo-search"
            placeholder={`Search ${repos.length} projects…`}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHi(0);
            }}
            aria-label="Search projects"
          />
          <div className="repo-list" ref={list} role="listbox" aria-label="Repository">
            {chatShown && (
              <button
                type="button"
                role="option"
                data-i={0}
                aria-selected={chat}
                className={`repo-opt repo-chat ${hi === 0 ? "hi" : ""} ${chat ? "on" : ""}`}
                onMouseMove={() => setHi(0)}
                onClick={() => pick(CHAT_REPO)}
              >
                <span className="picker-check">{chat ? "✓" : ""}</span>
                <span className="repo-opt-name">
                  <b>✦ Just chat</b>
                  <small>Talk to Claude with no project</small>
                </span>
              </button>
            )}
            {groups.map((g) => (
              <div key={g.root.label}>
                {multi && (
                  <div className="repo-group">
                    {g.root.label}
                    <span>{g.items.length}</span>
                  </div>
                )}
                {g.items.map((r) => {
                  const n = ++i;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      role="option"
                      data-i={n}
                      aria-selected={r.id === repo}
                      className={`repo-opt ${n === hi ? "hi" : ""} ${r.id === repo ? "on" : ""}`}
                      onMouseMove={() => setHi(n)}
                      onClick={() => pick(r.id)}
                    >
                      <span className="picker-check">{r.id === repo ? "✓" : ""}</span>
                      <span className="repo-opt-name clamp1">{r.name}</span>
                      {r.hasClaude && (
                        <span className="repo-tag" title="Has a .claude folder or CLAUDE.md">
                          ✦ claude
                        </span>
                      )}
                      {!r.isGit && <span className="repo-tag dim">no git</span>}
                    </button>
                  );
                })}
              </div>
            ))}
            {!ids.length && <div className="repo-none">No project matches “{query}”</div>}
          </div>
          <div className="repo-foot">
            <button type="button" className="ghost small" onClick={() => { setOpen(false); setAdding("clone"); }}>
              ⤓ Clone a repo
            </button>
            <button type="button" className="ghost small" onClick={() => { setOpen(false); setAdding("create"); }}>
              + New folder
            </button>
          </div>
        </div>
      )}

      {adding && (
        <AddProject
          mode={adding}
          roots={roots.filter((r) => r.exists)}
          onMode={setAdding}
          onClose={() => setAdding(null)}
          onAdded={(id, list) => {
            setAdding(null);
            onAdded(id, list);
          }}
        />
      )}
    </div>
  );
}

function AddProject({
  mode,
  roots,
  onMode,
  onClose,
  onAdded,
}: {
  mode: AddMode;
  roots: RootInfo[];
  onMode: (m: AddMode) => void;
  onClose: () => void;
  onAdded: (id: string, repos: RepoInfo[]) => void;
}) {
  const [root, setRoot] = useState(roots[0]?.label ?? "");
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setError(null);
    first.current?.focus();
  }, [mode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const folder = mode === "clone" ? name.trim() || nameFromUrl(url) : name.trim();
  const where = roots.find((r) => r.label === root)?.path ?? "";
  const ready = !busy && !!folder && (mode === "create" || !!url.trim());

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const body = mode === "clone" ? { action: "clone", root, url: url.trim(), name: name.trim() } : { action: "create", root, name: name.trim() };
      const d = await api<{ id: string; repos: RepoInfo[] }>("/api/repos", { method: "POST", body: JSON.stringify(body) });
      onAdded(d.id, d.repos);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  // Portal: the top bar's backdrop-filter would otherwise trap this fixed overlay inside it.
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form className="modal card form" onSubmit={submit}>
        <div className="modal-head">
          <h2>{mode === "clone" ? "Clone a repo" : "New project folder"}</h2>
          <div className="seg">
            <button type="button" className={mode === "clone" ? "on" : ""} onClick={() => onMode("clone")} disabled={busy}>
              Clone
            </button>
            <button type="button" className={mode === "create" ? "on" : ""} onClick={() => onMode("create")} disabled={busy}>
              New folder
            </button>
          </div>
        </div>

        {mode === "clone" && (
          <label>
            Repository URL
            <input
              ref={first}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://github.com/owner/repo.git or git@github.com:owner/repo.git"
              spellCheck={false}
              disabled={busy}
            />
          </label>
        )}
        <label>
          <span>
            Folder name{mode === "clone" && <em>optional, defaults to the repo name</em>}
          </span>
          <input
            ref={mode === "create" ? first : undefined}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={mode === "clone" ? nameFromUrl(url) || "my-app" : "my-app"}
            spellCheck={false}
            disabled={busy}
          />
        </label>
        {roots.length > 1 && (
          <label>
            Projects folder
            <select value={root} onChange={(e) => setRoot(e.target.value)} disabled={busy}>
              {roots.map((r) => (
                <option key={r.label} value={r.label}>
                  {r.label} — {r.path}
                </option>
              ))}
            </select>
          </label>
        )}

        <p className="modal-note mono">
          {folder ? `${where}/${folder}` : where}
          {mode === "create" ? "  ·  git init" : ""}
        </p>
        {error && <div className="banner error">{error}</div>}

        <div className="editor-foot">
          <span className="grow muted">{busy ? (mode === "clone" ? "Cloning…" : "Creating…") : ""}</span>
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!ready}>
            {mode === "clone" ? "Clone" : "Create"}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
