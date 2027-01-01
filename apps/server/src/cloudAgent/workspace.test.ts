import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import { transferWorkspace } from "./workspace.ts";

const services = Layer.merge(ProcessRunner.layer, SecureRandom.layerWebCrypto).pipe(
  Layer.provideMerge(NodeServices.layer),
);

const checkout = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "cloud-checkout-" }));
  const destination = yield* fs.makeTempDirectoryScoped({ prefix: "cloud-receiver-" });
  const git = Effect.fn("test.git")(function* (args: string[], directory = cwd, stdin = "") {
    const result = yield* runner.run({
      command: "git",
      args: [
        "-c",
        "user.name=T3 test",
        "-c",
        "user.email=test@example.test",
        "-c",
        "commit.gpgSign=false",
        ...args,
      ],
      cwd: directory,
      stdin,
    });
    expect(result.code, result.stderr).toBe(0);
    return result.stdout.trim();
  });
  yield* git(["init", "-q", "--initial-branch=feat/cloud-test"]);
  return { fs, path, cwd, git, destination };
});

it.live(
  "reproduces the active worktree, including unpublished commits and binary files, without staging the user's edits",
  () =>
    Effect.gen(function* () {
      const { fs, path, cwd, git, destination } = yield* checkout;
      const file = path.join(cwd, "example.txt");
      yield* fs.writeFileString(path.join(cwd, ".gitignore"), "ignored\n");
      yield* fs.writeFileString(file, "original\n");
      yield* git(["add", "."]);
      yield* git(["commit", "-qm", "base"]);
      const base = yield* git(["rev-parse", "HEAD"]);
      yield* git(["update-ref", "refs/remotes/origin/main", base]);
      yield* git(["clone", "-q", "--no-local", cwd, destination]);
      yield* fs.writeFileString(path.join(cwd, "earlier"), "committed\n");
      yield* git(["add", "earlier"]);
      yield* git(["commit", "-qm", "local work"]);
      yield* fs.writeFileString(file, "staged\n");
      yield* git(["add", "example.txt"]);
      yield* fs.writeFileString(file, "latest\n");
      yield* fs.writeFileString(path.join(cwd, "ignored"), "local only");
      const binary = new Uint8Array([0, 5, 0, 66, 100]);
      yield* fs.writeFile(path.join(cwd, "new file.bin"), binary);
      const index = path.join(cwd, ".git", "index");
      const before = yield* fs.readFile(index);
      const snapshot = yield* transferWorkspace(cwd, 65536, () => Effect.die("unexpected push"));
      expect(snapshot.base).toBe(base);
      expect(snapshot.files).toBe(3);
      expect(yield* fs.readFile(index)).toEqual(before);
      expect(yield* git(["show", ":example.txt"])).toBe("staged");
      yield* git(["apply", "--index", "--binary", "-"], destination, snapshot.patch);
      expect(yield* git(["write-tree"], destination)).toBe(snapshot.tree);
      expect(yield* fs.readFileString(path.join(destination, "example.txt"))).toBe("latest\n");
      expect(Array.from(yield* fs.readFile(path.join(destination, "new file.bin")))).toEqual(
        Array.from(binary),
      );
      expect(yield* fs.exists(path.join(destination, "ignored"))).toBe(false);
      yield* fs.writeFileString(path.join(cwd, "repeated.txt"), "pending changes\n".repeat(75_000));
      const compressed = yield* transferWorkspace(
        cwd,
        8192,
        () => Effect.die("unexpected push"),
        true,
      );
      expect(compressed.compressed?.byteLength).toBeLessThan(8192);
      const stream = new Blob([compressed.compressed!])
        .stream()
        .pipeThrough(new DecompressionStream("gzip"));
      const patch = yield* Effect.promise(() => new Response(stream).text());
      yield* git(["apply", "--reverse", "--index", "--binary", "-"], destination, snapshot.patch);
      yield* git(["apply", "--index", "--binary", "-"], destination, patch);
      expect(yield* git(["write-tree"], destination)).toBe(compressed.tree);
    }).pipe(Effect.scoped, Effect.provide(services)),
);

it.live("reuses a published branch and transfers only changes made since the push", () =>
  Effect.gen(function* () {
    const { fs, path, cwd, git } = yield* checkout;
    const deny = () => Effect.die("unexpected upload request");
    yield* git(["commit", "-qm", "base", "--allow-empty"]);
    yield* git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
    yield* fs.writeFileString(path.join(cwd, "published"), "already remote".repeat(2000));
    yield* git(["add", "."]);
    yield* git(["commit", "-qm", "published work"]);
    yield* git(["update-ref", "refs/remotes/origin/feat/cloud-test", "HEAD"]);
    const head = yield* git(["rev-parse", "HEAD"]);
    const tree = yield* git(["rev-parse", "HEAD^{tree}"]);
    expect(yield* transferWorkspace(cwd, 0, deny)).toMatchObject({
      base: head,
      publishedBranch: "feat/cloud-test",
      tree,
      patch: "",
      files: 0,
    });
    yield* fs.writeFileString(path.join(cwd, "untracked"), "new work");
    const snapshot = yield* transferWorkspace(cwd, 1024, deny);
    expect(snapshot.base).toBe(head);
    expect(snapshot.publishedBranch).toBe("feat/cloud-test");
    expect(snapshot.patch).toContain("new work");
    expect(snapshot.patch).not.toContain("already remote");
  }).pipe(Effect.scoped, Effect.provide(services)),
);

it.live(
  "blocks credentials and mismatched push destinations before requesting a GitHub upload",
  () =>
    Effect.gen(function* () {
      const { fs, path, cwd, git } = yield* checkout;
      const deny = () => Effect.die("unexpected upload request");
      yield* fs.writeFileString(path.join(cwd, ".env.local"), "settings");
      expect((yield* Effect.flip(transferWorkspace(cwd, 5000, deny))).message).toContain(
        "credential file",
      );
      yield* fs.remove(path.join(cwd, ".env.local"));
      const file = path.join(cwd, "work");
      yield* fs.writeFileString(file, ["-----BEGIN", "PRIVATE KEY-----"].join(" "));
      expect((yield* Effect.flip(transferWorkspace(cwd, 5000, deny))).message).toContain(
        "credentials",
      );
      yield* fs.writeFileString(file, "local task");
      const full = yield* transferWorkspace(cwd, 5000, deny);
      expect(full.base).toBeNull();
      expect(full.patch).toContain("+local task");
      yield* git(["remote", "add", "origin", "https://github.com/example/project.git"]);
      yield* git(["remote", "set-url", "--push", "origin", "https://github.com/other/project.git"]);
      expect((yield* Effect.flip(transferWorkspace(cwd, 1, deny))).message).toContain(
        "matching GitHub origin",
      );
      yield* git(["config", "--unset", "remote.origin.pushurl"]);
      const error = yield* Effect.flip(
        transferWorkspace(cwd, 1, (message) => {
          expect(message).toContain("example/project on feat/t3-cloud-");
          return Effect.succeed(false);
        }),
      );
      expect(error.message).toContain("declined");
      expect(yield* git(["branch", "--list"])).toBe("");
    }).pipe(Effect.scoped, Effect.provide(services)),
);
