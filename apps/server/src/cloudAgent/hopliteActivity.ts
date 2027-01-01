import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { AcpRequestError } from "effect-acp/errors";

import type { HopliteMcp } from "./hopliteMcp.ts";
import type { CloudTurn } from "./main.ts";
import { fileUpdate, preview, toolOutput } from "./transcript.ts";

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
        inputPreview: Schema.optionalKey(Schema.String),
        outputPreview: Schema.optionalKey(Schema.String),
        errorPreview: Schema.optionalKey(Schema.String),
      }),
    ),
    hasMore: Schema.Boolean,
    nextCursor: Schema.NullOr(Schema.String),
  }),
);

const decodeDiff = Schema.decodeUnknownEffect(
  Schema.Struct({
    diff: Schema.Struct({
      threadId: Schema.String,
      files: Schema.Array(
        Schema.Struct({
          path: Schema.String,
          state: Schema.optionalKey(Schema.String),
          additions: Schema.optionalKey(Schema.Number),
          deletions: Schema.optionalKey(Schema.Number),
          patch: Schema.optionalKey(Schema.String),
          truncatedReason: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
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
  let missing = 0;
  while (!active) {
    let page = yield* messages();
    const matches = (entry: typeof message.Type) =>
      entry.threadId === threadId && entry.id === messageId;
    let sent = page.messages.find(matches);
    const visited = new Set<string>();
    while (!sent && page.nextCursor && !visited.has(page.nextCursor) && visited.size < 100) {
      visited.add(page.nextCursor);
      page = yield* messages(page.nextCursor);
      sent = page.messages.find(matches);
    }
    if (!sent && ++missing >= 3)
      return yield* AcpRequestError.internalError(
        "Hoplite did not return the queued message. Check the thread before retrying.",
      );
    if (sent) missing = 0;
    active = sent?.runId ?? undefined;
    if (active) onAssigned(active);
    else yield* Effect.sleep("1 second");
  }
  const run = active;
  // Live and persisted copies can have different IDs. Match only across feeds.
  type Snapshot = { id: string; content: string; status: boolean };
  const history = new Map<string, Snapshot>();
  const live = new Map<string, Snapshot>();
  const showMessage = Effect.fn("Hoplite.message")(function* (
    entry: typeof message.Type,
    source: "history" | "live",
  ) {
    if (
      entry.threadId !== threadId ||
      (entry.runId && entry.runId !== run) ||
      entry.role !== "assistant" ||
      !entry.content
    )
      return;
    if (entry.kind && entry.kind !== "chat" && entry.kind !== "status") return;
    const status = entry.kind === "status";
    const [feed, other] = source === "history" ? [history, live] : [live, history];
    let snapshot = feed.get(entry.id);
    if (!snapshot) {
      snapshot = other.get(entry.id) ??
        Array.from(other.values()).findLast(
          (candidate) =>
            candidate.status === status &&
            (candidate.content.startsWith(entry.content) ||
              entry.content.startsWith(candidate.content)),
        ) ?? { id: entry.id, content: "", status };
      feed.set(entry.id, snapshot);
    }
    const previous = snapshot.content;
    if (previous.startsWith(entry.content)) return;
    const text = entry.content.startsWith(previous)
      ? entry.content.slice(previous.length)
      : entry.content;
    snapshot.content = entry.content;
    yield* turn.update({
      sessionUpdate: entry.kind === "status" ? "agent_thought_chunk" : "agent_message_chunk",
      content: { type: "text", text },
      messageId: snapshot.id,
    });
  });
  const tools = new Map<string, string>();
  const patches = new Map<string, string>();
  const showDiff = Effect.fn("Hoplite.diff")(function* () {
    // The diff endpoint is thread-wide, not a per-tool or per-run patch.
    const result = yield* mcp
      .api({ method: "GET", path: path + "/diff", query: { mode: "base" } })
      .pipe(
        Effect.flatMap(decodeDiff),
        Effect.timeout("4 seconds"),
        Effect.orElseSucceed(() => null),
      );
    if (!result || result.diff.threadId !== threadId) return;
    for (const file of result.diff.files) {
      const id = "hoplite-diff:" + file.path;
      const title = [
        "Thread changes:",
        file.state,
        file.path,
        file.additions !== undefined && file.deletions !== undefined
          ? `+${file.additions} -${file.deletions}`
          : "",
        file.truncatedReason,
      ]
        .filter(Boolean)
        .join(" ");
      const fingerprint = title + "\n" + (file.patch ?? "");
      if (patches.get(id) === fingerprint) continue;
      yield* turn.update({
        sessionUpdate: patches.has(id) ? "tool_call_update" : "tool_call",
        toolCallId: id,
        title,
        kind: file.state === "deleted" ? "delete" : "edit",
        status: "completed",
        ...fileUpdate(file.path, file.patch),
      });
      patches.set(id, fingerprint);
    }
  });
  let changed = false;
  let cursor: string | undefined;
  const activity = Effect.fn("Hoplite.activity")(function* () {
    let next = cursor;
    let pending = false;
    const visited = new Set<string>();
    while (true) {
      const page = yield* read(`/runs/${run}/activity`, {
        pagination: "cursor",
        limit: 75,
        ...(next ? { cursor: next } : {}),
      }).pipe(Effect.flatMap(decodeActivity));
      for (const item of page.items) {
        if (item.threadId !== threadId || (item.runId && item.runId !== run)) continue;
        const id = item.toolCallId ?? item.id;
        const input = preview(item.inputPreview);
        const text = preview([item.outputPreview, item.errorPreview].filter(Boolean).join("\n"));
        const failed = !!item.errorPreview || /^(failed|error|cancelled)$/.test(item.status);
        const done =
          failed ||
          !!item.completedAt ||
          /^(complete|completed|success|succeeded|done)$/.test(item.status);
        if (!done && item.kind === "tool") pending = true;
        const fingerprint = [
          item.status,
          item.completedAt,
          item.description,
          item.toolName,
          input,
          text,
        ].join("\n");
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
        const name = item.toolName ?? "";
        const execute = /^(exec|exec_command|shell|bash|terminal|run_command)$/i.test(name);
        if (done && (execute || /patch|edit|write|delete|move/i.test(name))) changed = true;
        yield* turn.update({
          sessionUpdate: started ? "tool_call_update" : "tool_call",
          toolCallId: id,
          title: [name, preview(item.description)].filter(Boolean).join(": ") || "Hoplite tool",
          kind: execute ? "execute" : /search/i.test(name) ? "search" : "other",
          status: failed ? "failed" : done ? "completed" : "in_progress",
          ...(input ? { rawInput: execute ? { command: input } : { input } } : {}),
          ...toolOutput([!execute && input, text].filter(Boolean).join("\n")),
        });
      }
      if (!page.hasMore) return;
      if (
        !page.nextCursor ||
        next === page.nextCursor ||
        visited.has(page.nextCursor) ||
        visited.size >= 1000
      )
        return yield* AcpRequestError.internalError("Hoplite returned an invalid activity cursor.");
      visited.add(page.nextCursor);
      next = page.nextCursor;
      if (!pending) cursor = next;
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
    if (changed || state.status === "completed" || state.status === "waiting") {
      changed = false;
      yield* showDiff();
    }
    for (const entry of entries) yield* showMessage(entry, "history");
    if (state.assistantMessage) yield* showMessage(state.assistantMessage, "live");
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
