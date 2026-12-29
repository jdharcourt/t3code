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
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as Acp from "effect-acp/compat";
import { AcpRequestError, type AcpError } from "effect-acp/errors";
import { makeAcpPatchedProtocol, type AcpPatchedProtocol } from "effect-acp/protocol";
import * as V1 from "effect-acp/schema-v1";

import * as ProcessRunner from "../processRunner.ts";
import { runCodex } from "./codex.ts";
import { runHoplite } from "./hoplite.ts";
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
const decodePermission = Schema.decodeUnknownEffect(V1.RequestPermissionResponse);
const approvedSnapshot = Schema.is(
  Schema.Struct({
    action: Schema.Literal("accept"),
    content: Schema.Struct({ snapshot: Schema.Literal("Push snapshot") }),
  }),
);
const isCancel = Schema.is(V1.CancelNotification);

export type CloudTurn = Omit<typeof Session.Type, "owner" | "remoteId"> & {
  remoteId: string | undefined;
  env: NodeJS.ProcessEnv;
  update: (update: Acp.SessionUpdate | V1.SessionUpdate) => Effect.Effect<void, AcpError>;
  permission: (
    request: Omit<Acp.RequestPermissionRequest, "sessionId">,
  ) => Effect.Effect<Acp.RequestPermissionResponse, AcpError>;
  approveSnapshot: (title: string) => Effect.Effect<boolean, AcpError>;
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
    NodeServices.NodeServices | SecureRandom.SecureRandom | ProcessRunner.ProcessRunner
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
      ChildProcess.make(agent, login === "--device-auth" ? ["login", login] : ["login"], {
        env,
        extendEnv: false,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      }),
    );
    if (result !== 0) return yield* AcpRequestError.authRequired();
    return;
  }
  const checkAccount = Effect.fn("CloudAgent.checkAccount")(
    function* (cwd: string) {
      const child = yield* spawner.spawn(
        ChildProcess.make(agent, agent === "codex" ? ["login", "status"] : ["auth", "status"], {
          cwd,
          env,
          extendEnv: false,
          stdin: "ignore",
          forceKillAfter: "1 second",
        }),
      );
      const signedIn =
        agent === "codex"
          ? yield* child.all.pipe(
              Stream.decodeText(),
              Stream.runFold(
                () => "",
                (text, chunk) => text + chunk.slice(0, 8192 - text.length),
              ),
              Effect.map((output) => /Logged in using ChatGPT\b/i.test(output)),
            )
          : yield* Stream.runDrain(child.all).pipe(Effect.as(true));
      if ((yield* child.exitCode) !== 0 || !signedIn)
        return yield* AcpRequestError.authRequired(
          agent === "codex"
            ? "Sign in with ChatGPT in Codex Cloud settings. An API key cannot run cloud tasks."
            : "Check your connection and sign in to your Hoplite workspace in provider settings.",
        );
    },
    Effect.scoped,
    Effect.timeout("10 seconds"),
    Effect.mapError((error) =>
      error._tag === "AcpRequestError"
        ? error
        : AcpRequestError.internalError(
            error._tag === "TimeoutError"
              ? `${name} account check timed out. Check the connection on the T3 host.`
              : `Install the ${agent} CLI on the T3 host and make it available on PATH.`,
          ),
    ),
  );
  const sessions = new Map<
    string,
    {
      cwd: string;
      model: string;
      remoteId: string | undefined;
      cancel?: Deferred.Deferred<void>;
    }
  >();
  const models = [
    { modelId: "cloud", name },
    { modelId: "cloud-worktree", name: `${name} with local changes` },
  ];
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
      yield* checkAccount(cwd);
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
      sessions.set(sessionId, { cwd, model: "cloud", remoteId });
      yield* transport.notify("session/update", {
        sessionId,
        update: { sessionUpdate: "available_commands_update", availableCommands: [] },
      });
      return {
        ...(method === "session/new" ? { sessionId } : {}),
        models: { currentModelId: "cloud", availableModels: models },
      };
    }
    if (method === "session/set_model") {
      const request = yield* setModel(input);
      const session = sessions.get(request.sessionId);
      if (
        !session ||
        session.cancel ||
        !models.some((model) => model.modelId === request.modelId)
      ) {
        return yield* AcpRequestError.invalidParams("Unknown model or unavailable cloud session.");
      }
      session.model = request.modelId;
      return {};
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
      update: (update) => transport.notify("session/update", { sessionId, update }),
      approveSnapshot: (message) =>
        transport
          .request("elicitation/create", {
            mode: "form",
            sessionId,
            message,
            requestedSchema: {
              type: "object",
              required: ["snapshot"],
              properties: {
                snapshot: {
                  type: "string",
                  title: "GitHub snapshot",
                  enum: ["Cancel handoff", "Push snapshot"],
                },
              },
            },
          } satisfies V1.CreateElicitationRequest)
          .pipe(
            Effect.map(approvedSnapshot),
            Effect.mapError(() =>
              AcpRequestError.internalError(
                "This client could not confirm the GitHub push. No branch was pushed.",
              ),
            ),
          ),
      permission: (request) =>
        transport.request("session/request_permission", { ...request, sessionId }).pipe(
          Effect.flatMap(decodePermission),
          Effect.mapError(() =>
            AcpRequestError.internalError("Could not verify the permission response."),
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
      const prepared = yield* cloudPrompt(turn, prompt, session.model === "cloud-worktree");
      const result = Array.isArray(prepared)
        ? yield* runHoplite(turn, prepared)
        : yield* runCodex(turn, prepared.text, prepared.images);
      session.model = "cloud";
      return result;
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
