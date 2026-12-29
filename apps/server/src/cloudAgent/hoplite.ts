import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as AcpClient from "effect-acp/client";
import type { ContentBlock } from "effect-acp/compat";
import { AcpRequestError } from "effect-acp/errors";

import { StopReason } from "effect-acp/schema-v1";
import * as Schema from "effect/Schema";

import type { CloudTurn } from "./main.ts";

const validStop = Schema.is(StopReason);

export const runHoplite = Effect.fn("CloudAgent.runHoplite")(function* (
  turn: CloudTurn,
  prompt: ReadonlyArray<ContentBlock>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner
    .spawn(
      ChildProcess.make(
        "hoplite",
        ["acp", "--cwd", turn.cwd, ...(turn.target ? ["--project", turn.target] : [])],
        {
          cwd: turn.cwd,
          env: turn.env,
          extendEnv: false,
          stderr: "ignore",
          forceKillAfter: "5 seconds",
        },
      ),
    )
    .pipe(
      Effect.mapError(() =>
        AcpRequestError.internalError(
          "Install Hoplite CLI on the T3 host and sign in with hoplite login.",
        ),
      ),
    );

  return yield* Effect.gen(function* () {
    const client = yield* AcpClient.AcpClient;
    yield* client.agent.initialize({
      protocolVersion: 2,
      clientInfo: { name: "t3-code", version: "1" },
      clientCapabilities: {},
    });
    let active = false;
    let sessionId = turn.remoteId;
    yield* client.handleSessionUpdate((event) => {
      if (!active || event.sessionId !== sessionId) return Effect.void;
      switch (event.update.sessionUpdate) {
        case "agent_message_chunk":
        case "agent_thought_chunk":
        case "tool_call":
        case "tool_call_update":
        case "plan":
        case "usage_update":
          return turn.update(event.update);
        default:
          return Effect.void;
      }
    });
    yield* client.handleRequestPermission((request) =>
      active && request.sessionId === sessionId
        ? turn.permission(request)
        : Effect.succeed({ outcome: { outcome: "cancelled" as const } }),
    );
    if (sessionId) {
      yield* client.agent.loadSession({ sessionId, cwd: turn.cwd, mcpServers: [] });
    } else {
      const session = yield* client.agent.createSession({ cwd: turn.cwd, mcpServers: [] });
      sessionId = session.sessionId;
      yield* turn.remember(sessionId);
    }
    active = true;
    const id = sessionId;
    const response = yield* client.agent.prompt({ sessionId, prompt }).pipe(Effect.forkScoped);
    const result = yield* Fiber.join(response).pipe(
      Effect.onInterrupt(() =>
        client.agent
          .cancel({ sessionId: id })
          .pipe(Effect.andThen(Fiber.await(response)), Effect.timeout("5 seconds"), Effect.ignore),
      ),
    );
    if (result.error) return yield* AcpRequestError.internalError(result.error.message);
    if (!validStop(result.stopReason))
      return yield* AcpRequestError.internalError("Unexpected Hoplite stop reason.");
    return { stopReason: result.stopReason };
  }).pipe(Effect.provide(AcpClient.layerChildProcess(child)));
}, Effect.scoped);
