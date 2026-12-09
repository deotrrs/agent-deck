import { handle, json, resolveRepo } from "@/lib/config";
import { listCommands } from "@/lib/models";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET ?repo=<id> -> { commands, source }: the slash commands Claude Code offers in that repo, for the reply box.
// "fallback" means the CLI couldn't say, and the list is the repo's own and your user-level commands and skills.
export function GET(req: Request) {
  return handle(async () => {
    const repoPath = resolveRepo(new URL(req.url).searchParams.get("repo"));
    return json(await listCommands(repoPath));
  });
}
