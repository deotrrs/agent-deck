import { HttpError, handle, json } from "@/lib/config";
import { answerApproval, getTask } from "@/lib/tasks";
import type { ApprovalDecision } from "@/lib/types";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const DECISIONS: ApprovalDecision[] = ["allow", "always", "deny", "answer"];

// POST { requestId, decision: "allow" | "always" | "deny" | "answer", message?, answers?: { [question]: answer } }
// Answers a request that a live session is waiting on.
export function POST(req: Request, { params }: Ctx) {
  return handle(async () => {
    const { id } = await params;
    if (!getTask(id)) throw new HttpError(404, "Task not found");
    const body = await req.json();
    const requestId = typeof body.requestId === "string" ? body.requestId : "";
    if (!requestId) throw new HttpError(400, "Missing requestId");
    const decision = body.decision as ApprovalDecision;
    if (!DECISIONS.includes(decision)) throw new HttpError(400, "Unknown decision");
    const message = typeof body.message === "string" ? body.message : undefined;
    let answers: Record<string, string> | undefined;
    if (body.answers && typeof body.answers === "object") {
      answers = {};
      for (const [q, a] of Object.entries(body.answers as Record<string, unknown>)) {
        if (typeof a === "string") answers[q] = a;
      }
    }
    try {
      return json(answerApproval(id, requestId, decision, { message, answers }));
    } catch (err) {
      throw new HttpError(409, (err as Error).message);
    }
  });
}
