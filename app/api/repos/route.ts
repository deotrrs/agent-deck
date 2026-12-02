import { existsSync } from "node:fs";
import { listRepos } from "@/lib/claudefs";
import { HttpError, PROJECT_ROOTS, handle, json } from "@/lib/config";
import { cloneProject, createProject } from "@/lib/projects";
import type { RootInfo } from "@/lib/types";

export const dynamic = "force-dynamic";

export function GET() {
  return handle(async () => {
    const roots: RootInfo[] = PROJECT_ROOTS.map((r) => ({ ...r, exists: existsSync(r.path) }));
    return json({ roots, repos: await listRepos() });
  });
}

/** Add a project: { action: "create", root?, name } or { action: "clone", root?, url, name? }. */
export function POST(req: Request) {
  return handle(async () => {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    const root = str(body?.root);
    let id: string;
    if (body?.action === "create") {
      id = await createProject({ root, name: str(body.name) ?? "" });
    } else if (body?.action === "clone") {
      id = await cloneProject({ root, url: str(body.url) ?? "", name: str(body.name) });
    } else {
      throw new HttpError(400, "action must be create or clone");
    }
    return json({ id, repos: await listRepos() }, 201);
  });
}
