import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schema from "effect/Schema";
import { AcpRequestError } from "effect-acp/errors";

import type { HopliteMcp } from "./hopliteMcp.ts";
import type { HopliteAttachment } from "./prompt.ts";

const contentType = Schema.String.check(
  Schema.isPattern(/^[\w.+-]+\/[\w.+-]+(?:; charset=utf-8)?$/i),
);
const decodePresign = Schema.decodeUnknownEffect(
  Schema.Struct({
    upload: Schema.Struct({
      ticket: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
      uploadUrl: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16384)),
      contentType,
    }),
  }),
);
const decodeChunk = Schema.decodeUnknownEffect(
  Schema.Struct({
    ticket: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8192)),
    next_byte_offset: Schema.Int,
  }),
);
const decodeAttachment = Schema.decodeUnknownEffect(
  Schema.Struct({
    message_attachment: Schema.Struct({
      artifactId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
      contentType,
      name: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))),
    }),
  }),
);
const storageHost =
  /(?:^|\.)(?:hoplite\.sh|hoplite\.com|r2\.cloudflarestorage\.com|storage\.googleapis\.com|s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com|blob\.core\.windows\.net)$/i;

export const uploadHopliteAttachments = Effect.fn("Hoplite.attachments")(
  function* (
    mcp: HopliteMcp,
    files: ReadonlyArray<HopliteAttachment>,
    operation: string,
    threadId: string | undefined,
  ) {
    if (!files.length) return {};
    if (threadId) {
      const attachments = yield* Effect.forEach(
        files,
        Effect.fnUntraced(function* (file) {
          let offset = 0;
          let ticket: string | undefined;
          while (true) {
            const chunk = file.bytes.subarray(offset, offset + 8 * 1024 * 1024);
            const result = yield* mcp.invoke("hoplite_upload_attachment", {
              target_type: "thread",
              target_id: threadId,
              filename: file.filename,
              content_type: file.contentType,
              total_bytes: file.bytes.length,
              byte_offset: offset,
              data: chunk.toString("base64"),
              ...(ticket ? { ticket } : {}),
            });
            offset += chunk.length;
            if (offset === file.bytes.length)
              return (yield* decodeAttachment(result)).message_attachment;
            const next = yield* decodeChunk(result);
            if (next.next_byte_offset !== offset)
              return yield* AcpRequestError.internalError(
                "Hoplite did not confirm the uploaded bytes. No prompt was sent.",
              );
            ticket = next.ticket;
          }
        }),
        { concurrency: 2 },
      );
      return { attachments };
    }
    const client = yield* HttpClient.HttpClient;
    const initialAttachmentTickets = yield* Effect.forEach(
      files,
      Effect.fnUntraced(function* (file) {
        const { upload } = yield* mcp
          .api({
            method: "POST",
            path: "/api/threads/initial/attachments/presign",
            body: {
              filename: file.filename,
              contentType: file.contentType,
              byteSize: file.bytes.length,
              initialClientOperationId: operation,
            },
          })
          .pipe(Effect.flatMap(decodePresign));
        const url = URL.parse(upload.uploadUrl);
        if (
          !url ||
          url.protocol !== "https:" ||
          url.port ||
          url.username ||
          url.password ||
          !storageHost.test(url.hostname)
        ) {
          return yield* AcpRequestError.internalError(
            "Hoplite provided an untrusted file destination. No file was sent.",
          );
        }
        const result = yield* client
          .execute(
            HttpClientRequest.put(url).pipe(
              HttpClientRequest.bodyUint8Array(file.bytes, upload.contentType),
            ),
          )
          .pipe(
            Effect.provideService(FetchHttpClient.RequestInit, {
              redirect: "error",
              credentials: "omit",
            }),
            Effect.provideService(HttpClient.TracerPropagationEnabled, false),
            Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
            Effect.timeout("45 seconds"),
          );
        if (result.status < 200 || result.status >= 300)
          return yield* AcpRequestError.internalError(
            "Hoplite could not receive the file. No prompt was sent.",
          );
        return upload.ticket;
      }),
      { concurrency: 2 },
    );
    return { initialAttachmentTickets };
  },
  Effect.provide(FetchHttpClient.layer),
  Effect.mapError((error) =>
    error._tag === "AcpRequestError"
      ? error
      : AcpRequestError.internalError("Hoplite attachment upload failed. No prompt was sent."),
  ),
);
