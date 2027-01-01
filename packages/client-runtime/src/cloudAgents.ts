import type { MessageId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatAttachment,
  isProviderSendTurnSupportedImageMimeType,
} from "@t3tools/contracts/chatAttachment";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceMutation,
} from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isReasoningSelect } from "./modelTraits.ts";
import { REASONING_EFFORT_OPTION_IDS } from "./state/threadExecution.ts";
import type { StartThreadTurnInput } from "./operations/commands.ts";
import { managedProviderEnableDenial } from "./providerInstanceSettings.ts";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
  type ThreadStructure,
} from "./state/models.ts";
import { threadHandoffClosesComposer } from "./state/peerLinks.ts";

const driver = ProviderDriverKind.make("acpRegistry");
export const CLOUD_AGENTS = [
  { agent: "hoplite", name: "Hoplite", instanceId: ProviderInstanceId.make("t3_hoplite_cloud") },
  { agent: "codex", name: "Codex Cloud", instanceId: ProviderInstanceId.make("t3_codex_cloud") },
] as const;

export function cloudAccountConnected(provider: Partial<ServerProvider>) {
  return (
    provider.driver === driver &&
    CLOUD_AGENTS.some((agent) => agent.instanceId === provider.instanceId) &&
    provider.enabled === true &&
    provider.auth?.status !== "unauthenticated" &&
    provider.status === "ready" &&
    provider.models?.some(
      (model) =>
        !model.isCustom &&
        model.slug !== "cloud" &&
        model.slug !== "cloud-worktree" &&
        model.slug !== "default",
    ) === true
  );
}

const isCommand = Schema.is(
  Schema.Struct({
    source: Schema.Literal("local"),
    commandPath: Schema.Literal("node"),
    commandArgs: Schema.Array(Schema.String),
  }),
);

function bridgeArgs(config: Pick<ServerConfig, "settings">, agent: (typeof CLOUD_AGENTS)[number]) {
  const instance = config.settings.providerInstances[agent.instanceId];
  const command = instance?.config;
  return instance?.driver === driver &&
    isCommand(command) &&
    command.commandArgs[1] === agent.agent &&
    command.commandArgs.length <= 3 &&
    cloudAgentCommand(agent, command.commandArgs[0] ?? "", command.commandArgs[2] ?? "")
    ? command.commandArgs
    : null;
}

export function legacyCloudInstances(
  config: ServerConfig | null,
  providers: ReadonlyArray<ServerProvider>,
) {
  if (!config?.settings?.providerInstances) return [];
  return CLOUD_AGENTS.filter((agent) => {
    const provider = providers.find((entry) => entry.instanceId === agent.instanceId);
    return (
      provider?.enabled &&
      provider.driver === driver &&
      provider.models.some((model) => !model.isCustom && model.slug === "cloud-worktree") &&
      config.settings.providerInstances[agent.instanceId]?.enabled !== false &&
      bridgeArgs(config, agent)
    );
  }).map((agent) => agent.instanceId);
}

export function cloudBridgePaths(
  config: Pick<ServerConfig, "environment" | "homeDirectory" | "settings"> | undefined,
) {
  if (!config) return [];
  for (const agent of CLOUD_AGENTS) {
    const path = bridgeArgs(config, agent)?.[0];
    if (path) return [path];
  }
  return config.environment?.platform?.os === "darwin"
    ? ["T3 Code Frontend", "Waypost"].map(
        (folder) =>
          `${config.homeDirectory ?? "~"}/Library/Application Support/${folder}/web/cloud-agent.mjs`,
      )
    : [];
}

export function cloudAgents(
  config: ServerConfig,
  thread?: EnvironmentThreadShell | null,
  projectId: ProjectId | undefined = thread?.projectId,
) {
  const { managedPolicy } = config;
  const overrides = projectId
    ? config.settings.projectSettingsOverrides?.[projectId]?.providerInstances
    : null;
  return CLOUD_AGENTS.filter((agent) => overrides?.[agent.instanceId]?.enabled !== false).map(
    (agent) => {
      const instance = config.settings.providerInstances[agent.instanceId];
      const args = bridgeArgs(config, agent);
      const provider = config.providers.find(
        (candidate) => candidate.instanceId === agent.instanceId,
      );
      return {
        ...agent,
        current: thread?.providerInstanceId === agent.instanceId && !thread.runtime?.lastError,
        paths: args?.[0] ? [args[0]] : cloudBridgePaths(config),
        target: args?.[2] ?? "",
        instance,
        models: provider?.models.filter((model) => !model.isCustom) ?? [],
        needsSignIn:
          !!args &&
          provider?.enabled === true &&
          provider.auth.status === "unauthenticated" &&
          provider.setup?.canAuthenticate === true,
        editable:
          !(instance && !args) &&
          !(!instance && provider) &&
          managedProviderEnableDenial(managedPolicy, driver) === undefined &&
          !(
            managedPolicy &&
            isManagedSettingPath(managedPolicy, `providerInstances.${agent.instanceId}`)
          ),
        ready:
          !!args && instance?.enabled !== false && !!provider && cloudAccountConnected(provider),
        problem:
          provider?.status === "error" ||
          (provider?.status === "warning" && provider.auth.status !== "unauthenticated")
            ? provider.message
            : undefined,
      };
    },
  );
}

export type CloudAgent = ReturnType<typeof cloudAgents>[number];

export function cloudAgentCommand(
  agent: (typeof CLOUD_AGENTS)[number],
  path: string,
  target: string,
) {
  const file = path.trim();
  const id = target.trim();
  if (
    file.length > 4096 ||
    /[\u0000-\u001f]/.test(file) ||
    !/^(?:\/|[a-z]:[\\/])/i.test(file) ||
    !/(?:^|[\\/])(?:cloud-agent\.mjs|cloudAgent[\\/]main\.ts)$/.test(file) ||
    (id && !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,255}$/.test(id))
  )
    return null;
  return {
    source: "local",
    commandPath: "node",
    commandArgs: [file, agent.agent, ...(id ? [id] : [])],
  };
}

export function cloudAgentMutation(
  agent: CloudAgent,
  path: string,
  target: string,
): ProviderInstanceMutation | null {
  const command = cloudAgentCommand(agent, path, target);
  if (!agent.editable || !command) return null;
  return {
    operation: agent.instance ? "upsert" : "create",
    instanceId: agent.instanceId,
    instance: {
      driver,
      displayName: agent.name,
      ...agent.instance,
      enabled: true,
      config: {
        ...(isCommand(agent.instance?.config) ? agent.instance.config : {}),
        ...command,
      },
    },
  };
}

export const cloudHandoffMessage = msg(
  "Continue the current task from where the previous agent left off. Use the conversation and the latest work, and report progress here.",
);

export function cloudHandoffActions(
  config: ServerConfig | null,
  thread: EnvironmentThreadShell | null | undefined,
  transferFiles: boolean,
) {
  if (!config || !thread || thread.archivedAt || threadHandoffClosesComposer(thread.handoff))
    return [];
  return cloudAgents(config, thread)
    .filter((agent) => agent.ready && !agent.current)
    .map((agent) => ({
      agent,
      thread,
      title: msg`Continue in ${{ agent: agent.name }}`,
      subtitle: transferFiles
        ? msg("Send the conversation and local changes, including untracked files")
        : msg("Send the conversation"),
      disabled: threadRuntimeIsActive(thread.runtime),
    }));
}

export function cloudModelSelection(agent: CloudAgent, selected?: ModelSelection): ModelSelection {
  const model =
    agent.models.find(({ slug }) => slug === selected?.model) ??
    agent.models.find((item) => item.isDefault) ??
    agent.models[0];
  const reasoning = model?.capabilities?.optionDescriptors?.find(isReasoningSelect);
  const effort = selected?.options?.find(
    ({ id }) => id === reasoning?.id || REASONING_EFFORT_OPTION_IDS.includes(id),
  )?.value;
  return {
    instanceId: agent.instanceId,
    model: model?.slug ?? "auto",
    ...(reasoning && typeof effort === "string" && reasoning.options.some(({ id }) => id === effort)
      ? { options: [{ id: reasoning.id, value: effort }] }
      : {}),
  };
}

export function cloudHandoffInput(
  thread: EnvironmentThreadShell,
  agent: CloudAgent,
  messageId: MessageId,
  text: string,
  transferFiles: boolean,
  creationSource: "web" | "mobile",
  history: Pick<ThreadStructure, "runs" | "visibleTurnItems"> | undefined,
  selection = cloudModelSelection(agent, thread.modelSelection),
): StartThreadTurnInput {
  const images = new Map<string, ChatAttachment>();
  if (history) {
    const runs = history.runs.filter(
      (run) => run.status !== "queued" && run.status !== "rolled_back",
    );
    const boundary = runs.reduce(
      (first, run) => (run.freshContext ? Math.max(first, run.ordinal) : first),
      0,
    );
    const eligible = new Set(runs.filter((run) => run.ordinal >= boundary).map((run) => run.id));
    for (const { item, sourceThreadId, visibility } of history.visibleTurnItems) {
      if (
        visibility !== "local" ||
        sourceThreadId !== thread.id ||
        item.type !== "user_message" ||
        (item.runId === null ? boundary !== 0 : !eligible.has(item.runId))
      )
        continue;
      if (item.freshContext) images.clear();
      for (const attachment of item.attachments) {
        if (
          attachment.type === "image" &&
          isProviderSendTurnSupportedImageMimeType(attachment.mimeType)
        ) {
          images.set(attachment.id, attachment);
        }
      }
    }
  }
  return {
    threadId: thread.id,
    creationSource,
    message: { messageId, role: "user", text, attachments: Array.from(images.values()) },
    modelSelection: transferFiles
      ? {
          ...selection,
          options: [...(selection.options ?? []), { id: "includeLocalChanges", value: true }],
        }
      : selection,
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
    dispatchMode: "start",
    resendAfterSocketLoss: false,
  };
}
