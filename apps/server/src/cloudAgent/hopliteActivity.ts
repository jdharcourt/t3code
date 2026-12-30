import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { AcpRequestError } from "effect-acp/errors";

import type { HopliteMcp } from "./hopliteMcp.ts";
import type { CloudTurn } from "./main.ts";

const runId = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,255}$/));
const message = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  runId: Schema.optionalKey(Schema.NullOr(runId)),
  role: Schema.String,
  kind: Schema.optionalKey(Schema.String),
  content: Schema.String,
});
const decodeMessages = Schema.decodeUnknownEffect(
  Schema.Struct({
    messages: Schema.Array(message),
    nextCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
);
const decodeState = Schema.decodeUnknownEffect(
  Schema.Struct({
    run: Schema.Struct({
      runId,
      status: Schema.Literals(["queued", "running", "waiting", "completed", "cancelled", "failed"]),
      assistantMessage: Schema.NullOr(message),
    }),
  }),
);
const decodeActivity = Schema.decodeUnknownEffect(
  Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        threadId: Schema.String,
        runId: Schema.optionalKey(runId),
        kind: Schema.Literals(["tool", "thinking"]),
        status: Schema.String,
        toolCallId: Schema.optionalKey(Schema.String),
        toolName: Schema.optionalKey(Schema.String),
        description: Schema.optionalKey(Schema.String),
        completedAt: Schema.optionalKey(Schema.String),
        outputPreview: Schema.optionalKey(Schema.String),
        errorPreview: Schema.optionalKey(Schema.String),
      }),
    ),
    hasMore: Schema.Boolean,
    nextCursor: Schema.NullOr(Schema.String),
  }),
);

export const followHopliteRun = Effect.fn("Hoplite.followRun")(function* (
  mcp: HopliteMcp,
  turn: CloudTurn,
  threadId: string,
  initialRun: string | undefined,
  messageId: string | undefined,
  onAssigned: (runId: string) => void,
) {
  const path = `/api/threads/${threadId}`;
  const read = (suffix: string, query: Record<string, string | number>) =>
    mcp.api({ method: "GET", path: path + suffix, query }).pipe(
      Effect.retry({
        times: 2,
        schedule: Schedule.exponential("500 millis"),
        while: (error) => error.code === -32603,
      }),
    );
  const messages = (cursor?: string) =>
    read("/messages", { limit: 30, activityLimit: 0, ...(cursor ? { cursor } : {}) }).pipe(
      Effect.flatMap(decodeMessages),
    );
  let active = initialRun;
  const statusId = "hoplite-run";
  yield* turn.update({
    sessionUpdate: "tool_call",
    toolCallId: statusId,
    title: "Queued in Hoplite",
    kind: "other",
    status: "pending",
  });
  while (!active) {
    const page = yield* messages();
    active =
      page.messages.find((entry) => entry.threadId === threadId && entry.id === messageId)?.runId ??
      undefined;
    if (active) onAssigned(active);
    else yield* Effect.sleep("1 second");
  }
  const run = active;
  const seen = new Map<string, string>();
  const showMessage = Effect.fn("Hoplite.message")(function* (entry: typeof message.Type) {
    if (
      entry.threadId !== threadId ||
      (entry.runId && entry.runId !== run) ||
      entry.role !== "assistant" ||
      !entry.content
    )
      return;
    if (entry.kind && entry.kind !== "chat" && entry.kind !== "status") return;
    const previous = seen.get(entry.id) ?? "";
    if (previous === entry.content) return;
    const text = entry.content.startsWith(previous)
      ? entry.content.slice(previous.length)
      : entry.content;
    seen.set(entry.id, entry.content);
    yield* turn.update({
      sessionUpdate: entry.kind === "status" ? "agent_thought_chunk" : "agent_message_chunk",
      content: { type: "text", text },
      messageId: entry.id,
    });
  });
  const tools = new Map<string, string>();
  let cursor: string | undefined;
  const activity = Effect.fn("Hoplite.activity")(function* () {
    while (true) {
      const page = yield* read(`/runs/${run}/activity`, {
        pagination: "cursor",
        limit: 75,
        ...(cursor ? { cursor } : {}),
      }).pipe(Effect.flatMap(decodeActivity));
      for (const item of page.items) {
        if (item.threadId !== threadId || (item.runId && item.runId !== run)) continue;
        const id = item.toolCallId ?? item.id;
        const text = item.errorPreview ?? item.outputPreview;
        const failed = !!item.errorPreview || /^(failed|error|cancelled)$/.test(item.status);
        const done =
          failed ||
          !!item.completedAt ||
          /^(complete|completed|success|succeeded|done)$/.test(item.status);
        const fingerprint = [item.status, item.completedAt, item.description, text].join("\n");
        if (tools.get(id) === fingerprint) continue;
        const started = tools.has(id);
        tools.set(id, fingerprint);
        if (item.kind === "thinking") {
          if (item.description && !started)
            yield* turn.update({
              sessionUpdate: "agent_thought_chunk",
              content: { type: "text", text: item.description },
              messageId: item.id,
            });
          continue;
        }
        yield* turn.update({
          sessionUpdate: started ? "tool_call_update" : "tool_call",
          toolCallId: id,
          title: item.description || item.toolName || "Hoplite tool",
          kind: "other",
          status: failed ? "failed" : done ? "completed" : "in_progress",
          ...(text
            ? { content: [{ type: "content" as const, content: { type: "text" as const, text } }] }
            : {}),
        });
      }
      if (!page.hasMore) return;
      if (!page.nextCursor || cursor === page.nextCursor)
        return yield* AcpRequestError.internalError("Hoplite returned an invalid activity cursor.");
      cursor = page.nextCursor;
    }
  });
  let priorStatus = "queued";
  while (true) {
    const [{ run: state }, page] = yield* Effect.all(
      [
        read("/run-state", { runId: run }).pipe(Effect.flatMap(decodeState)),
        messages(),
        activity(),
      ],
      { concurrency: 3 },
    );
    if (state.runId !== run)
      return yield* AcpRequestError.internalError("Hoplite returned a different run.");
    const entries = page.messages.filter(
      (entry) => entry.runId === run && entry.threadId === threadId,
    );
    for (const entry of entries) yield* showMessage(entry);
    if (state.assistantMessage) yield* showMessage(state.assistantMessage);
    const status = state.status;
    if (status !== priorStatus) {
      const title = {
        queued: "Queued in Hoplite",
        running: "Running in Hoplite",
        completed: "Hoplite finished",
        failed: "Hoplite run failed",
        waiting: "Hoplite is waiting for input",
        cancelled: "Hoplite stopped",
      }[status];
      yield* turn.update({
        sessionUpdate: "tool_call_update",
        toolCallId: statusId,
        title,
        status:
          status === "failed"
            ? "failed"
            : status === "queued"
              ? "pending"
              : status === "running"
                ? "in_progress"
                : "completed",
      });
      priorStatus = status;
    }
    if (status === "failed")
      return yield* AcpRequestError.internalError(
        "The Hoplite run failed. Check the project’s setup and model access.",
      );
    if (status === "cancelled") return { stopReason: "cancelled" as const };
    if (status === "completed" || status === "waiting") return { stopReason: "end_turn" as const };
    yield* Effect.sleep("1500 millis");
  }
});
