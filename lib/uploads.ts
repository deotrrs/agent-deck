import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { DATA_DIR, HttpError } from "./config";
import { IMAGE_LIMITS } from "./types";

const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
const TASK_ID = /^[a-f0-9]{8}$/;
const FILE_NAME = /^\d{13}-[a-f0-9]{8}\.(png|jpg|gif|webp)$/;

export interface ImageUpload {
  ext: "png" | "jpg" | "gif" | "webp";
  data: Buffer;
}

const MIME: Record<ImageUpload["ext"], string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

// Trust the bytes, not the claimed type.
function sniff(b: Buffer): ImageUpload["ext"] | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString("latin1"))) return "gif";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return null;
}

/** Parse `images` from a request body: an array of base64 data URLs. */
export function parseImages(raw: unknown): ImageUpload[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new HttpError(400, "Invalid images");
  if (raw.length > IMAGE_LIMITS.maxCount) throw new HttpError(400, `Attach up to ${IMAGE_LIMITS.maxCount} images`);
  return raw.map((item) => {
    const m = typeof item === "string" ? /^data:[\w.+-]+\/[\w.+-]+;base64,([A-Za-z0-9+/=]+)$/.exec(item) : null;
    if (!m) throw new HttpError(400, "Invalid image data");
    const data = Buffer.from(m[1], "base64");
    if (data.length > IMAGE_LIMITS.maxBytes) throw new HttpError(400, "Each image must be 5 MB or less");
    const ext = sniff(data);
    if (!ext) throw new HttpError(400, "Only PNG, JPEG, GIF and WebP images are supported");
    return { ext, data };
  });
}

/** Folder that holds a task's images. */
export function taskUploadDir(taskId: string) {
  if (!TASK_ID.test(taskId)) throw new HttpError(400, "Invalid task id");
  return path.join(UPLOADS_DIR, taskId);
}

/** Remove a deleted task's images. They are Agent Deck's own copies under .data/uploads, not files in a repo. */
export function removeImages(taskId: string) {
  fs.rmSync(taskUploadDir(taskId), { recursive: true, force: true });
}

/** Write images for a task and return their file names. */
export function saveImages(taskId: string, images: ImageUpload[]): string[] {
  if (!images.length) return [];
  const dir = taskUploadDir(taskId);
  fs.mkdirSync(dir, { recursive: true });
  return images.map((img) => {
    const name = `${Date.now()}-${randomBytes(4).toString("hex")}.${img.ext}`;
    fs.writeFileSync(path.join(dir, name), img.data);
    return name;
  });
}

/** Read one stored image, or null if the name is invalid or missing. */
export function readImage(taskId: string, name: string): { data: Buffer; type: string } | null {
  if (!TASK_ID.test(taskId) || !FILE_NAME.test(name)) return null;
  try {
    const data = fs.readFileSync(path.join(UPLOADS_DIR, taskId, name));
    return { data, type: MIME[name.split(".").pop() as ImageUpload["ext"]] };
  } catch {
    return null;
  }
}
