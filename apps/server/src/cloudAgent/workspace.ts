import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { AcpRequestError, type AcpError } from "effect-acp/errors";

import { ProcessRunner } from "../processRunner.ts";

export const privatePath =
  /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|\.ssh|\.aws|\.gnupg|id_(?:rsa|ed25519|ecdsa)(?:\.pub)?|credentials\.json|[^/]*\.(?:key|pem|p12|pfx))(?:\/|$)/i;
export const privateData =
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|(?<![a-z0-9])sk-(?:proj-)?)[\w-]{25,}|\bAKIA[A-Z0-9]{16}\b|\bAuthorization:\s*Bearer\s+[A-Za-z0-9._~-]{20,}/i;
export const githubRemote =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}?)(?:\.git)?$/i;

export const compressTransfer = Effect.fn("CloudAgent.compressTransfer")(function* (text: string) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = yield* Effect.tryPromise({
    try: () => new Response(stream).arrayBuffer(),
    catch: () => AcpRequestError.internalError("Could not compress the Hoplite attachment."),
  });
  return Buffer.from(bytes);
});

export const transferWorkspace = Effect.fn("CloudAgent.transferWorkspace")(function* (
  cwd: string,
  directBytes: number,
  approve: (title: string) => Effect.Effect<boolean, AcpError>,
  allowCompression = false,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner;
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cloud-" });
  const env: NodeJS.ProcessEnv = {
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    T3_ACP_MCP_ENDPOINT: "",
    T3_ACP_MCP_AUTHORIZATION: "",
  };
  const git = Effect.fn("CloudAgent.git")(function* (...args: string[]) {
    const result = yield* runner.run({
      command: "git",
      args,
      cwd,
      env,
      stdin: "",
      timeout: "2 minutes",
      maxOutputBytes: 32 * 1024 * 1024,
    });
    if (result.code !== 0 || result.stdoutInvalidUtf8 || result.stdoutTruncated) {
      return yield* AcpRequestError.internalError(
        `Cloud handoff failed at git ${args[0]}. Check your worktree and Git access.`,
      );
    }
    return result.stdout;
  });
  const root = (yield* git("rev-parse", "--show-toplevel")).trimEnd();
  if ((yield* fs.realPath(root)) !== (yield* fs.realPath(cwd))) {
    return yield* AcpRequestError.invalidParams(
      "Open the worktree root to hand it off without sharing a parent directory.",
    );
  }
  const status = (yield* git(
    "status",
    "--porcelain=v2",
    "--branch",
    "--no-ahead-behind",
    "--untracked-files=normal",
    "--ignore-submodules=none",
    "-z",
  )).split("\0");
  if (status.some((row) => row.startsWith("u "))) {
    return yield* AcpRequestError.invalidParams(
      "Resolve merge conflicts before handing off this worktree.",
    );
  }
  if (status.some((row) => /^[12] .. S.[M.][U.] /.test(row))) {
    return yield* AcpRequestError.invalidParams(
      "Hand off changed submodules from their own worktrees.",
    );
  }
  const head = /^# branch\.oid ([a-f0-9]{40,64})$/.exec(status[0] ?? "")?.[1];
  const published = /^# branch\.head ([A-Za-z0-9][A-Za-z0-9_./-]{0,199})$/.exec(
    status[1] ?? "",
  )?.[1];
  const origins = (yield* git(
    "for-each-ref",
    "--format=%(objectname) %(refname:strip=3)",
    "refs/remotes/origin/main",
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/master",
    ...(published ? [`refs/remotes/origin/${published}`] : []),
  ))
    .trim()
    .split("\n");
  const tracked = published && origins.find((ref) => ref.endsWith(` ${published}`));
  const origin = (tracked ?? origins.find((ref) => ref.endsWith(" main")) ?? origins[0])?.split(
    " ",
  )[0];
  const base =
    head && origin
      ? head === origin
        ? head
        : (yield* git("merge-base", head, origin)).trim()
      : null;
  const publishedBranch = tracked && base === origin ? published : undefined;
  if (base && head === base && status.every((line) => !line || line.startsWith("# "))) {
    const tree = (yield* git("rev-parse", `${base}^{tree}`)).trim();
    return { base, tree, patch: "", files: 0, branch: null, publishedBranch, compressed: null };
  }
  const objects = (yield* git(
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "objects",
  )).trimEnd();
  const index = (yield* git(
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  )).trimEnd();
  env.GIT_INDEX_FILE = path.join(scratch, "index");
  env.GIT_OBJECT_DIRECTORY = path.join(scratch, "objects");
  env.GIT_ALTERNATE_OBJECT_DIRECTORIES = objects;
  yield* fs.makeDirectory(env.GIT_OBJECT_DIRECTORY);
  if (yield* fs.exists(index)) yield* fs.copyFile(index, env.GIT_INDEX_FILE);
  else if (head) yield* git("read-tree", head);
  yield* git("add", "--all", "--", ".");
  const tree = (yield* git("write-tree")).trim();
  const inspect = Effect.fn("CloudAgent.inspect")(function* (from: string) {
    const diff = [
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--ignore-submodules=none",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      from,
      tree,
      "--",
    ];
    const files = (yield* git("diff", "--name-only", "-z", ...diff)).split("\0").filter(Boolean);
    if (
      files.some(
        (file) => privatePath.test(file) && !/\.env\.(?:sample|example|template)$/i.test(file),
      )
    ) {
      return yield* AcpRequestError.invalidParams(
        "The worktree includes a possible credential file. Exclude it from the changes before handing off.",
      );
    }
    const patch = yield* git("diff", "--binary", "--full-index", ...diff);
    if (privateData.test(patch)) {
      return yield* AcpRequestError.invalidParams(
        "The patch may contain credentials. Remove them before handing off.",
      );
    }
    if (
      /^(?:(?:new file|deleted file|old|new) mode|index [a-f0-9]+\.\.[a-f0-9]+) 160000$/m.test(
        patch,
      )
    ) {
      return yield* AcpRequestError.invalidParams(
        "Hand off nested repositories from their own worktrees.",
      );
    }
    return { patch, files: files.length };
  });
  const { patch, files } = yield* inspect(base ?? (yield* git("mktree")).trim());
  if (Buffer.byteLength(patch) <= directBytes) {
    return { base, tree, patch, files, branch: null, publishedBranch, compressed: null };
  }
  if (allowCompression && directBytes > 0) {
    const compressed = yield* compressTransfer(patch);
    if (compressed.byteLength <= directBytes)
      return { base, tree, patch: "", files, branch: null, publishedBranch, compressed };
  }

  const source = (yield* git("remote", "get-url", "--all", "origin")).trim();
  const target = (yield* git("remote", "get-url", "--all", "--push", "origin")).trim();
  const repo = githubRemote.exec(source)?.[1];
  if (!repo || /\/\.{1,2}$/.test(repo) || repo !== githubRemote.exec(target)?.[1]) {
    return yield* AcpRequestError.invalidParams(
      "The snapshot exceeds the direct transfer limit. Use a single matching GitHub origin for fetch and push.",
    );
  }
  const branch = `feat/t3-cloud-${yield* (yield* SecureRandom.SecureRandom).uuidV4()}`;
  if (
    !(yield* approve(
      `Push a snapshot of ${files} changed files to ${repo} on ${branch}? Anyone with repository access can read these files. The conversation stays out of Git.`,
    ))
  ) {
    return yield* AcpRequestError.invalidParams("GitHub snapshot declined. No branch was pushed.");
  }
  const readRemote = Effect.fn("CloudAgent.readRemote")(function* (url: string, ref: string) {
    const [sha, remoteRef] = (yield* git("ls-remote", "--refs", "--exit-code", url, ref))
      .trim()
      .split("\t");
    if (!sha || !/^[0-9a-f]{40,64}$/.test(sha) || remoteRef !== ref) {
      return yield* AcpRequestError.internalError("Could not verify the cloud snapshot reference.");
    }
    return sha;
  });
  const main = yield* readRemote(source, "refs/heads/main");
  yield* git(
    "fetch",
    "--no-write-fetch-head",
    "--no-tags",
    "--no-recurse-submodules",
    source,
    main,
  );
  if ((yield* readRemote(source, "refs/heads/main")) !== main) {
    return yield* AcpRequestError.internalError(
      "GitHub main changed during handoff. Retry to use the current base.",
    );
  }
  if (base !== main) yield* inspect(main);
  const commit = (yield* git(
    "commit-tree",
    tree,
    "-p",
    main,
    "-m",
    "chore: transfer T3 worktree to cloud",
  )).trim();
  const ref = `refs/heads/${branch}`;
  yield* git("push", "--no-follow-tags", "--recurse-submodules=no", target, `${commit}:${ref}`);
  if ((yield* readRemote(target, ref)) !== commit) {
    return yield* AcpRequestError.internalError(
      `Check ${repo} branch ${branch}. GitHub did not confirm the requested snapshot.`,
    );
  }
  return {
    base: commit,
    tree,
    patch: "",
    files,
    branch,
    publishedBranch: branch,
    compressed: null,
  };
}, Effect.scoped);
