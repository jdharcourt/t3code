import { useAtomValue } from "@effect/atom-react";
import {
  type CloudAgent,
  cloudAgentMutation,
  cloudAgents,
  cloudHandoffInput,
  cloudHandoffMessage,
  cloudModelSelection,
} from "@t3tools/client-runtime/cloud-agents";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { threadHandoffClosesComposer } from "@t3tools/client-runtime/state/peerLinks";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { CloudIcon } from "lucide-react";
import { useId, useState } from "react";

import { type ComposerThreadTarget, useComposerDraftStore } from "~/composerDraftStore";
import { usePersistEnvironmentProviderInstanceMutation } from "~/hooks/useSettings";
import { newMessageId } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadShell } from "~/state/entities";
import { filesystemEnvironment } from "~/state/filesystem";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { ProviderWizardAuthenticationStep } from "./settings/ProviderWizardAuthenticationStep";
import { Alert, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";
import { Dialog } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "./ui/wizard";

function CloudAgentSetup({
  environmentId,
  environmentLabel,
  signIn,
  agent,
  close,
  onAdded,
}: {
  environmentId: EnvironmentId;
  environmentLabel: string;
  signIn: boolean;
  agent: CloudAgent;
  close: () => void;
  onAdded?: ((id: CloudAgent["instanceId"]) => void) | undefined;
}) {
  const gt = useGT();
  const local = useAtomValue(localEnvironmentIdAtom) === environmentId;
  const [editedPath, setPath] = useState<string>();
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const metadata = useEnvironmentQuery(
    canRead && agent.paths.length > 1 && editedPath === undefined
      ? filesystemEnvironment.getMetadata({ environmentId, input: { paths: agent.paths } })
      : null,
  );
  const found =
    agent.paths.length === 1
      ? agent.paths[0]
      : agent.paths.find((_, index) => metadata.data?.entries[index]?.kind === "file");
  const folder = useEnvironmentQuery(
    canRead && found?.startsWith("~/")
      ? filesystemEnvironment.browse({ environmentId, input: { partialPath: found } })
      : null,
  );
  const path =
    editedPath ??
    (found?.startsWith("~/")
      ? folder.data
        ? `${folder.data.parentPath}/cloud-agent.mjs`
        : ""
      : found) ??
    "";
  const [target, setTarget] = useState(agent.target);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(signIn);
  const formId = useId();
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const mutation = cloudAgentMutation(agent, path, target);
  const save = async () => {
    if (!mutation || saving || !readEnvironmentScope(environmentId, AuthProvidersManageScope))
      return;
    setSaving(true);
    const result = await persist(mutation);
    setSaving(false);
    if (result._tag === "Success") {
      setError(null);
      setSaved(true);
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : gt`The settings update failed.`);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <WizardPopup>
        <WizardHeader
          title={gt`Set up ${{ agent: agent.name }}`}
          description={
            saved
              ? null
              : agent.agent === "codex"
                ? gt`Install Node.js and Codex CLI on the T3 host. Save to check your ChatGPT sign-in.`
                : gt`Install Node.js and Hoplite CLI on the T3 host. Save to check your Hoplite MCP sign-in.`
          }
        />
        {saved ? (
          <ProviderWizardAuthenticationStep
            announceSuccess={false}
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={agent.instanceId}
            onFinish={() => {
              close();
              onAdded?.(agent.instanceId);
            }}
          />
        ) : (
          <>
            <WizardPanel>
              <form
                id={formId}
                className="grid gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  void save();
                }}
              >
                <div className="grid gap-1.5">
                  <Label htmlFor={formId + "-path"}>
                    <T>Cloud bridge on the T3 host</T>
                  </Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id={formId + "-path"}
                      size="sm"
                      spellCheck={false}
                      autoFocus={!path}
                      maxLength={4096}
                      value={path}
                      disabled={saving}
                      onChange={(event) => setPath(event.target.value)}
                    />
                    {local && window.desktopBridge?.pickFolder ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={saving}
                        onClick={async () => {
                          const folder = await window.desktopBridge?.pickFolder().catch(() => {
                            setError(gt`Couldn't open the folder picker`);
                          });
                          if (!folder) return;
                          setError(null);
                          setPath(
                            folder.replace(/[\\/]$/, "") +
                              (folder.includes("\\") ? "\\" : "/") +
                              "cloud-agent.mjs",
                          );
                        }}
                      >
                        <T>Choose folder</T>
                      </Button>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Use the absolute path to cloud-agent.mjs in the extracted frontend folder.
                    </T>
                  </p>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={formId + "-target"}>
                    {agent.agent === "codex"
                      ? gt`Codex Cloud environment ID`
                      : gt`Hoplite project ID`}
                  </Label>
                  <Input
                    id={formId + "-target"}
                    size="sm"
                    value={target}
                    maxLength={256}
                    spellCheck={false}
                    disabled={saving}
                    onChange={(event) => setTarget(event.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    {gt`Leave blank to detect the project from Git.`}
                  </p>
                </div>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Handoff sends the conversation and local changes, including untracked files.
                    Larger snapshots need approval to push a GitHub branch.
                  </T>
                </p>
                {!mutation && (path || target) ? (
                  <Alert variant="error">
                    <AlertDescription>
                      {gt`Enter an absolute path to cloud-agent.mjs and a valid ID or leave the ID blank.`}
                    </AlertDescription>
                  </Alert>
                ) : error || agent.problem ? (
                  <Alert variant="error">
                    <AlertDescription>{error ?? agent.problem}</AlertDescription>
                  </Alert>
                ) : null}
              </form>
            </WizardPanel>
            <WizardFooter>
              <Button size="sm" variant="ghost" onClick={close}>
                <T>Cancel</T>
              </Button>
              <Button size="sm" type="submit" form={formId} disabled={!mutation || saving}>
                <T>Save provider</T>
              </Button>
            </WizardFooter>
          </>
        )}
      </WizardPopup>
    </Dialog>
  );
}

export function CloudAgentControls({
  environmentId,
  chat,
  onAdded,
}: {
  environmentId: EnvironmentId;
  onAdded?: (id: CloudAgent["instanceId"]) => void;
  chat?: {
    threadId: ThreadId | null;
    projectId: ProjectId;
    composer: ComposerThreadTarget;
    transferFiles: boolean;
    focus: () => void;
  };
}) {
  const gt = useGT();
  const m = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const thread = useQuietThreadShell(
    chat?.threadId ? { environmentId, threadId: chat.threadId } : null,
  );
  const [setup, setSetup] = useState<CloudAgent["instanceId"] | null>(null);
  const [sending, setSending] = useState<CloudAgent["instanceId"] | null>(null);
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: true });
  if (!config?.settings?.providerInstances || (chat && !canOperate)) return null;
  if (thread && (thread.archivedAt || threadHandoffClosesComposer(thread.handoff))) return null;
  const agents = cloudAgents(config, thread, chat?.projectId).filter(
    (agent) =>
      (agent.editable &&
        canManage &&
        (!onAdded || !agent.instance || setup === agent.instanceId)) ||
      (chat && agent.ready),
  );
  if (!agents.length) return null;
  const selected = agents.find(
    (agent) => agent.instanceId === setup && agent.editable && canManage,
  );
  const running = threadRuntimeIsActive(thread?.runtime);
  const select = async (agent: CloudAgent) => {
    if (!chat || !agent.ready) {
      if (canManage && agent.editable) setSetup(agent.instanceId);
      return;
    }
    if (sending || running) return;
    const draft = useComposerDraftStore.getState().getComposerDraft(chat.composer);
    const selection = cloudModelSelection(
      agent,
      draft?.modelSelectionByProvider[agent.instanceId] ??
        (draft?.activeProvider ? draft.modelSelectionByProvider[draft.activeProvider] : null) ??
        thread?.modelSelection,
    );
    if (chat.threadId) {
      if (!thread || agent.current) return;
      setSending(agent.instanceId);
      const result = await start({
        environmentId,
        input: cloudHandoffInput(
          thread,
          agent,
          newMessageId(),
          m(cloudHandoffMessage),
          chat.transferFiles,
          "web",
          appAtomRegistry.get(
            environmentThreadDetails.quietThreadAtom({ environmentId, threadId: thread.id }),
          )?.projection,
          selection,
        ),
      });
      setSending(null);
      if (result._tag !== "Success") return;
    }
    useComposerDraftStore
      .getState()
      .setModelSelection(chat.composer, selection, { explicit: true, replaceOptions: true });
    chat.focus();
  };
  return (
    <div className="flex flex-wrap items-center gap-1 px-2 py-1.5">
      <CloudIcon aria-hidden className="size-3.5 text-muted-foreground" />
      <span className="mr-auto text-xs text-muted-foreground">
        {!chat ? gt`Cloud agents` : chat.threadId ? gt`Continue in` : gt`Start in`}
      </span>
      {agents.map((agent) => {
        const configure = !chat || !agent.ready;
        const label = configure
          ? gt`Set up ${{ agent: agent.name }}`
          : !chat?.threadId
            ? gt`Start a new chat with ${{ agent: agent.name }}`
            : running
              ? gt`Stop the current turn before handing off.`
              : chat.transferFiles
                ? gt`Send this conversation and local changes to ${{ agent: agent.name }}`
                : gt`Send this conversation to ${{ agent: agent.name }}`;
        return (
          <SharedTooltipTrigger
            key={agent.instanceId}
            label={label}
            render={
              <Button
                size="xs"
                variant="ghost"
                aria-label={label}
                disabled={
                  !!sending ||
                  (configure
                    ? !canManage || !agent.editable
                    : running || !!(chat?.threadId && (!thread || agent.current)))
                }
                onClick={() => void select(agent)}
              >
                {sending === agent.instanceId ? gt`Sending…` : agent.name}
              </Button>
            }
          />
        );
      })}
      {selected ? (
        <CloudAgentSetup
          agent={selected}
          signIn={!!chat && selected.needsSignIn}
          onAdded={onAdded}
          environmentId={environmentId}
          environmentLabel={config.environment.label}
          close={() => setSetup(null)}
        />
      ) : null}
    </div>
  );
}
