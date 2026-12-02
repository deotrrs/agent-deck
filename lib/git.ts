import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HttpError } from "./config";
import type { AgentGit, ChangedFile } from "./types";

function git(cwd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

export function isGitRepo(repoPath: string) {
  return existsSync(path.join(repoPath, ".git"));
}

export async function currentBranch(repoPath: string): Promise<string | null> {
  if (!isGitRepo(repoPath)) return null;
  const r = await git(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (r.code === 0) return r.stdout.trim();
  // New repo with no commits yet.
  const s = await git(repoPath, ["symbolic-ref", "--short", "HEAD"]);
  return s.code === 0 ? s.stdout.trim() : null;
}

export async function changedFiles(repoPath: string): Promise<ChangedFile[]> {
  if (!isGitRepo(repoPath)) return [];
  const status = await git(repoPath, ["status", "--porcelain=v1", "-uall"]);
  if (status.code !== 0) return [];
  const files: ChangedFile[] = [];
  for (const line of status.stdout.split("\n")) {
    if (!line.trim()) continue;
    const code = line.slice(0, 2);
    let file = line.slice(3);
    if (file.includes(" -> ")) file = file.split(" -> ")[1];
    file = file.replace(/^"|"$/g, "");
    files.push({ path: file, status: code.trim() || code, added: null, removed: null });
  }
  const num = await git(repoPath, ["diff", "HEAD", "--numstat"]);
  if (num.code === 0) {
    const map = new Map<string, [number | null, number | null]>();
    for (const line of num.stdout.split("\n")) {
      const [a, r, ...rest] = line.split("\t");
      if (!rest.length) continue;
      let p = rest.join("\t");
      if (p.includes(" => ")) p = p.replace(/\{.* => (.*)\}/, "$1").replace(/.* => /, "");
      map.set(p, [a === "-" ? null : Number(a), r === "-" ? null : Number(r)]);
    }
    for (const f of files) {
      const n = map.get(f.path);
      if (n) [f.added, f.removed] = n;
    }
  }
  // Untracked files aren't in `git diff`; count their lines directly (skip big/binary files).
  for (const f of files) {
    if (f.status !== "??" || f.added != null) continue;
    try {
      const full = path.join(repoPath, f.path);
      if (statSync(full).size > 2_000_000) continue;
      const text = readFileSync(full, "utf8");
      if (text.includes("\u0000")) continue;
      f.added = text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0;
      f.removed = 0;
    } catch {
      /* unreadable */
    }
  }
  return files;
}

export async function fileDiff(repoPath: string, file: string): Promise<string> {
  if (file.includes("..") || path.isAbsolute(file)) return "";
  let r = await git(repoPath, ["diff", "HEAD", "--", file]);
  if (r.code !== 0 || !r.stdout) r = await git(repoPath, ["diff", "--", file]);
  if (!r.stdout) {
    // Untracked file: diff against an empty file.
    r = await git(repoPath, ["diff", "--no-index", "--", "/dev/null", file]);
  }
  return r.stdout;
}

/* ---------------- agents in git ---------------- */

const agentPath = (name: string) => `.claude/agents/${name}.md`;
// The line we write to .git/info/exclude. The trailing * also covers <name>.md.bak left by a rename.
const excludeLine = (name: string) => `/${agentPath(name)}*`;
const isOurLine = (line: string, name: string) =>
  [agentPath(name), `/${agentPath(name)}`, `${agentPath(name)}*`, excludeLine(name)].includes(line.trim());

/**
 * Where each project agent stands with git: "tracked" (committed or staged), "local" (kept out through
 * .git/info/exclude, this machine only), "ignored" (by a .gitignore, which we don't edit) or "new"
 * (untracked, would show up in Changes). Empty when the folder isn't a git repo.
 */
export async function agentGitStatus(repoPath: string, names: string[]): Promise<Record<string, AgentGit>> {
  const out: Record<string, AgentGit> = {};
  if (!names.length || !isGitRepo(repoPath)) return out;
  const files = names.map(agentPath);
  const tracked = await git(repoPath, ["ls-files", "--", ...files]);
  if (tracked.code !== 0) return out;
  const isTracked = new Set(tracked.stdout.split("\n").filter(Boolean));
  // Exit code 1 just means nothing is ignored.
  const ign = await git(repoPath, ["check-ignore", "-v", "--no-index", "--", ...files.filter((f) => !isTracked.has(f))]);
  const ignored = new Map<string, string>();
  for (const line of ign.stdout.split("\n")) {
    const [src, file] = line.split("\t");
    if (file) ignored.set(file.replace(/^"|"$/g, ""), src.split(":")[0]);
  }
  for (const [i, name] of names.entries()) {
    const f = files[i];
    const src = ignored.get(f);
    out[name] = isTracked.has(f) ? "tracked" : src == null ? "new" : /(^|\/)info\/exclude$/.test(src) ? "local" : "ignored";
  }
  return out;
}

async function excludeFile(repoPath: string) {
  const r = await git(repoPath, ["rev-parse", "--git-path", "info/exclude"]);
  if (r.code !== 0) throw new HttpError(400, "Not a git repository");
  return path.resolve(repoPath, r.stdout.trim());
}

/**
 * Keeps an agent file out of git on this machine only (local: true), or lets git see it again. Only
 * .git/info/exclude is changed, never the repo's .gitignore, and a committed agent is left alone.
 */
export async function setAgentLocal(repoPath: string, name: string, local: boolean): Promise<AgentGit> {
  if (!isGitRepo(repoPath)) throw new HttpError(400, "This project isn't a git repo");
  const status = (await agentGitStatus(repoPath, [name]))[name];
  if (status === "tracked")
    throw new HttpError(409, `${agentPath(name)} is already in git. To keep it local, remove it from git first (git rm --cached).`);
  if (status === "ignored") {
    if (local) return status;
    throw new HttpError(409, `${agentPath(name)} is ignored by the repo's .gitignore`);
  }
  if ((status === "local") === local) return status;
  const file = await excludeFile(repoPath);
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  const next = local ? [...lines, excludeLine(name)] : lines.filter((l) => !isOurLine(l, name));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, next.join("\n") + "\n", "utf8");
  const after = (await agentGitStatus(repoPath, [name]))[name];
  if (!local && after === "local")
    throw new HttpError(409, `${agentPath(name)} is still excluded by another line in .git/info/exclude`);
  return after;
}
