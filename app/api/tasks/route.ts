import { HttpError, handle, json, resolveRepo } from "@/lib/config";
import { isOfferedModel } from "@/lib/models";
import { listTasks, startTask } from "@/lib/tasks";
import { parseImages } from "@/lib/uploads";
import { asEffort, asModel, asPermissionMode, type PermissionMode } from "@/lib/types";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return handle(() => {
    const repo = new URL(req.url).searchParams.get("repo") || undefined;
    return json({ tasks: listTasks(repo) });
  });
}

// POST { repo, prompt, images?: dataUrl[], agent?: string | null, permissionMode?, model?, effort?, session?: boolean }
// session: keep the Claude Code process open between messages (a live chat) instead of one run.
export function POST(req: Request) {
  return handle(async () => {
    const body = await req.json();
    const repoPath = resolveRepo(body.repo);
    const images = parseImages(body.images);
    const prompt = String(body.prompt ?? "").trim() || (images.length ? "Take a look at the attached images." : "");
    if (!prompt) throw new HttpError(400, "Describe the task first");
    const agent = typeof body.agent === "string" && body.agent ? body.agent : null;
    // No leading dash: the name is passed to the CLI as the value of --agent.
    if (agent && !/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(agent)) throw new HttpError(400, "Invalid agent");
    const permissionMode: PermissionMode = asPermissionMode(body.permissionMode) ?? "acceptEdits";
    const modelChoice = asModel(body.model);
    if (body.model && !modelChoice) throw new HttpError(400, "Unknown model");
    if (modelChoice && !(await isOfferedModel(repoPath, modelChoice))) {
      throw new HttpError(400, `The CLI doesn't offer the model "${modelChoice}"`);
    }
    const effort = asEffort(body.effort);
    if (body.effort && !effort) throw new HttpError(400, "Unknown effort level");
    const session = body.session === true;
    try {
      return json(startTask({ repo: body.repo, repoPath, agent, prompt, images, permissionMode, modelChoice, effort, session }));
    } catch (err) {
      throw new HttpError(409, (err as Error).message); // e.g. every live session is busy
    }
  });
}
