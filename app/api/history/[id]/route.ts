import { readAgents } from "@/lib/claudefs";
import { HttpError, handle, json, resolveRepo } from "@/lib/config";
import { listPastSessions, readPastEvents } from "@/lib/history";
import { importSession } from "@/lib/tasks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

function find(repoPath: string, id: string) {
  const past = listPastSessions(repoPath).find((s) => s.id === id);
  const events = past ? readPastEvents(repoPath, id) : null;
  if (!past || !events) throw new HttpError(404, "Conversation not found");
  return { past, events };
}

// GET ?repo=<id> -> { session, events }: one past Claude Code conversation, to read in the chat window.
export function GET(req: Request, { params }: Ctx) {
  return handle(async () => {
    const repoPath = resolveRepo(new URL(req.url).searchParams.get("repo"));
    const { past, events } = find(repoPath, (await params).id);
    return json({ session: past, events });
  });
}

// POST ?repo=<id> -> TaskSummary: continue it in Agent Deck as a chat session (forked on its first message).
export function POST(req: Request, { params }: Ctx) {
  return handle(async () => {
    const repo = new URL(req.url).searchParams.get("repo");
    const repoPath = resolveRepo(repo);
    const { past, events } = find(repoPath, (await params).id);
    // Run as the same agent only if the repo still has it; otherwise as the main session.
    const agents = await readAgents(repoPath);
    const agent = past.agent && agents.some((a) => a.name === past.agent) ? past.agent : null;
    return json(importSession({ repo: repo!, repoPath, past, agent, events }));
  });
}
