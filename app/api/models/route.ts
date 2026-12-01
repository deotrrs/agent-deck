import { handle, json, resolveRepo } from "@/lib/config";
import { listModels } from "@/lib/models";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET ?repo=<id> -> { models, source }: the models the CLI offers in that repo ("fallback" if it couldn't say).
export function GET(req: Request) {
  return handle(async () => {
    const repoPath = resolveRepo(new URL(req.url).searchParams.get("repo"));
    const { models, source } = await listModels(repoPath);
    return json({ models, source });
  });
}
