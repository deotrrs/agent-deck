import { HttpError, handle, json, resolveRepo } from "@/lib/config";
import { isOfferedModel } from "@/lib/models";
import { endSession, getTask, makeSession, removeTask, replyTask, stopTask } from "@/lib/tasks";
import { parseImages } from "@/lib/uploads";
import { asEffort, asModel, asPermissionMode } from "@/lib/types";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export function GET(_req: Request, { params }: Ctx) {
  return handle(async () => {
    const task = getTask((await params).id);
    if (!task) throw new HttpError(404, "Task not found");
    return json(task);
  });
}

// POST { prompt, images?: dataUrl[], model?, effort?, permissionMode? } (model/effort "" = default; omitted = keep)
// -> continue the same Claude Code session with a follow-up
export function POST(req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    const task = getTask(id);
    if (!task) throw new HttpError(404, "Task not found");
    const body = await req.json();
    const images = parseImages(body.images);
    const prompt = String(body.prompt ?? "").trim() || (images.length ? "Take a look at the attached images." : "");
    if (!prompt) throw new HttpError(400, "Write a follow-up first");
    const modelChoice = body.model === undefined ? undefined : body.model ? asModel(body.model) : null;
    if (modelChoice === undefined && body.model) throw new HttpError(400, "Unknown model");
    const repoPath = resolveRepo(task.repo);
    if (modelChoice && !(await isOfferedModel(repoPath, modelChoice))) {
      throw new HttpError(400, `The CLI doesn't offer the model "${modelChoice}"`);
    }
    const effort = body.effort === undefined ? undefined : body.effort ? asEffort(body.effort) : null;
    if (effort === undefined && body.effort) throw new HttpError(400, "Unknown effort level");
    const permissionMode = body.permissionMode === undefined ? undefined : asPermissionMode(body.permissionMode);
    if (body.permissionMode !== undefined && !permissionMode) throw new HttpError(400, "Unknown permission mode");
    try {
      return json(replyTask(id, repoPath, prompt, images, { modelChoice, effort, permissionMode }));
    } catch (err) {
      throw new HttpError(409, (err as Error).message);
    }
  });
}

// PATCH { session: true } -> continue a one-off task as a chat (its next message starts a live session).
export function PATCH(req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    if (!getTask(id)) throw new HttpError(404, "Task not found");
    const body = await req.json();
    if (body.session !== true) throw new HttpError(400, "Nothing to change");
    return json(makeSession(id));
  });
}

// DELETE -> stop the current run. ?end=1 -> end a live session after its current turn.
// ?remove=1 -> delete it from Agent Deck (stops it first).
export function DELETE(req: Request, { params }: Ctx) {
  return handle(async () => {
    const id = (await params).id;
    const sp = new URL(req.url).searchParams;
    if (sp.get("remove") === "1") {
      if (!removeTask(id)) throw new HttpError(404, "Task not found");
      return json({ removed: true });
    }
    if (sp.get("end") === "1") return json({ ended: endSession(id) });
    return json({ stopped: stopTask(id) });
  });
}
