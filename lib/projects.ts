import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { HttpError, PROJECT_ROOTS, repoId } from "./config";

// Adding projects to a projects folder: an empty folder (optionally `git init`) or a `git clone`.

/** Folder names we create: letters, digits, dot, dash, underscore; not starting with a dot or dash. */
const FOLDER_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

/**
 * Clone URLs we accept: https://, ssh://, git:// and scp-like `git@host:owner/repo`.
 * No file:// or `ext::` (which runs a command), and nothing starting with a dash.
 */
const CLONE_URL = /^(?:(?:https|ssh|git):\/\/[^\s]+|[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+)$/;

function rootIndex(label: string | undefined) {
  const i = label ? PROJECT_ROOTS.findIndex((r) => r.label === label) : 0;
  if (i < 0) throw new HttpError(400, `Unknown projects folder: ${label}`);
  if (!existsSync(PROJECT_ROOTS[i].path)) throw new HttpError(400, `Folder not found: ${PROJECT_ROOTS[i].path}`);
  return i;
}

function target(i: number, name: string) {
  if (!FOLDER_NAME.test(name) || name === "node_modules") {
    throw new HttpError(400, "Use letters, digits, dots, dashes or underscores for the folder name");
  }
  const full = path.join(PROJECT_ROOTS[i].path, name);
  if (path.dirname(full) !== PROJECT_ROOTS[i].path) throw new HttpError(400, "Invalid folder name");
  if (existsSync(full)) throw new HttpError(409, `${name} already exists`);
  return full;
}

function git(cwd: string, args: string[], timeout: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd,
        timeout,
        maxBuffer: 4 * 1024 * 1024,
        // Never wait for a password prompt: there is no terminal to answer it.
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || "ssh -o BatchMode=yes" },
      },
      (err, _stdout, stderr) => {
        if (!err) return resolve();
        const killed = (err as { killed?: boolean }).killed;
        const msg = killed ? "git timed out" : String(stderr).trim().split("\n").filter(Boolean).pop() || err.message;
        reject(new HttpError(400, msg));
      },
    );
  });
}

/** "https://github.com/me/my-app.git" -> "my-app" */
export function nameFromUrl(url: string) {
  const last = url.replace(/[/\\]+$/, "").split(/[/:]/).pop() ?? "";
  return last.replace(/\.git$/, "");
}

/** An empty folder with `git init`, so it shows up in the repo list (which only lists git repos and .claude folders). */
export async function createProject(opts: { root?: string; name: string }) {
  const i = rootIndex(opts.root);
  const full = target(i, opts.name.trim());
  await mkdir(full);
  await git(full, ["init", "--quiet"], 30_000);
  return repoId(i, path.basename(full));
}

export async function cloneProject(opts: { root?: string; url: string; name?: string }) {
  const url = opts.url.trim();
  if (!CLONE_URL.test(url)) throw new HttpError(400, "Use an https://, ssh:// or git@host:owner/repo URL");
  const i = rootIndex(opts.root);
  const full = target(i, (opts.name?.trim() || nameFromUrl(url)));
  // `--` so the URL and folder are never read as options.
  await git(PROJECT_ROOTS[i].path, ["-c", "protocol.ext.allow=never", "-c", "protocol.file.allow=never", "clone", "--quiet", "--", url, full], 10 * 60_000);
  return repoId(i, path.basename(full));
}
