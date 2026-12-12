import { handle, json } from "@/lib/config";
import { planUsage } from "@/lib/usage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET [?fresh=1] -> { usage }: your plan's limits (session and weekly), or null when they don't apply or the CLI can't say.
export function GET(req: Request) {
  return handle(async () => {
    const fresh = new URL(req.url).searchParams.get("fresh") === "1";
    const { usage } = await planUsage(fresh);
    return json({ usage });
  });
}
