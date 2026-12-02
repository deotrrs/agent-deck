import { readAgents, readClaudeMd, readCommands, readSkills } from "@/lib/claudefs";
import { handle, json, parseRepoId, resolveRepo } from "@/lib/config";
import { CHAT_REPO } from "@/lib/types";
import { agentGitStatus, changedFiles, currentBranch } from "@/lib/git";
import type { RepoSummary } from "@/lib/types";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return handle(async () => {
    const name = new URL(req.url).searchParams.get("repo");
    const repoPath = resolveRepo(name);
    const [branch, changes, agents, commands, skills, md] = await Promise.all([
      currentBranch(repoPath),
      changedFiles(repoPath),
      readAgents(repoPath),
      readCommands(repoPath),
      readSkills(repoPath),
      readClaudeMd(repoPath),
    ]);
    const chat = name === CHAT_REPO;
    if (!chat) {
      const git = await agentGitStatus(repoPath, agents.filter((a) => a.scope === "project").map((a) => a.name));
      for (const a of agents) if (a.scope === "project") a.git = git[a.name];
    }
    const summary: RepoSummary = {
      id: name!,
      name: chat ? "Just chat" : parseRepoId(name!)!.name,
      root: chat ? "" : parseRepoId(name!)!.root.label,
      path: repoPath,
      branch,
      changedCount: changes.length,
      agents,
      commands,
      skills,
      hasClaudeMd: md.exists,
      chat,
    };
    return json(summary);
  });
}
