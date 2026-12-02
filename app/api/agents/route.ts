import { createStarterTeam, writeAgent } from "@/lib/claudefs";
import { HttpError, handle, json, resolveProject } from "@/lib/config";
import { setAgentLocal } from "@/lib/git";

export const dynamic = "force-dynamic";

// POST { repo, starter: true, local? }    -> create the starter team (local: keep the new files out of git)
// POST { repo, name, description, ... }    -> create or update a project agent
//   local: true | false                    -> also keep it out of git (.git/info/exclude) or let git see it
export function POST(req: Request) {
  return handle(async () => {
    const body = await req.json();
    const repoPath = resolveProject(body.repo);
    if (body.starter) {
      const created = await createStarterTeam(repoPath);
      let gitError: string | undefined;
      if (body.local === true) {
        try {
          for (const name of created) await setAgentLocal(repoPath, name, true);
        } catch (e) {
          gitError = (e as Error).message;
        }
      }
      return json({ created, gitError });
    }
    if (typeof body.name !== "string") throw new HttpError(400, "name is required");
    const name = await writeAgent(repoPath, {
      name: body.name,
      description: String(body.description ?? ""),
      model: body.model,
      tools: body.tools,
      color: body.color,
      prompt: String(body.prompt ?? ""),
      previousName: body.previousName,
    });
    // The file is written either way; a git refusal (already committed, .gitignore) comes back as a note.
    let git: string | undefined, gitError: string | undefined;
    if (typeof body.local === "boolean") {
      try {
        git = await setAgentLocal(repoPath, name, body.local);
      } catch (e) {
        gitError = (e as Error).message;
      }
    }
    return json({ name, git, gitError });
  });
}
