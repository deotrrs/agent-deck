"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { PlanUsage } from "@/lib/types";

const REFRESH_MS = 5 * 60_000;

function resetsIn(iso: string | undefined, now: number) {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "";
  const m = Math.max(0, Math.round((t - now) / 60_000));
  const left = m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.round(m / 1440)}d`;
  const when = new Date(t).toLocaleString([], m < 24 * 60 ? { hour: "numeric", minute: "2-digit" } : { weekday: "short", hour: "numeric", minute: "2-digit" });
  return `resets in ${left} (${when})`;
}

/**
 * Your claude.ai plan's limits in the top bar, like Claude Code's /usage: the 5-hour session and the week.
 * Read again every few minutes and when a run ends. Hidden when the limits don't apply (API key) or the CLI can't say.
 */
export default function PlanMeter({ running }: { running: boolean }) {
  const [usage, setUsage] = useState<PlanUsage | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const wasRunning = useRef(running);

  const load = (fresh: boolean) =>
    api<{ usage: PlanUsage | null }>(`/api/usage${fresh ? "?fresh=1" : ""}`)
      .then((d) => setUsage(d.usage))
      .catch(() => {});

  useEffect(() => {
    load(false);
    const id = setInterval(() => load(false), REFRESH_MS);
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      clearInterval(id);
      clearInterval(tick);
    };
  }, []);

  // A run just finished: it used some of the limit.
  useEffect(() => {
    if (wasRunning.current && !running) load(true);
    wasRunning.current = running;
  }, [running]);

  if (!usage) return null;
  const level = (pct: number) => (pct >= usage.critical ? "crit" : pct >= usage.warning ? "high" : "");
  const title = [
    usage.plan ? `${usage.plan[0].toUpperCase()}${usage.plan.slice(1)} plan limits` : "Plan limits",
    ...usage.windows.map((w) => `${w.label}: ${w.pct}% used${w.resetsAt ? `, ${resetsIn(w.resetsAt, now)}` : ""}`),
  ].join("\n");

  return (
    <div className="plan-meter usage" title={title} aria-label={title.replace(/\n/g, ". ")}>
      {usage.windows.map((w) => (
        <span key={w.label} className="usage-ctx">
          <span className="usage-bar" aria-hidden>
            <i className={level(w.pct)} style={{ width: `${Math.max(w.pct, 2)}%` }} />
          </span>
          {w.label} {w.pct}%
        </span>
      ))}
    </div>
  );
}
