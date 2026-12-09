import { spawn } from "node:child_process";
import { readCommands, readSkills } from "./claudefs";
import { CLAUDE_BIN } from "./config";
import { FALLBACK_MODELS, type Effort, type ModelInfo, type SlashCommand } from "./types";

// The model list comes from the CLI itself: the `initialize` control request (what the Agent SDK sends) answers
// with the same models, versions and notes as Claude Code's picker in VS Code. It sends no message, so it uses
// no tokens. The answer depends on the account, the CLI version and the repo's settings, so it is cached per repo.
// The same answer lists the slash commands (skills, custom commands, plugins' skills and built-ins) for the reply box.

const TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 15_000;
const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

interface Entry {
  at: number;
  models: ModelInfo[];
  commands: SlashCommand[] | null; // null: the CLI couldn't say, read them from the repo's files instead
  source: "cli" | "fallback";
}

// Keep the cache across dev hot reloads, like the task store.
const g = globalThis as unknown as { __agentDeckModels?: Map<string, Entry>; __agentDeckModelsPending?: Map<string, Promise<Entry>> };
const cache = (g.__agentDeckModels ??= new Map());
const pending = (g.__agentDeckModelsPending ??= new Map());

interface CliModel {
  value?: string;
  resolvedModel?: string;
  displayName?: string;
  description?: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
  supportsAutoMode?: boolean;
}

/**
 * The name with its version, and the note under it. CLI versions word this differently:
 * - 2.1.33x: displayName "Opus 5.5", description "For complex work and everyday tasks"
 * - 2.1.23x: displayName "Opus", description "Opus 5 · Best for everyday, complex tasks · ~2× usage vs Sonnet"
 */
function toInfo(m: CliModel): ModelInfo | null {
  if (!m.value) return null;
  const name = m.displayName?.trim() || m.value;
  const [first, ...rest] = (m.description ?? "").split(" · ");
  // Older format: the description starts with the versioned name ("Opus 5…" for displayName "Opus").
  const family = name.split(" ")[0];
  const versionFirst = rest.length > 0 && !!first && first.startsWith(family) && first !== name;
  return {
    value: m.value,
    label: versionFirst ? first.trim() : name,
    detail: (versionFirst ? rest.join(" · ") : m.description?.trim()) || undefined,
    resolved: m.resolvedModel,
    efforts: m.supportsEffort ? EFFORTS.filter((e) => m.supportedEffortLevels?.includes(e)) : [],
    autoMode: m.supportsAutoMode === true,
  };
}

interface CliCommand {
  name?: string;
  description?: string;
  argumentHint?: string;
  builtin?: boolean;
}

// Most built-in commands only work in the interactive terminal (/clear, /model, /config…). These also work in a
// headless run, which is how Agent Deck runs Claude.
const HEADLESS_BUILTINS = new Set(["compact", "context", "init", "security-review"]);

function toCommand(c: CliCommand): SlashCommand | null {
  if (!c.name || c.name.startsWith("_") || (c.builtin && !HEADLESS_BUILTINS.has(c.name))) return null;
  return {
    name: c.name,
    description: (c.description ?? "").trim(),
    argumentHint: c.argumentHint?.trim() || undefined,
    builtin: c.builtin || undefined,
  };
}

function askCli(cwd: string): Promise<{ models: ModelInfo[]; commands: SlashCommand[] }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(CLAUDE_BIN, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence"], {
      cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let done = false;
    const finish = (err: Error | null, answer?: { models: ModelInfo[]; commands: SlashCommand[] }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      proc.stdin?.end();
      setTimeout(() => proc.exitCode === null && proc.signalCode === null && proc.kill("SIGKILL"), 3000).unref?.();
      if (err) reject(err);
      else resolve(answer!);
    };
    const timer = setTimeout(() => finish(new Error("The CLI didn't list its models in time")), TIMEOUT_MS);
    proc.on("error", (err) => finish(err));
    proc.on("close", () => finish(new Error("The CLI exited before listing its models")));
    proc.stdin?.on("error", () => {});

    let buf = "";
    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let msg: { type?: string; response?: { subtype?: string; request_id?: string; error?: string; response?: { models?: CliModel[]; commands?: CliCommand[] } } };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.type !== "control_response" || msg.response?.request_id !== "agent-deck-models") continue;
        if (msg.response.subtype !== "success") return finish(new Error(msg.response.error ?? "The CLI refused to list models"));
        // "default" is the account's recommended model; agent-deck's own "Default model" (no --model) follows your settings instead.
        const models = (msg.response.response?.models ?? [])
          .filter((m) => m.value !== "default")
          .map(toInfo)
          .filter((m): m is ModelInfo => !!m);
        if (!models.length) return finish(new Error("The CLI listed no models"));
        const commands = (msg.response.response?.commands ?? []).map(toCommand).filter((c): c is SlashCommand => !!c);
        finish(null, { models, commands });
      }
    });
    proc.stdin?.write(JSON.stringify({ type: "control_request", request_id: "agent-deck-models", request: { subtype: "initialize" } }) + "\n");
  });
}

/** The models to offer in a repo: the CLI's list, cached for a while, or the built-in fallback if it can't answer. */
export async function listModels(cwd: string): Promise<Entry> {
  const hit = cache.get(cwd);
  if (hit && Date.now() - hit.at < TTL_MS) return hit;
  let p = pending.get(cwd);
  if (!p) {
    p = askCli(cwd)
      .then(({ models, commands }): Entry => ({ at: Date.now(), models, commands, source: "cli" }))
      .catch((err): Entry => {
        console.error("[agent-deck] could not list models:", (err as Error).message);
        // Retry sooner than a good answer would be kept.
        return { at: Date.now() - TTL_MS + 60_000, models: FALLBACK_MODELS, commands: null, source: "fallback" };
      })
      .then((entry) => {
        cache.set(cwd, entry);
        pending.delete(cwd);
        return entry;
      });
    pending.set(cwd, p);
  }
  return p;
}

/** The slash commands to suggest in a repo: the CLI's list, or the repo's own and your user-level commands and skills. */
export async function listCommands(cwd: string): Promise<{ commands: SlashCommand[]; source: Entry["source"] }> {
  const { commands: fromCli, source } = await listModels(cwd);
  if (fromCli) return { commands: fromCli, source };
  const [cmds, skills] = await Promise.all([readCommands(cwd), readSkills(cwd)]);
  const names = new Set(skills.map((s) => s.name));
  const commands: SlashCommand[] = [
    ...skills.map((s) => ({ name: s.name, description: s.description })),
    ...cmds.filter((c) => !names.has(c.name)).map((c) => ({ name: c.name, description: c.description, argumentHint: c.argumentHint })),
  ];
  return { commands, source };
}

/** Whether a model can be passed to the CLI in this repo: one it lists, or a built-in alias older tasks saved. */
export async function isOfferedModel(cwd: string, value: string) {
  const { models } = await listModels(cwd);
  return models.some((m) => m.value === value) || FALLBACK_MODELS.some((m) => m.value === value);
}

/** The last list fetched for a repo, if any, without asking the CLI. */
export function cachedModels(cwd: string): ModelInfo[] | undefined {
  return cache.get(cwd)?.models;
}
