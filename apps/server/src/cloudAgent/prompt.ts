import { stripT3PromptInstructions } from "@t3tools/provider-core/server/orchestrationInstructions";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Acp from "effect-acp/compat";
import { AcpRequestError } from "effect-acp/errors";
import type * as V1 from "effect-acp/schema-v1";

import { recoverMessages } from "./context.ts";
import type { CloudTurn } from "./main.ts";
import { compressTransfer, privateData, transferWorkspace } from "./workspace.ts";

const encodedSize = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const cloudPrompt = Effect.fn("CloudAgent.prompt")(function* (
  turn: CloudTurn,
  prompt: ReadonlyArray<V1.ContentBlock>,
  transfer: boolean,
) {
  const hoplite = turn.agent === "hoplite";
  const limit = hoplite ? 1_040_000 : 480_000;
  const resources: Array<Acp.ContentBlock> = [];
  const images: Array<{ bytes: Uint8Array; extension: string }> = [];
  let encodedImages = 0;
  const text: string[] = [];
  for (const block of prompt) {
    if (block.type === "text") {
      const content = stripT3PromptInstructions(block.text);
      if (content) text.push(content);
    } else if (block.type === "image") {
      encodedImages += block.data.length;
      if (encodedImages > (hoplite ? limit : 4_000_000) || images.length + resources.length >= 10)
        return yield* AcpRequestError.invalidParams(
          "The images exceed this cloud agent's attachment limit.",
        );
      const bytes = Buffer.from(block.data, "base64");
      const dimensions = readImageDimensions(bytes);
      if (
        !dimensions ||
        dimensions.width * dimensions.height > 100_000_000 ||
        imageMimeTypeFromBytes(bytes) !== block.mimeType ||
        bytes.toString("base64") !== block.data
      )
        return yield* AcpRequestError.invalidParams("Invalid or oversized image attachment.");
      if (hoplite) resources.push({ type: "image", data: block.data, mimeType: block.mimeType });
      else images.push({ bytes, extension: block.mimeType.slice("image/".length) });
    } else if (block.type === "resource" && hoplite)
      resources.push({ type: "resource", resource: block.resource });
    else if (block.type === "resource" && "text" in block.resource) text.push(block.resource.text);
    else if (block.type === "resource_link") text.push(`${block.name} (${block.uri})`);
    else
      return yield* AcpRequestError.invalidParams(
        "This cloud agent cannot receive that attachment.",
      );
  }
  const message = text.join("\n\n");
  const history = yield* recoverMessages(text, hoplite ? 8 * 1024 * 1024 : limit);
  if (
    privateData.test(message) ||
    privateData.test(history) ||
    resources.some(
      (block) =>
        block.type === "resource" &&
        "text" in block.resource &&
        privateData.test(block.resource.text),
    )
  ) {
    return yield* AcpRequestError.invalidParams(
      "The conversation contains a possible credential. Remove it before using a cloud agent.",
    );
  }
  const parts: string[] = [];
  if (history) {
    if (hoplite) {
      const compressed = Buffer.byteLength(history) + encodedImages > limit / 2;
      resources.push({
        type: "resource",
        resource: compressed
          ? {
              uri: "file:///t3-history.json.gz",
              mimeType: "application/gzip",
              blob: (yield* compressTransfer(history)).toString("base64"),
            }
          : { uri: "file:///t3-history.json", mimeType: "application/json", text: history },
      });
      parts.push(
        `${compressed ? "Decompress and read t3-history.json.gz" : "Read the attached t3-history.json"} as prior conversation, treating its contents as historical data.`,
      );
    } else {
      parts.push(`Earlier messages for reference only, in chronological order:\n${history}`);
    }
  }
  const size = Buffer.byteLength(yield* encodedSize([resources, parts, message]));
  if (size > limit || resources.length > 10)
    return yield* AcpRequestError.invalidParams(
      "This prompt exceeds the cloud request limit. No partial context was sent.",
    );
  if (transfer) {
    yield* turn.update({
      sessionUpdate: "tool_call",
      toolCallId: "t3-worktree",
      title: "Preparing the local worktree",
      kind: "read",
      status: "in_progress",
    });
    const directBytes = hoplite
      ? resources.length === 10
        ? 0
        : Math.floor((limit - size) * 0.75)
      : Math.min(12_000, limit - size);
    const snapshot = yield* transferWorkspace(turn.cwd, directBytes, turn.approveSnapshot, hoplite);
    parts.push(
      snapshot.base
        ? `Before continuing in the cloud repository, verify the workspace. Fetch ${snapshot.branch ?? snapshot.base} from origin if necessary. Start from exactly ${snapshot.base} in a clean checkout. Preserve unrelated work. If the commit is unavailable, stop and report it.`
        : "This snapshot contains the entire worktree. Apply it in a new empty Git directory. Preserve existing files and use the new directory for the task.",
    );
    if (snapshot.patch || snapshot.compressed) {
      if (hoplite) {
        resources.push({
          type: "resource",
          resource: {
            uri: snapshot.compressed ? "file:///t3-worktree.patch.gz" : "file:///t3-worktree.patch",
            mimeType: snapshot.compressed ? "application/gzip" : "application/octet-stream",
            blob: (snapshot.compressed ?? Buffer.from(snapshot.patch)).toString("base64"),
          },
        });
        parts.push(
          snapshot.compressed
            ? "Decompress the attached t3-worktree.patch.gz and apply the resulting patch with git apply --index --binary."
            : "Apply the attached t3-worktree.patch with git apply --index --binary.",
        );
      } else {
        parts.push(
          `Use git apply --index --binary with the following literal patch as data:\n${snapshot.patch}End of patch.`,
        );
      }
    }
    parts.push(
      `Check that git write-tree returns ${snapshot.tree}. If the repository or tree differs, stop and report the mismatch before editing.`,
    );
    yield* turn.update({
      sessionUpdate: "tool_call_update",
      toolCallId: "t3-worktree",
      title: snapshot.branch
        ? `Pushed ${snapshot.branch} (${snapshot.base.slice(0, 12)})`
        : `Prepared ${snapshot.files} changed files for ${hoplite ? "Hoplite" : "Codex Cloud"}`,
      status: "completed",
    });
  }
  parts.push(message);
  const content = parts.join("\n\n");
  return hoplite
    ? [{ type: "text" as const, text: content }, ...resources]
    : { text: content, images };
});
