import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AcpRequestError } from "effect-acp/errors";
import type { ToolKind } from "effect-acp/schema-v1";

import type { CloudTurn } from "./main.ts";
import { cloudModel, level, modelId } from "./models.ts";

import { fileUpdate, preview, toolOutput } from "./transcript.ts";

const decodeModels = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      models: Schema.Array(
        Schema.Struct({
          slug: modelId,
          display_name: Schema.String,
          visibility: Schema.String,
          default_reasoning_level: Schema.NullOr(level),
          supported_reasoning_levels: Schema.Array(Schema.Struct({ effort: level })),
        }),
      ),
    }),
  ),
);

export const codexModels = Effect.fn("CloudAgent.codexModels")(
  function* (cwd: string, env: NodeJS.ProcessEnv) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const command = Effect.fn("CloudAgent.codexInfo")(function* (args: string[], limit: number) {
      const child = yield* spawner.spawn(
        ChildProcess.make("codex", args, {
          cwd,
          env,
          extendEnv: false,
          stdin: "ignore",
          forceKillAfter: "1 second",
          ...(args[0] === "debug" ? { stderr: "ignore" as const } : {}),
        }),
      );
      const text = yield* child.all.pipe(
        Stream.decodeText(),
        Stream.runFold(
          () => "",
          (value, chunk) => value + chunk.slice(0, limit - value.length),
        ),
      );
      return (yield* child.exitCode) === 0 ? text : "";
    }, Effect.scoped);
    const [account, json] = yield* Effect.all(
      [
        command(["login", "status"], 8192),
        command(["debug", "models", "--bundled"], 8 * 1024 * 1024),
      ],
      { concurrency: 2 },
    );
    if (!/Logged in using ChatGPT\b/i.test(account))
      return yield* AcpRequestError.authRequired(
        "Sign in with ChatGPT in Codex Cloud settings. An API key cannot run cloud tasks.",
      );
    const { models } = yield* decodeModels(json);
    return models
      .filter((model) => model.visibility === "list")
      .map((model) =>
        cloudModel(
          model.slug,
          model.display_name,
          model.supported_reasoning_levels.map(({ effort }) => effort),
          model.default_reasoning_level ?? "",
        ),
      );
  },
  Effect.timeout("10 seconds"),
  Effect.mapError((error) =>
    error._tag === "AcpRequestError"
      ? error
      : AcpRequestError.internalError(
          "Could not read the Codex Cloud models. Install the latest Codex CLI on the T3 host.",
        ),
  ),
);

const Event = Schema.Struct({
  type: Schema.String,
  thread_id: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
  item: Schema.optional(
    Schema.Struct({
      id: Schema.String,
      type: Schema.String,
      text: Schema.optional(Schema.String),
      status: Schema.optional(Schema.String),
      command: Schema.optional(Schema.String),
      aggregated_output: Schema.optional(Schema.String),
      exit_code: Schema.optional(Schema.NullOr(Schema.Number)),
      changes: Schema.optional(
        Schema.Array(
          Schema.Struct({
            path: Schema.String,
            kind: Schema.optional(Schema.String),
            diff: Schema.optional(Schema.String),
            patch: Schema.optional(Schema.String),
          }),
        ),
      ),
      arguments: Schema.optional(Schema.Unknown),
      progress: Schema.optional(Schema.String),
      result: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            content: Schema.optional(Schema.Array(Schema.Unknown)),
            structured_content: Schema.optional(Schema.Unknown),
          }),
        ),
      ),
      error: Schema.optional(Schema.NullOr(Schema.Struct({ message: Schema.String }))),
      name: Schema.optional(Schema.String),
      server: Schema.optional(Schema.String),
      tool: Schema.optional(Schema.String),
      query: Schema.optional(Schema.String),
      items: Schema.optional(
        Schema.Array(Schema.Struct({ text: Schema.String, completed: Schema.Boolean })),
      ),
    }),
  ),
});
const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(Event));

export const runCodex = Effect.fn("CloudAgent.runCodex")(function* (
  turn: CloudTurn,
  prompt: string,
  images: ReadonlyArray<{ bytes: Uint8Array; extension: string }>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const args = ["exec", ...(turn.remoteId ? ["resume"] : []), "--cloud"];
  if (!(yield* fs.exists(path.join(turn.cwd, ".git")))) args.push("--skip-git-repo-check");
  if (images.length) {
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cloud-images-" });
    for (const [index, image] of images.entries()) {
      const file = path.join(directory, `attachment-${index}.${image.extension}`);
      yield* fs.writeFile(file, image.bytes, { flag: "wx", mode: 0o600 });
      args.push("--image", file);
    }
  }
  args.push("--model", turn.model);
  if (turn.effort) args.push("-c", `model_reasoning_effort="${turn.effort}"`);
  args.push("--json");
  if (turn.remoteId) args.push(turn.remoteId);
  else if (turn.target) args.push("--env", turn.target);
  args.push("-");
  const child = yield* spawner
    .spawn(
      ChildProcess.make("codex", args, {
        cwd: turn.cwd,
        env: turn.env,
        extendEnv: false,
        stdin: Stream.encodeText(Stream.make(prompt)),
        stderr: "ignore",
        killSignal: "SIGINT",
        forceKillAfter: "5 seconds",
      }),
    )
    .pipe(
      Effect.mapError(() =>
        AcpRequestError.internalError(
          "Install Codex CLI on the T3 host and sign in with codex login.",
        ),
      ),
    );

  let thread = turn.remoteId;
  let completed = false;
  let failure: string | undefined;
  const started = new Set<string>();
  const messages = new Map<string, string>();
  yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(
      Effect.fn("CloudAgent.codexEvent")(function* (line) {
        if (!line.trim()) return;
        const event = yield* decodeEvent(line).pipe(
          Effect.mapError(() =>
            AcpRequestError.internalError(
              "Codex Cloud returned an invalid event. Update your Codex CLI.",
            ),
          ),
        );
        if (event.type === "thread.started") {
          if (!event.thread_id || (thread && thread !== event.thread_id)) {
            return yield* AcpRequestError.internalError(
              "Codex returned an unexpected cloud thread.",
            );
          }
          thread = event.thread_id;
          yield* turn.remember(thread);
          return;
        }
        if (event.type === "turn.completed") {
          completed = true;
          return;
        }
        if (event.type === "turn.failed" || event.type === "error") {
          failure =
            event.error?.message ?? event.message ?? "Codex Cloud failed to complete this turn.";
          if (event.type === "turn.failed")
            return yield* AcpRequestError.internalError(failure.slice(0, 1000));
          return;
        }
        const item = event.item;
        if (!item || !event.type.startsWith("item.")) return;
        if (item.type === "agent_message" || item.type === "reasoning") {
          if (!item.text) return;
          const previous = messages.get(item.id) ?? "";
          const text = item.text.startsWith(previous)
            ? item.text.slice(previous.length)
            : item.text;
          messages.set(item.id, item.text);
          if (text)
            yield* turn.update({
              sessionUpdate:
                item.type === "agent_message" ? "agent_message_chunk" : "agent_thought_chunk",
              content: { type: "text", text },
              messageId: item.id,
            });
          return;
        }
        if (item.type === "todo_list" && item.items) {
          yield* turn.update({
            sessionUpdate: "plan",
            entries: item.items.map((todo) => ({
              content: todo.text,
              priority: "medium",
              status: todo.completed ? "completed" : "pending",
            })),
          });
          return;
        }
        if (item.type === "error") {
          if (item.text) failure = item.text;
          return;
        }
        const failed =
          item.status === "failed" ||
          !!item.error ||
          (item.exit_code != null && item.exit_code !== 0);
        const status = failed
          ? "failed"
          : event.type === "item.completed"
            ? "completed"
            : "in_progress";
        if (item.type === "file_change" && item.changes?.length) {
          for (const change of item.changes) {
            const id = `${item.id}:${change.path}`;
            yield* turn.update({
              sessionUpdate: started.has(id) ? "tool_call_update" : "tool_call",
              toolCallId: id,
              kind: change.kind === "delete" ? "delete" : "edit",
              title: `${change.kind ?? "edit"} ${change.path}`,
              status,
              ...fileUpdate(change.path, change.diff ?? change.patch),
            });
            started.add(id);
          }
          return;
        }
        const kind: ToolKind =
          item.type === "command_execution"
            ? "execute"
            : item.type === "web_search"
              ? "search"
              : "other";
        const command = preview(item.command);
        const title =
          command ??
          item.query ??
          item.name ??
          (item.tool
            ? [item.server, item.tool].filter(Boolean).join(" / ")
            : item.type.replaceAll("_", " "));
        const input = preview(item.arguments);
        const output = preview(
          item.error?.message ??
            item.aggregated_output ??
            item.result?.structured_content ??
            item.result?.content ??
            item.progress,
        );
        yield* turn.update({
          sessionUpdate: started.has(item.id) ? "tool_call_update" : "tool_call",
          toolCallId: item.id,
          kind,
          title: title.slice(0, 2000),
          status,
          ...(command ? { rawInput: { command } } : input ? { rawInput: { input } } : {}),
          ...(item.exit_code != null
            ? { rawOutput: { exitCode: item.exit_code, output: output ?? "" } }
            : {}),
          ...toolOutput(preview([input, output].filter(Boolean).join("\n"))),
        });
        started.add(item.id);
      }),
    ),
  );
  const code = yield* child.exitCode;
  if (code !== 0 || !completed || !thread) {
    return yield* AcpRequestError.internalError(
      failure?.slice(0, 1000) ??
        "Codex Cloud stopped before completing the turn. Check codex login, CLI version and the saved cloud environment on the T3 host.",
    );
  }
  return { stopReason: "end_turn" as const };
}, Effect.scoped);
