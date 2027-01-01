import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import * as ProcessRunner from "../processRunner.ts";
import { runHoplite } from "./hoplite.ts";
import type { HopliteMcp } from "./hopliteMcp.ts";
import type { CloudTurn } from "./main.ts";

const services = Layer.merge(ProcessRunner.layer, SecureRandom.layerWebCrypto).pipe(
  Layer.provideMerge(NodeServices.layer),
);

it.effect("follows only the submitted Hoplite run and cancels only its resumed turn", () =>
  Effect.gen(function* () {
    const threadId = "thread-1";
    const runId = "first";
    const output = { threadId, runId, id: "reply", role: "assistant", content: "Finished" };
    const resumed = yield* Deferred.make<void>();
    const requests: unknown[] = [];
    const updates: Array<Parameters<CloudTurn["update"]>[0]> = [];
    const mcp: HopliteMcp = {
      catalog: Effect.die("unexpected catalog lookup"),
      invoke: () => Effect.die("unexpected file upload"),
      api: (request) => {
        if (request.method === "POST") {
          requests.push(request);
          if (request.path === "/api/threads")
            return Effect.succeed({ thread: { id: threadId }, run: { id: runId } });
          if (request.path.endsWith("/stop")) return Effect.succeed({});
          return Effect.succeed({ message: { id: "queued" }, run: null });
        }
        if (request.path.endsWith("/messages"))
          return Effect.succeed({
            messages: [
              { ...output, runId: "older", id: "old", content: "Unrelated" },
              output,
              { ...output, content: "Fin" },
              { threadId, id: "queued", role: "user", content: "Again", runId: "second" },
            ],
          });
        if (request.path.endsWith("/activity"))
          return Effect.succeed({
            items: [
              {
                threadId,
                runId,
                id: "shell",
                kind: "tool",
                toolName: "exec_command",
                status: "completed",
                inputPreview: "git status",
                outputPreview: "clean",
              },
              {
                threadId,
                runId,
                id: "patch",
                kind: "tool",
                toolName: "apply_patch",
                status: "completed",
                inputPreview: "Update a.ts",
              },
            ],
            hasMore: false,
            nextCursor: null,
          });
        if (request.path.endsWith("/diff"))
          return Effect.succeed({
            diff: {
              threadId,
              files: [
                {
                  path: "a.ts",
                  state: "modified",
                  additions: 1,
                  deletions: 1,
                  patch: "@@ -1 +1 @@\n-old\n+new",
                },
              ],
            },
          });
        if (request.query?.runId === "second")
          return Deferred.succeed(resumed, undefined).pipe(Effect.andThen(Effect.never));
        return Effect.succeed({
          run: { runId, status: "completed", assistantMessage: { ...output, id: "live-reply" } },
        });
      },
    };
    let saved: string | undefined;
    const turn: CloudTurn = {
      agent: "hoplite",
      cwd: "/",
      target: "project",
      env: {},
      remoteId: undefined,
      model: "model-a",
      effort: "high",
      approve: () => Effect.die("unexpected approval"),
      remember: (id) =>
        Effect.sync(() => {
          saved = id;
        }),
      update: (event) =>
        Effect.sync(() => {
          updates.push(event);
        }),
    };
    const input = { text: "Start", attachments: [], publishedBranch: undefined };
    expect(yield* runHoplite(mcp, turn, input)).toEqual({ stopReason: "end_turn" });
    expect(saved).toBe(threadId);
    expect(updates.filter((event) => event.sessionUpdate === "agent_message_chunk")).toEqual([
      expect.objectContaining({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Finished" },
      }),
    ]);
    expect(updates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          toolCallId: "shell",
          kind: "execute",
          rawInput: { command: "git status" },
        }),
        expect.objectContaining({ toolCallId: "patch", rawInput: { input: "Update a.ts" } }),
        expect.objectContaining({
          kind: "edit",
          locations: [{ path: "a.ts" }],
          rawOutput: "@@ -1 +1 @@\n-old\n+new",
        }),
      ]),
    );
    const followUp = yield* runHoplite(
      mcp,
      { ...turn, remoteId: saved, model: "model-b", effort: "max" },
      { ...input, text: "Again" },
    ).pipe(Effect.forkScoped);
    yield* Deferred.await(resumed);
    yield* Fiber.interrupt(followUp);
    expect(requests).toMatchObject([
      {
        path: "/api/threads",
        body: {
          projectId: "project",
          model: "model-a",
          reasoning: { mode: "high" },
          autoMerge: false,
          prompt: "Start",
        },
      },
      {
        path: "/api/threads/thread-1/messages",
        body: { model: "model-b", metadata: { reasoning: { mode: "max" } }, content: "Again" },
      },
      { path: "/api/threads/thread-1/stop", body: { runId: "second" } },
    ]);
  }).pipe(Effect.scoped, Effect.provide(services)),
);
