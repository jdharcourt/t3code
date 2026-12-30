import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AcpRequestError } from "effect-acp/errors";

import { ProcessRunner } from "../processRunner.ts";
import { followHopliteRun } from "./hopliteActivity.ts";
import { uploadHopliteAttachments } from "./hopliteAttachments.ts";
import type { HopliteMcp } from "./hopliteMcp.ts";
import type { CloudTurn } from "./main.ts";
import type { HopliteAttachment } from "./prompt.ts";
import { githubRemote } from "./workspace.ts";

const id = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,255}$/));
const decodeProjects = Schema.decodeUnknownEffect(
  Schema.Struct({
    projects: Schema.Array(
      Schema.Struct({
        id,
        hidden: Schema.optionalKey(Schema.Boolean),
        repos: Schema.optionalKey(Schema.Array(Schema.Struct({ repoFullName: Schema.String }))),
      }),
    ),
    nextCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
);
const decodeRepositories = Schema.decodeUnknownEffect(
  Schema.Struct({
    repositories: Schema.Array(Schema.Struct({ id: Schema.String, fullName: Schema.String })),
  }),
);
const decodeProject = Schema.decodeUnknownEffect(
  Schema.Struct({
    project: Schema.Struct({
      id,
      repos: Schema.Array(Schema.Struct({ repoFullName: Schema.String })),
    }),
  }),
);
const decodeStart = Schema.decodeUnknownEffect(
  Schema.Struct({
    thread: Schema.optionalKey(
      Schema.Struct({ id, latestRunId: Schema.optionalKey(Schema.NullOr(id)) }),
    ),
    run: Schema.optionalKey(Schema.NullOr(Schema.Struct({ id }))),
    message: Schema.optionalKey(
      Schema.NullOr(Schema.Struct({ id, runId: Schema.optionalKey(Schema.NullOr(id)) })),
    ),
  }),
);

const resolveHopliteProject = Effect.fn("Hoplite.resolveProject")(function* (
  mcp: HopliteMcp,
  turn: CloudTurn,
) {
  if (turn.target) return { projectId: turn.target, repo: undefined };
  const runner = yield* ProcessRunner;
  const origin = yield* runner.run({
    command: "git",
    args: ["remote", "get-url", "origin"],
    cwd: turn.cwd,
    env: { GIT_TERMINAL_PROMPT: "0", T3_ACP_MCP_ENDPOINT: "", T3_ACP_MCP_AUTHORIZATION: "" },
    stdin: "",
    timeout: "3 seconds",
    maxOutputBytes: 4096,
  });
  const repo = origin.code === 0 ? githubRemote.exec(origin.stdout.trim())?.[1] : undefined;
  const matches = (entry: { repoFullName: string }) =>
    entry.repoFullName.toLowerCase() === repo?.toLowerCase();
  const projects = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | null | undefined;
  do {
    const page = yield* mcp
      .api({
        method: "GET",
        path: "/api/projects",
        query: { pagination: "cursor", limit: 100, ...(cursor ? { cursor } : {}) },
      })
      .pipe(Effect.flatMap(decodeProjects));
    for (const project of page.projects) {
      if (project.hidden) continue;
      if (repo ? project.repos?.some(matches) : origin.code !== 0 && project.repos?.length === 0)
        projects.add(project.id);
    }
    cursor = page.nextCursor;
    if (cursor) {
      if (cursors.has(cursor) || cursors.size >= 100)
        return yield* AcpRequestError.internalError(
          "Hoplite project lookup was incomplete. Choose a project ID in settings.",
        );
      cursors.add(cursor);
    }
  } while (cursor);
  if (projects.size === 1) return { projectId: Array.from(projects)[0]!, repo };
  if (projects.size || !repo || /\/\.{1,2}$/.test(repo))
    return yield* AcpRequestError.invalidParams(
      "Select a Hoplite project ID in provider settings for this worktree.",
    );
  const { repositories } = yield* mcp
    .api({ method: "GET", path: "/api/source-control/github/repositories" })
    .pipe(Effect.flatMap(decodeRepositories));
  const sources = repositories.filter((r) => r.fullName.toLowerCase() === repo.toLowerCase());
  if (sources.length !== 1)
    return yield* AcpRequestError.invalidParams(
      `Connect ${repo} in Hoplite or specify a Hoplite project ID in provider settings.`,
    );
  if (
    !(yield* turn.approve(
      `Create a Hoplite project linked to ${repo} for this and future chats?`,
      "Create project",
    ))
  )
    return yield* AcpRequestError.invalidParams(
      "Hoplite project creation declined. No prompt was sent.",
    );
  const operation = yield* (yield* SecureRandom.SecureRandom).uuidV4();
  const { project } = yield* mcp
    .api({
      method: "POST",
      path: "/api/projects",
      idempotency_key: operation,
      body: {
        clientOperationId: operation,
        name: repo.split("/")[1],
        repositoryId: sources[0]!.id,
      },
    })
    .pipe(Effect.flatMap(decodeProject));
  if (!project.repos.some(matches))
    return yield* AcpRequestError.internalError(
      "Could not verify the new Hoplite project. No prompt was sent.",
    );
  return { projectId: project.id, repo };
});

export const runHoplite = Effect.fn("CloudAgent.runHoplite")(
  function* (
    mcp: HopliteMcp,
    turn: CloudTurn,
    prompt: {
      text: string;
      attachments: ReadonlyArray<HopliteAttachment>;
      publishedBranch: string | undefined;
    },
  ) {
    const random = yield* SecureRandom.SecureRandom;
    const operation = yield* random.uuidV4();
    const existing = turn.remoteId;
    const project = existing ? undefined : yield* resolveHopliteProject(mcp, turn);
    const files = yield* uploadHopliteAttachments(mcp, prompt.attachments, operation, existing);
    const reasoning = turn.effort ? { mode: turn.effort } : undefined;
    let threadId: string | undefined;
    let runId: string | undefined;
    return yield* Effect.gen(function* () {
      const start = yield* mcp
        .api({
          method: "POST",
          path: existing ? `/api/threads/${existing}/messages` : "/api/threads",
          idempotency_key: operation,
          body: {
            ...files,
            model: turn.model,
            ...(existing
              ? {
                  clientMessageId: operation,
                  content: prompt.text,
                  ...(reasoning ? { metadata: { reasoning } } : {}),
                }
              : {
                  projectId: project?.projectId,
                  ...(project?.repo && prompt.publishedBranch
                    ? { repos: [{ repoFullName: project.repo, branch: prompt.publishedBranch }] }
                    : {}),
                  prompt: prompt.text,
                  clientOperationId: operation,
                  autoMerge: false,
                  ...(reasoning ? { reasoning } : {}),
                }),
          },
        })
        .pipe(Effect.flatMap(decodeStart), Effect.uninterruptible);
      threadId = existing ?? start.thread?.id;
      runId = start.run?.id ?? start.message?.runId ?? start.thread?.latestRunId ?? undefined;
      if (
        !threadId ||
        (start.thread && start.thread.id !== threadId) ||
        (!runId && !start.message?.id)
      )
        return yield* AcpRequestError.internalError(
          "Hoplite did not identify the new run. Check the thread in Hoplite before retrying.",
        );
      yield* turn.remember(threadId);
      return yield* followHopliteRun(mcp, turn, threadId, runId, start.message?.id, (active) => {
        runId = active;
      });
    }).pipe(
      Effect.onInterrupt(() => {
        if (!threadId || !runId) return Effect.void;
        return mcp
          .api({
            method: "POST",
            path: `/api/threads/${threadId}/stop`,
            body: { runId },
          })
          .pipe(Effect.timeout("5 seconds"), Effect.ignore);
      }),
    );
  },
  Effect.mapError((error) =>
    error._tag === "SchemaError"
      ? AcpRequestError.internalError(
          "Hoplite returned incomplete project or run data. Check Hoplite before retrying.",
        )
      : error,
  ),
);
