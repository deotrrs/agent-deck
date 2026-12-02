import { existsSync } from "node:fs";
import { listRepos, readProjectAgents, readUserAgents } from "@/lib/claudefs";
import { PROJECT_ROOTS, handle, json, resolveRepo } from "@/lib/config";
import { hasPastSessions } from "@/lib/history";
import { CHAT_REPO, type AgentDef, type RootInfo, type TreeAgent, type TreeProject } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const brief = (a: AgentDef): TreeAgent => ({ name: a.name, description: a.description, color: a.color });

// GET -> { roots, projects, userAgents }: every project with its own agents, for the Tree page.
// No git calls and no transcript parsing, so it stays quick across many repos. Sessions come from
// /api/tasks and, when a project is expanded, /api/history.
export function GET() {
  return handle(async () => {
    const roots: RootInfo[] = PROJECT_ROOTS.map((r) => ({ ...r, exists: existsSync(r.path) }));
    const repos = await listRepos();
    const projects: TreeProject[] = await Promise.all([
      { id: CHAT_REPO, name: "Just chat", root: "", agents: [], hasHistory: hasPastSessions(resolveRepo(CHAT_REPO)) },
      ...repos.map(async (r) => {
        const repoPath = resolveRepo(r.id);
        return {
          id: r.id,
          name: r.name,
          root: r.root,
          agents: (await readProjectAgents(repoPath)).map(brief).sort((a, b) => a.name.localeCompare(b.name)),
          hasHistory: hasPastSessions(repoPath),
        };
      }),
    ]);
    return json({ roots, projects, userAgents: (await readUserAgents()).map(brief) });
  });
}
