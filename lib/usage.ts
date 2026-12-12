import { spawn } from "node:child_process";
import { CLAUDE_BIN, resolveRepo } from "./config";
import { CHAT_REPO, type PlanUsage, type UsageWindow } from "./types";

// Your plan's limits (the 5-hour session and the weekly windows) come from the CLI's `get_usage` control request:
// the same data as Claude Code's /usage screen. It sends no message, so it uses no tokens. The CLI marks the request
// as experimental, so every field is read defensively and anything unexpected just hides the meter.
// The limits are per account, not per repo, so it runs in Just chat's folder with user settings only.

const TTL_MS = 60_000;
const FRESH_MS = 10_000; // ?fresh=1 (after a turn ends) still reuses an answer this recent
const TIMEOUT_MS = 15_000;

interface Entry {
  at: number;
  usage: PlanUsage | null;
}

const g = globalThis as unknown as { __agentDeckUsage?: { entry?: Entry; pending?: Promise<Entry> } };
const state = (g.__agentDeckUsage ??= {});

interface CliWindow {
  utilization?: number | null;
  resets_at?: string | null;
}
interface CliUsage {
  subscription_type?: string | null;
  rate_limits_available?: boolean;
  rate_limits?: {
    five_hour?: CliWindow | null;
    seven_day?: CliWindow | null;
    seven_day_opus?: CliWindow | null;
    seven_day_sonnet?: CliWindow | null;
    model_scoped?: { display_name?: string; utilization?: number | null; resets_at?: string | null }[];
    meter?: { warning?: number; critical?: number };
  } | null;
}

const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

function toWindow(label: string, w: CliWindow | null | undefined): UsageWindow | null {
  if (!w || typeof w.utilization !== "number" || !Number.isFinite(w.utilization)) return null;
  return {
    label,
    pct: Math.max(0, Math.min(100, Math.round(w.utilization))),
    resetsAt: typeof w.resets_at === "string" ? w.resets_at : undefined,
  };
}

function toUsage(r: CliUsage): PlanUsage | null {
  const rl = r.rate_limits;
  if (r.rate_limits_available === false || !rl) return null;
  const windows = [
    toWindow("Session", rl.five_hour),
    toWindow("Week", rl.seven_day),
    toWindow("Opus week", rl.seven_day_opus),
    toWindow("Sonnet week", rl.seven_day_sonnet),
    ...(Array.isArray(rl.model_scoped) ? rl.model_scoped : []).map((m) =>
      m?.display_name ? toWindow(`${m.display_name} week`, m) : null,
    ),
  ].filter((w): w is UsageWindow => !!w);
  if (!windows.length) return null;
  return {
    plan: typeof r.subscription_type === "string" ? r.subscription_type : null,
    windows,
    warning: num(rl.meter?.warning, 75),
    critical: num(rl.meter?.critical, 90),
    at: Date.now(),
  };
}

function askCli(): Promise<PlanUsage | null> {
  const cwd = resolveRepo(CHAT_REPO);
  return new Promise((resolve, reject) => {
    const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--setting-sources", "user"];
    const proc = spawn(CLAUDE_BIN, args, { cwd, env: process.env, stdio: ["pipe", "pipe", "ignore"] });
    let done = false;
    const finish = (err: Error | null, usage?: PlanUsage | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      proc.stdin?.end();
      setTimeout(() => proc.exitCode === null && proc.signalCode === null && proc.kill("SIGKILL"), 3000).unref?.();
      if (err) reject(err);
      else resolve(usage ?? null);
    };
    const timer = setTimeout(() => finish(new Error("The CLI didn't report usage in time")), TIMEOUT_MS);
    proc.on("error", (err) => finish(err));
    proc.on("close", () => finish(new Error("The CLI exited before reporting usage")));
    proc.stdin?.on("error", () => {});

    let buf = "";
    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let msg: { type?: string; response?: { subtype?: string; request_id?: string; error?: string; response?: CliUsage } };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.type !== "control_response" || msg.response?.request_id !== "agent-deck-usage") continue;
        // Older CLIs don't know the request and answer with an error.
        if (msg.response.subtype !== "success") return finish(new Error(msg.response.error ?? "The CLI refused to report usage"));
        finish(null, toUsage(msg.response.response ?? {}));
      }
    });
    // skip_behaviors: don't scan the last week of local transcripts, a meter needs only the limits.
    proc.stdin?.write(
      JSON.stringify({ type: "control_request", request_id: "agent-deck-usage", request: { subtype: "get_usage", skip_behaviors: true } }) + "\n",
    );
  });
}

/** Your plan's usage limits, cached for a minute. `fresh` asks again unless the answer is only seconds old. */
export function planUsage(fresh = false): Promise<Entry> {
  const hit = state.entry;
  if (hit && Date.now() - hit.at < (fresh ? FRESH_MS : TTL_MS)) return Promise.resolve(hit);
  state.pending ??= askCli()
    .catch((err): PlanUsage | null => {
      console.error("[agent-deck] could not read usage:", (err as Error).message);
      return null;
    })
    .then((usage) => {
      const entry = { at: Date.now(), usage };
      state.entry = entry;
      state.pending = undefined;
      return entry;
    });
  return state.pending;
}
