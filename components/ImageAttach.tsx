"use client";

import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { IMAGE_LIMITS, IMAGE_TYPES } from "@/lib/types";

export interface Attached {
  id: number;
  name: string;
  url: string; // data URL, sent as-is to the API
}

let nextId = 1;

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

/** Images attached by paste, drag and drop, or the file picker. */
export function useImageAttach(enabled = true) {
  const [images, setImages] = useState<Attached[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const count = useRef(0);
  count.current = images.length;

  // A file dropped just outside the drop zone would otherwise open in the tab and lose the draft.
  useEffect(() => {
    const block = (e: globalThis.DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  const add = async (files: Iterable<File>) => {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (!list.length) return;
    setError(null);
    const ok = list.filter((f) => IMAGE_TYPES.includes(f.type) && f.size <= IMAGE_LIMITS.maxBytes);
    const room = IMAGE_LIMITS.maxCount - count.current;
    if (ok.length < list.length) setError("Use PNG, JPEG, GIF or WebP images of 5 MB or less.");
    else if (ok.length > room) setError(`You can attach up to ${IMAGE_LIMITS.maxCount} images.`);
    const take = ok.slice(0, Math.max(0, room));
    count.current += take.length;
    try {
      const read = await Promise.all(take.map(async (f) => ({ id: nextId++, name: f.name || "pasted image", url: await readFile(f) })));
      setImages((cur) => [...cur, ...read].slice(0, IMAGE_LIMITS.maxCount));
    } catch {
      setError("Could not read that image.");
    }
  };

  const remove = (id: number) => setImages((cur) => cur.filter((i) => i.id !== id));
  const clear = () => {
    setImages([]);
    setError(null);
  };

  const onPaste = (e: ClipboardEvent) => {
    if (!enabled) return;
    const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    e.preventDefault();
    add(files);
  };

  const dropProps = enabled
    ? {
        onDragOver: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDragging(true);
        },
        onDragLeave: (e: DragEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        },
        onDrop: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          setDragging(false);
          add(e.dataTransfer.files);
        },
      }
    : {};

  const input = (
    <input
      ref={picker}
      type="file"
      accept={IMAGE_TYPES.join(",")}
      multiple
      hidden
      onChange={(e) => {
        if (e.target.files) add(e.target.files);
        e.target.value = "";
      }}
    />
  );

  return {
    images,
    urls: images.map((i) => i.url),
    dragging,
    error,
    clear,
    remove,
    onPaste,
    dropProps,
    pick: () => picker.current?.click(),
    input,
  };
}

export function AttachStrip({ images, onRemove }: { images: Attached[]; onRemove: (id: number) => void }) {
  if (!images.length) return null;
  return (
    <div className="attach-strip">
      {images.map((img) => (
        <div key={img.id} className="thumb" title={img.name}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={img.url} alt={img.name} />
          <button aria-label={`Remove ${img.name}`} onClick={() => onRemove(img.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
