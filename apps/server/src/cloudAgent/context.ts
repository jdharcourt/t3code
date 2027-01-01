import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AcpRequestError } from "effect-acp/errors";

import { mcpToolSession } from "../mcp/AcpMcpStdioBridge.ts";

const encodeHistory = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ role: Schema.String, text: Schema.String }))),
);
const Page = Schema.Struct({
  thread: Schema.Struct({ threadId: Schema.String }),
  items: Schema.Array(
    Schema.Struct({
      itemId: Schema.String,
      type: Schema.String,
      position: Schema.Int,
      text: Schema.optional(Schema.NullOr(Schema.String)),
      textTruncated: Schema.optional(Schema.Boolean),
      nextTextOffset: Schema.optional(Schema.NullOr(Schema.Int)),
    }),
  ),
  nextPosition: Schema.NullOr(Schema.Int),
  hasMore: Schema.Boolean,
});
const decodePage = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({ structuredContent: Page }),
    Schema.Struct({
      content: Schema.Tuple([
        Schema.Struct({ type: Schema.Literal("text"), text: Schema.fromJsonString(Page) }),
      ]),
    }),
  ]),
);

export const recoverMessages = Effect.fn("CloudAgent.recoverMessages")(function* (
  textBlocks: ReadonlyArray<string>,
  limit: number,
) {
  const prompt = textBlocks.find((text) => text.startsWith("Context handoff ("));
  if (!prompt || !prompt.includes("\n\nUser message:\n")) return "";
  const selected = /\nSelected \d+ intact items?; omitted (\d+) items?\./.exec(prompt);
  if (!selected || selected[1] === "0") return "";
  const env = yield* HostProcess.Environment;
  const threadId = env.T3CODE_THREAD_ID;
  const endpoint = env.T3_ACP_MCP_ENDPOINT;
  const authorization = env.T3_ACP_MCP_AUTHORIZATION;
  const coverage = prompt.slice(0, selected.index);
  const ranges = Array.from(
    coverage.matchAll(
      /^Context handoff \([^)\n]{1,128}\):\nProvider context handoff\. Thread: (\S{1,256})\. Covered app runs: \d+-\d+\.\nSource item range: (\S{1,512}) through (\S{1,512})\.\n/gm,
    ),
  );
  if (
    !threadId ||
    !endpoint ||
    !authorization ||
    !ranges.length ||
    ranges.length > 10 ||
    ranges.length !== coverage.split("Context handoff (").length - 1 ||
    ranges.some((range) => range[1] !== threadId)
  ) {
    return yield* AcpRequestError.invalidParams(
      "T3 omitted earlier context and could not verify its boundaries. No cloud run was started.",
    );
  }
  const mcp = yield* mcpToolSession({ endpoint, authorization, clientName: "t3-cloud-handoff" });
  const read = Effect.fn("CloudAgent.readThread")(function* (input: Record<string, unknown>) {
    const response = yield* mcp
      .call("t3_thread_read", { threadId, view: "activity", maxCharsPerItem: 20000, ...input })
      .pipe(Effect.flatMap(decodePage));
    const page =
      "structuredContent" in response ? response.structuredContent : response.content[0].text;
    if (page.thread.threadId !== threadId)
      return yield* AcpRequestError.invalidParams("Unexpected thread in cloud handoff.");
    return page;
  });
  const boundary = Effect.fn("CloudAgent.boundary")(function* (itemId: string) {
    const item = (yield* read({ itemId })).items[0];
    if (!item || item.itemId !== itemId)
      return yield* AcpRequestError.invalidParams("The conversation changed. Retry the handoff.");
    return item.position;
  });
  const history: Array<{ role: string; text: string }> = [];
  const seen = new Set(
    Array.from(
      prompt
        .slice(0, prompt.indexOf("\n\nUser message:\n"))
        .matchAll(/^\[Historical [^\n]*?; item=([^;\n]+); status=/gm),
      (match) => match[1],
    ),
  );
  let remaining = limit;
  for (const range of ranges) {
    const [start, end] = yield* Effect.all([boundary(range[2]!), boundary(range[3]!)], {
      concurrency: 2,
    });
    let afterPosition = start - 1;
    if (end <= afterPosition)
      return yield* AcpRequestError.invalidParams("The conversation changed. Retry the handoff.");
    while (afterPosition < end) {
      const page = yield* read({ afterPosition, limit: 100 });
      for (const original of page.items) {
        if (original.position > end) break;
        if (original.position <= afterPosition || seen.has(original.itemId)) continue;
        seen.add(original.itemId);
        if (
          original.type !== "user_message" &&
          original.type !== "assistant_message" &&
          original.type !== "proposed_plan"
        )
          continue;
        let item = original;
        let text = "";
        let offset = 0;
        while (true) {
          remaining -= Buffer.byteLength(item.text ?? "");
          if (remaining < 0)
            return yield* AcpRequestError.invalidParams(
              "The full conversation exceeds the cloud prompt limit. No partial transcript was sent.",
            );
          text += item.text ?? "";
          if (!item.textTruncated) break;
          if (!item.nextTextOffset || item.nextTextOffset <= offset)
            return yield* AcpRequestError.invalidParams("Incomplete conversation page.");
          offset = item.nextTextOffset;
          const fragment = (yield* read({ itemId: item.itemId, textOffset: offset })).items[0];
          if (!fragment || fragment.itemId !== original.itemId)
            return yield* AcpRequestError.invalidParams("Missing conversation page.");
          item = fragment;
        }
        if (text) history.push({ role: original.type, text });
      }
      if (!page.hasMore && (page.items.at(-1)?.position ?? -1) < end)
        return yield* AcpRequestError.invalidParams(
          "The conversation ended before the requested boundary.",
        );
      if (!page.hasMore) break;
      if (page.nextPosition === null || page.nextPosition <= afterPosition)
        return yield* AcpRequestError.invalidParams("Invalid conversation cursor.");
      afterPosition = page.nextPosition;
    }
  }
  return history.length ? yield* encodeHistory(history) : "";
}, Effect.scoped);
