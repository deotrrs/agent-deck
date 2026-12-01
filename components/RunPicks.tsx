"use client";

// The permission mode, model and effort menus, shared by the New task box and the message box in the console
// and chat window. Models come from the CLI (with versions), like Claude Code's picker in VS Code.

import Picker, { type PickerOption } from "./Picker";
import { useModels } from "./useModels";
import { EFFORTS, PERMISSION_MODES, modeUnavailable, type Effort, type ModelChoice, type PermissionMode } from "@/lib/types";

interface Props {
  repo: string; // for the CLI's model list
  model: ModelChoice | "";
  effort: Effort | "";
  onModel: (m: ModelChoice | "") => void;
  onEffort: (e: Effort | "") => void;
  defaultModel?: string; // label for the "" option
  mode?: PermissionMode; // with onMode: show the permission mode menu first
  onMode?: (m: PermissionMode) => void;
  chatModes?: boolean; // word the modes for a chat, which can ask you
}

export default function RunPicks({ repo, model, effort, onModel, onEffort, defaultModel = "Default model", mode, onMode, chatModes }: Props) {
  const models = useModels(repo);

  const modeOptions: PickerOption<PermissionMode>[] = PERMISSION_MODES.map((m) => ({
    id: m.id,
    label: chatModes ? m.chatLabel : m.label,
    hint: chatModes ? m.chatHint : m.hint,
    disabled: modeUnavailable(m.id, model, models),
  }));

  const modelOptions: PickerOption<ModelChoice | "">[] = [
    { id: "", label: defaultModel, hint: "Your Claude Code setting, or the agent's own model" },
    ...models.map((m) => ({ id: m.value, label: m.label, hint: m.detail, disabled: mode ? modeUnavailable(mode, m.value, models) : undefined })),
  ];
  // A model a task already uses but the list doesn't have (an older alias) stays pickable.
  if (model && !models.some((m) => m.value === model)) modelOptions.push({ id: model, label: model });

  const current = models.find((m) => m.value === model);
  const effortOptions: PickerOption<Effort | "">[] = [
    { id: "", label: "Default effort", hint: "Claude Code's default for the model" },
    ...EFFORTS.map((e) => ({
      ...e,
      disabled:
        !current || current.efforts.includes(e.id)
          ? undefined
          : current.efforts.length
            ? `${current.label} doesn't offer this level`
            : `${current.label} doesn't use effort levels`,
    })),
  ];

  return (
    <>
      {mode && onMode && <Picker title="Permission mode" value={mode} options={modeOptions} onChange={onMode} />}
      <Picker title="Model" value={model} options={modelOptions} onChange={onModel} />
      <Picker title="Thinking effort" value={effort} options={effortOptions} onChange={onEffort} />
    </>
  );
}
