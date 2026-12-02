import { readClaudeMd, writeClaudeMd } from "@/lib/claudefs";
import { handle, json, resolveProject } from "@/lib/config";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return handle(async () => {
    const repoPath = resolveProject(new URL(req.url).searchParams.get("repo"));
    return json(await readClaudeMd(repoPath));
  });
}

export function PUT(req: Request) {
  return handle(async () => {
    const body = await req.json();
    const repoPath = resolveProject(body.repo);
    await writeClaudeMd(repoPath, String(body.content ?? ""));
    return json({ ok: true });
  });
}
