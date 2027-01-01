import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { runCodex } from "./codex.ts";
import type { CloudTurn } from "./main.ts";

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "streams Codex commands, MCP results and each file separately, without guessing missing patches",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped();
      const updates: Array<Parameters<CloudTurn["update"]>[0]> = [];
      const events = [
        { type: "thread.started", thread_id: "cloud" },
        { type: "item.started", item: { id: "cmd", type: "command_execution", command: "ls" } },
        {
          type: "item.completed",
          item: {
            id: "cmd",
            type: "command_execution",
            command: "ls",
            aggregated_output: "a.ts",
            exit_code: 0,
          },
        },
        {
          type: "item.completed",
          item: {
            id: "lookup",
            type: "mcp_tool_call",
            server: "docs",
            tool: "find",
            arguments: { q: "test" },
            result: { content: [{ type: "text", text: "found" }] },
            error: null,
          },
        },
        {
          type: "item.completed",
          item: {
            id: "patch",
            type: "file_change",
            changes: [
              { path: "a.ts", kind: "update", diff: "@@ -1 +1 @@\n-a\n+b" },
              { path: "old.ts", kind: "delete" },
            ],
          },
        },
        { type: "turn.completed" },
      ];
      yield* fs.writeFileString(
        cwd + "/codex",
        "#!/bin/sh\nread -r prompt\nprintf '%s\\n' " +
          events.map((event) => "'" + JSON.stringify(event) + "'").join(" ") +
          "\n",
      );
      yield* fs.chmod(cwd + "/codex", 0o700);
      yield* runCodex(
        {
          agent: "codex",
          cwd,
          target: "",
          remoteId: undefined,
          env: { PATH: cwd },
          model: "test",
          effort: "",
          approve: () => Effect.die("unexpected approval"),
          remember: () => Effect.void,
          update: (event) =>
            Effect.sync(() => {
              updates.push(event);
            }),
        },
        "start",
        [],
      );
      expect(updates).toMatchObject([
        { sessionUpdate: "tool_call", kind: "execute", status: "in_progress" },
        { sessionUpdate: "tool_call_update", rawOutput: { exitCode: 0, output: "a.ts" } },
        {
          title: "docs / find",
          content: [{ content: { text: expect.stringContaining("found") } }],
        },
        { kind: "edit", locations: [{ path: "a.ts" }], rawOutput: "@@ -1 +1 @@\n-a\n+b" },
        { kind: "delete", locations: [{ path: "old.ts" }] },
      ]);
      expect(updates[4]).not.toHaveProperty("rawOutput");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
