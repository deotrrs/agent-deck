import { handle, json, resolveRepo } from "@/lib/config";
import { listPastSessions } from "@/lib/history";
import { listTasks } from "@/lib/tasks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET ?repo=<id> -> { sessions }: the repo's past Claude Code conversations, newest first.
// Conversations Agent Deck already has (its own runs, or ones continued here) are left out: they show as tasks.
export function GET(req: Request) {
  return handle(async () => {
    const repo = new URL(req.url).searchParams.get("repo");
    const repoPath = resolveRepo(repo);
    const known = new Set<string>();
    for (const t of listTasks(repo ?? undefined)) {
      if (t.sessionId) known.add(t.sessionId);
      if (t.importedFrom) known.add(t.importedFrom);
    }
    return json({ sessions: listPastSessions(repoPath).filter((s) => !known.has(s.id)) });
  });
}
