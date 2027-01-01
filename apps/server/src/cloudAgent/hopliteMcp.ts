import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Schema from "effect/Schema";
import { AcpRequestError } from "effect-acp/errors";

import { mcpToolSession } from "../mcp/AcpMcpStdioBridge.ts";
import { hopliteAuthorization, hopliteEndpoint } from "./hopliteAccount.ts";
import { cloudModel, level, modelId } from "./models.ts";

const decodeResult = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({ isError: Schema.Literal(true) }),
    Schema.Struct({ structuredContent: Schema.Unknown }),
    Schema.Struct({
      content: Schema.Tuple([
        Schema.Struct({
          type: Schema.Literal("text"),
          text: Schema.fromJsonString(Schema.Unknown),
        }),
      ]),
    }),
  ]),
);
const decodeResponse = Schema.decodeUnknownEffect(
  Schema.Struct({
    status: Schema.Int,
    ok: Schema.Boolean,
    body: Schema.Unknown,
  }),
);
const decodeModels = Schema.decodeUnknownEffect(
  Schema.Struct({
    runConfig: Schema.Struct({ defaultModelId: Schema.String, defaultReasoning: Schema.String }),
    models: Schema.Array(
      Schema.Struct({
        id: modelId,
        name: Schema.String,
        capabilities: Schema.Struct({ reasoningLevels: Schema.Array(level) }),
      }),
    ),
  }),
);

const signIn = () => AcpRequestError.authRequired("Sign in to Hoplite MCP in provider settings.");
const invalidResponse = () =>
  AcpRequestError.internalError(
    "Hoplite MCP returned an incomplete response. Check the thread in Hoplite before retrying.",
  );

export const makeHopliteMcp = Effect.gen(function* () {
  const transport = yield* FetchHttpClient.Fetch;
  const [connect, invalidate] = yield* Effect.cachedInvalidateWithTTL(
    Effect.gen(function* () {
      return yield* mcpToolSession({
        endpoint: hopliteEndpoint,
        authorization: yield* hopliteAuthorization(),
        clientName: "t3-code",
        fetchImplementation: (url, init) => {
          const timeout = AbortSignal.timeout(init?.method === "DELETE" ? 1500 : 20_000);
          return transport(url, {
            ...init,
            redirect: "error",
            signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
          });
        },
      });
    }),
    "5 minutes",
  );
  const call = Effect.fn("Hoplite.call")(
    function* (tool: string, args: Record<string, unknown>) {
      const client = yield* connect;
      return yield* client.call(tool, args);
    },
    Effect.tapError(() => invalidate),
  );
  const invoke = Effect.fn("Hoplite.invoke")(
    function* (tool: string, args: Record<string, unknown>) {
      const result = yield* call(tool, args).pipe(
        Effect.mapError((error) =>
          error._tag === "AcpRequestError"
            ? error
            : /HTTP 401\b/.test(error.message)
              ? signIn()
              : AcpRequestError.internalError(
                  "Hoplite MCP could not connect. Check your connection and workspace access.",
                ),
        ),
        Effect.flatMap(decodeResult),
      );
      if ("isError" in result)
        return yield* AcpRequestError.internalError(
          "Hoplite MCP rejected the request. Check the project and workspace permissions.",
        );
      return "structuredContent" in result ? result.structuredContent : result.content[0].text;
    },
    Effect.mapError((error) => (error._tag === "SchemaError" ? invalidResponse() : error)),
  );

  const api = Effect.fn("Hoplite.api")(
    function* (request: {
      method: "GET" | "POST";
      path: string;
      query?: Record<string, string | number | boolean>;
      body?: Record<string, unknown>;
      idempotency_key?: string;
    }) {
      const result = yield* invoke("hoplite_call_api", request).pipe(
        Effect.flatMap(decodeResponse),
      );
      if (result.status === 401) return yield* signIn();
      if (!result.ok || result.status < 200 || result.status >= 300) {
        return yield* AcpRequestError.internalError(
          result.status === 403
            ? "Hoplite denied access. Check this workspace’s permissions."
            : result.status === 404
              ? "Hoplite could not find this thread or project. Check your workspace."
              : result.status === 429
                ? "Hoplite is rate limiting requests. Retry shortly."
                : `Hoplite rejected the request (HTTP ${result.status}). Check the project and model.`,
        );
      }
      return result.body;
    },
    Effect.mapError((error) => (error._tag === "SchemaError" ? invalidResponse() : error)),
  );
  const catalog = api({ method: "GET", path: "/api/model-providers" }).pipe(
    Effect.flatMap(decodeModels),
    Effect.map(({ models, runConfig }) =>
      models
        .map(({ id, name, capabilities }) =>
          cloudModel(id, name, capabilities.reasoningLevels, runConfig.defaultReasoning),
        )
        .sort(
          (a, b) =>
            Number(b.modelId === runConfig.defaultModelId) -
            Number(a.modelId === runConfig.defaultModelId),
        ),
    ),
    Effect.mapError((error) => (error._tag === "SchemaError" ? invalidResponse() : error)),
  );
  return { api, invoke, catalog };
});

export type HopliteMcp = Effect.Success<typeof makeHopliteMcp>;
