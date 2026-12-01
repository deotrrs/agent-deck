"use client";

import { useEffect, useState } from "react";
import { api, q } from "./api";
import { FALLBACK_MODELS, type ModelInfo } from "@/lib/types";

/** How an agent's model reads: "Default model" for inherit, the CLI's versioned name ("Opus 5") when it knows it. */
export function modelLabel(models: ModelInfo[], value: string | undefined) {
  if (!value || value === "inherit") return "Default model";
  const known = models.find((m) => m.value === value || m.resolved === value);
  return known?.label ?? value[0].toUpperCase() + value.slice(1);
}

// The CLI's model list for a repo, fetched once per page load (the server caches it too).
const loaded = new Map<string, ModelInfo[]>();
const loading = new Map<string, Promise<ModelInfo[]>>();

export function useModels(repo: string | null | undefined): ModelInfo[] {
  const [models, setModels] = useState<ModelInfo[]>(() => (repo && loaded.get(repo)) || FALLBACK_MODELS);
  useEffect(() => {
    if (!repo) return;
    const hit = loaded.get(repo);
    if (hit) {
      setModels(hit);
      return;
    }
    let alive = true;
    let p = loading.get(repo);
    if (!p) {
      p = api<{ models: ModelInfo[] }>(`/api/models?${q(repo)}`)
        .then((d) => d.models)
        .catch(() => FALLBACK_MODELS);
      loading.set(repo, p);
    }
    p.then((m) => {
      loaded.set(repo, m);
      loading.delete(repo);
      if (alive) setModels(m);
    });
    return () => {
      alive = false;
    };
  }, [repo]);
  return models;
}
