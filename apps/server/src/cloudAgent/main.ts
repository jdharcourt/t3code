import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as References from "effect/References";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcServer from "effect/rpc/RpcServer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as Acp from "effect-acp/compat";
import { AcpRequestError, type AcpError } from "effect-acp/errors";
import { makeAcpPatchedProtocol, type AcpPatchedProtocol } from "effect-acp/protocol";
import * as V1 from "effect-acp/schema-v1";

import * as ProcessRunner from "../processRunner.ts";
import { codexModels, runCodex } from "./codex.ts";
import { runHoplite } from "./hoplite.ts";
import { makeHopliteMcp } from "./hopliteMcp.ts";
import { cloudOptions, type CloudModel } from "./models.ts";
import { cloudPrompt } from "./prompt.ts";

const remoteIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const Session = Schema.fromJsonString(
  Schema.Struct({
    agent: Schema.Literals(["codex", "hoplite"]),
    target: Schema.String,
    cwd: Schema.String,
    owner: Schema.String,
    remoteId: Schema.String.check(Schema.isPattern(remoteIdPattern)),
  }),
);
const readSession = Schema.decodeUnknownEffect(Session);
const writeSession = Schema.encodeEffect(Session);
const newSession = Schema.decodeUnknownEffect(V1.NewSessionRequest);
const loadSession = Schema.decodeUnknownEffect(V1.LoadSessionRequest);
const setModel = Schema.decodeUnknownEffect(Acp.SetSessionModelRequest);
const prompts = RpcGroup.make(
  Rpc.make("session/prompt", {
    payload: V1.PromptRequest,
    success: V1.PromptResponse,
    error: V1.Error,
  }),
);
const setOption = Schema.decodeUnknownEffect(V1.SetSessionConfigOptionRequest);
const decodeConsent = Schema.decodeUnknownOption(
  Schema.Struct({
    action: Schema.Literal("accept"),
    content: Schema.Struct({ choice: Schema.String }),
  }),
);
const isCancel = Schema.is(V1.CancelNotification);

export type CloudTurn = Omit<typeof Session.Type, "owner" | "remoteId"> & {
  remoteId: string | undefined;
  env: NodeJS.ProcessEnv;
  update: (update: Acp.SessionUpdate | V1.SessionUpdate) => Effect.Effect<void, AcpError>;
  model: string;
  effort: string;
  approve: (
    message: string,
    action: "Push snapshot" | "Create project",
  ) => Effect.Effect<boolean, AcpError>;
  remember: (id: string) => Effect.Effect<void, AcpError>;
};

const bridge = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  const args = yield* stdio.args;
  const login = args.at(-1);
  const signingIn = login === "--login" || login === "--device-auth";
  const [agent, target = "", ...extra] = signingIn ? args.slice(0, -1) : args;
  if (
    (agent !== "codex" && agent !== "hoplite") ||
    (agent === "hoplite" && login === "--device-auth") ||
    (target && !remoteIdPattern.test(target)) ||
    extra.length
  ) {
    return yield* AcpRequestError.invalidParams(
      "Expected codex or hoplite and an optional cloud environment or project ID.",
    );
  }
  const context = yield* Effect.context<
    | NodeServices.NodeServices
    | SecureRandom.SecureRandom
    | ProcessRunner.ProcessRunner
    | Scope.Scope
  >();
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const host = yield* HostProcess.Environment;
  const owner = host.T3CODE_THREAD_ID ?? "";
  const storage = path.join(
    yield* HostProcess.HomeDirectory,
    ".local",
    "share",
    "t3-code",
    "cloud-sessions",
  );
  const env = Object.fromEntries(
    Object.entries(host).filter(
      ([key]) =>
        /^(?:PATH|HOME|USER|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|PATHEXT|TEMP|TMP|TMPDIR|LANG|LC_ALL|XDG_CONFIG_HOME|XDG_DATA_HOME|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|DISPLAY|WAYLAND_DISPLAY|HTTPS?_PROXY|NO_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/i.test(
          key,
        ) || (agent === "codex" ? key === "CODEX_HOME" : key === "HOPLITE_API_KEY"),
    ),
  );
  const name = agent === "codex" ? "Codex Cloud" : "Hoplite";
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  if (signingIn) {
    const result = yield* spawner.exitCode(
      ChildProcess.make(
        agent,
        agent === "hoplite"
          ? ["mcp", "start"]
          : login === "--device-auth"
            ? ["login", login]
            : ["login"],
        {
          env,
          extendEnv: false,
          stdin: "inherit",
          stdout: "inherit",
          stderr: "inherit",
        },
      ),
    );
    if (result !== 0) return yield* AcpRequestError.authRequired();
    return;
  }
  const hoplite = yield* makeHopliteMcp;
  const sessions = new Map<
    string,
    {
      cwd: string;
      models: ReadonlyArray<CloudModel>;
      model: CloudModel;
      effort: string;
      transfer: boolean;
      remoteId: string | undefined;
      cancel?: Deferred.Deferred<void>;
    }
  >();
  let transport: AcpPatchedProtocol;

  const handle = Effect.fn("CloudAgent.request")(function* (method: string, input: unknown) {
    if (method === "initialize") {
      return {
        protocolVersion: 1,
        agentInfo: { name, version: "1.0.0" },
        authMethods: [
          {
            type: "terminal",
            id: `${agent}-login`,
            name: agent === "codex" ? "ChatGPT" : "Hoplite",
            args: ["--login"],
          },
          ...(agent === "codex"
            ? [
                {
                  type: "terminal",
                  id: "codex-device",
                  name: "ChatGPT (device code)",
                  args: ["--device-auth"],
                },
              ]
            : []),
        ],
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { embeddedContext: true, image: true },
        },
      };
    }
    if (method === "session/new" || method === "session/load") {
      const request =
        method === "session/new" ? yield* newSession(input) : yield* loadSession(input);
      if (
        !path.isAbsolute(request.cwd) ||
        request.cwd.length > 4096 ||
        request.cwd.includes("\0")
      ) {
        return yield* AcpRequestError.invalidParams("Expected an absolute working directory.");
      }
      const cwd = yield* fs.realPath(request.cwd);
      const sessionId = "sessionId" in request ? request.sessionId : yield* random.uuidV4();
      if (
        typeof sessionId !== "string" ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(sessionId) ||
        sessions.get(sessionId)?.cancel
      ) {
        return yield* AcpRequestError.invalidParams("Invalid or busy cloud session.");
      }
      let remoteId: string | undefined;
      if (method === "session/load") {
        const saved = yield* fs.readFileString(path.join(storage, sessionId)).pipe(
          Effect.flatMap(readSession),
          Effect.mapError(() =>
            AcpRequestError.invalidParams("The cloud session is unavailable on this host."),
          ),
        );
        if (
          saved.cwd !== cwd ||
          saved.agent !== agent ||
          saved.target !== target ||
          saved.owner !== owner
        ) {
          return yield* AcpRequestError.invalidParams(
            "This cloud session belongs to another thread, worktree or environment.",
          );
        }
        remoteId = saved.remoteId;
      }
      const models = yield* agent === "codex" ? codexModels(cwd, env) : hoplite.catalog;
      const model = models[0];
      if (!model)
        return yield* AcpRequestError.internalError(`${name} did not return any available models.`);
      const session = {
        cwd,
        models,
        model,
        effort: model._meta.reasoningEffort,
        transfer: false,
        remoteId,
      };
      sessions.set(sessionId, session);
      yield* transport.notify("session/update", {
        sessionId,
        update: { sessionUpdate: "available_commands_update", availableCommands: [] },
      });
      return {
        ...(method === "session/new" ? { sessionId } : {}),
        models: { currentModelId: model.modelId, availableModels: models },
        configOptions: cloudOptions(session),
      };
    }
    if (method === "session/set_model" || method === "session/set_config_option") {
      const request =
        method === "session/set_model" ? yield* setModel(input) : yield* setOption(input);
      const session = sessions.get(request.sessionId);
      if (!session || session.cancel)
        return yield* AcpRequestError.invalidParams("Unknown or busy cloud session.");
      const { configId, value } =
        "modelId" in request ? { configId: "model", value: request.modelId } : request;
      if (configId === "model") {
        const model = session.models.find((m) => m.modelId === value);
        if (!model) return yield* AcpRequestError.invalidParams("Unknown cloud model.");
        if (session.model !== model) {
          session.model = model;
          session.effort = model._meta.reasoningEffort;
        }
      } else if (
        configId === "reasoningEffort" &&
        typeof value === "string" &&
        session.model._meta.reasoningEfforts.some((level) => level.value === value)
      ) {
        session.effort = value;
      } else if (configId === "includeLocalChanges" && typeof value === "boolean") {
        session.transfer = value;
      } else {
        return yield* AcpRequestError.invalidParams("Unsupported option for this cloud model.");
      }
      return method === "session/set_model" ? {} : { configOptions: cloudOptions(session) };
    }
    return yield* AcpRequestError.methodNotFound(method);
  });

  const run = Effect.fn("CloudAgent.run")(function* ({ sessionId, prompt }: V1.PromptRequest) {
    const session = sessions.get(sessionId);
    if (!session || session.cancel)
      return yield* AcpRequestError.invalidParams("Unknown or busy cloud session.");
    const cancel = yield* Deferred.make<void>();
    session.cancel = cancel;
    const turn: CloudTurn = {
      agent,
      target,
      env,
      cwd: session.cwd,
      remoteId: session.remoteId,
      model: session.model.modelId,
      effort: session.effort,
      update: (update) => transport.notify("session/update", { sessionId, update }),
      approve: (message, action) =>
        transport
          .request("elicitation/create", {
            mode: "form",
            sessionId,
            message,
            requestedSchema: {
              type: "object",
              required: ["choice"],
              properties: {
                choice: {
                  type: "string",
                  title: action === "Push snapshot" ? "GitHub snapshot" : "Hoplite project",
                  enum: ["Cancel handoff", action],
                },
              },
            },
          } satisfies V1.CreateElicitationRequest)
          .pipe(
            Effect.map((response) => {
              const result = decodeConsent(response);
              return result._tag === "Some" && result.value.content.choice === action;
            }),
            Effect.mapError(() =>
              AcpRequestError.internalError(
                "This client could not confirm the handoff. No action was taken.",
              ),
            ),
          ),
      remember: Effect.fn("CloudAgent.remember")(
        function* (remoteId) {
          if (!remoteIdPattern.test(remoteId))
            return yield* AcpRequestError.invalidParams("Invalid remote session ID.");
          if (session.remoteId === remoteId) return;
          const json = yield* writeSession({ agent, target, cwd: session.cwd, owner, remoteId });
          yield* fs.makeDirectory(storage, { recursive: true, mode: 0o700 });
          yield* fs.writeFileString(path.join(storage, sessionId), json, {
            mode: 0o600,
            flag: "wx",
          });
          session.remoteId = remoteId;
        },
        Effect.mapError(() =>
          AcpRequestError.internalError("Could not save the cloud session ID on the T3 host."),
        ),
      ),
    };
    return yield* Effect.gen(function* () {
      const transfer = session.transfer;
      if (transfer) {
        session.transfer = false;
        yield* turn.update({
          sessionUpdate: "config_option_update",
          configOptions: cloudOptions(session),
        });
      }
      const prepared = yield* cloudPrompt(turn, prompt, transfer);
      return prepared.attachments !== undefined
        ? yield* runHoplite(hoplite, turn, prepared)
        : yield* runCodex(turn, prepared.text, prepared.images);
    }).pipe(
      Effect.raceFirst(
        Deferred.await(cancel).pipe(Effect.as({ stopReason: "cancelled" as const })),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          delete session.cancel;
        }),
      ),
    );
  });

  transport = yield* makeAcpPatchedProtocol({
    stdio,
    serverRequestMethods: new Set(prompts.requests.keys()),
    onExtRequest: (method, input) =>
      handle(method, input).pipe(
        Effect.provide(context),
        Effect.mapError((error) => {
          if (error._tag === "AcpRequestError") return error;
          if (error._tag === "SchemaError")
            return AcpRequestError.invalidParams("Invalid cloud request.");
          return AcpRequestError.internalError(
            `${name} could not complete this request. Check the CLI and project on the T3 host.`,
          );
        }),
      ),
    onNotification: (event) => {
      if (event.method !== "session/cancel" || !isCancel(event.params)) return Effect.void;
      const cancel = sessions.get(event.params.sessionId)?.cancel;
      return cancel ? Deferred.succeed(cancel, undefined).pipe(Effect.asVoid) : Effect.void;
    },
  });
  yield* RpcServer.make(prompts, { disableFatalDefects: true }).pipe(
    Effect.provideService(RpcServer.Protocol, transport.serverProtocol),
    Effect.provide(
      prompts.toLayer({
        "session/prompt": (request) =>
          run(request).pipe(
            Effect.provide(context),
            Effect.mapError((error) => {
              if (error._tag === "AcpRequestError")
                return { code: error.code, message: error.message };
              if (error._tag === "ProcessOutputLimitError")
                return { code: -32602, message: "The worktree exceeds the 32 MiB transfer limit." };
              return {
                code: -32603,
                message: `${name} could not complete the turn. Check the CLI and project on the T3 host.`,
              };
            }),
          ),
      }),
    ),
    Effect.forkScoped,
  );
  yield* Stream.runDrain(transport.incoming);
});

NodeRuntime.runMain(
  bridge.pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        ProcessRunner.layer,
        SecureRandom.layerWebCrypto,
        Layer.succeed(References.MinimumLogLevel, "None"),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  ),
);
