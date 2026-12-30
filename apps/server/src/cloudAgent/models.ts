import * as Schema from "effect/Schema";
import type * as V1 from "effect-acp/schema-v1";

export const modelId = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_./:+-]{0,255}$/),
);
export const level = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_-]{0,31}$/));

export function cloudModel(
  id: string,
  name: string,
  levels: ReadonlyArray<string>,
  preferred: string,
) {
  const efforts = Array.from(new Set(levels));
  return {
    modelId: id,
    name: name.trim().slice(0, 256) || id,
    _meta: {
      supportsReasoningEffort: efforts.length > 0,
      reasoningEffort: efforts.includes(preferred) ? preferred : (efforts[0] ?? ""),
      reasoningEfforts: efforts.map((value) => ({
        value,
        label: value === "xhigh" ? "Extra high" : value.charAt(0).toUpperCase() + value.slice(1),
      })),
    },
  };
}

export type CloudModel = ReturnType<typeof cloudModel>;

export function cloudOptions(session: {
  models: ReadonlyArray<CloudModel>;
  model: CloudModel;
  effort: string;
  transfer: boolean;
}) {
  const config: V1.SessionConfigOption[] = [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: session.model.modelId,
      options: session.models.map(({ modelId, name }) => ({ value: modelId, name })),
    },
  ];
  if (session.model._meta.supportsReasoningEffort) {
    config.push({
      id: "reasoningEffort",
      name: "Reasoning effort",
      category: "thought_level",
      type: "select",
      currentValue: session.effort,
      options: session.model._meta.reasoningEfforts.map(({ value, label }) => ({
        value,
        name: label,
      })),
    });
  }
  config.push({
    id: "includeLocalChanges",
    name: "Include local changes",
    description: "Send the worktree, including untracked files, on the next turn.",
    type: "boolean",
    currentValue: session.transfer,
  });
  return config;
}
