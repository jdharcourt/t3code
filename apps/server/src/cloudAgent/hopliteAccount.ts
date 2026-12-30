import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { AcpRequestError } from "effect-acp/errors";
import { lock } from "proper-lockfile";

export const hopliteEndpoint = "https://api.hoplite.sh/mcp";
const token = Schema.String.check(Schema.isPattern(/^[\x21-\x7e]{1,16384}$/));
const profile = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Int,
    baseUrl: Schema.Literal("https://api.hoplite.sh"),
    resource: Schema.Literal(hopliteEndpoint),
    clientId: token,
    scope: Schema.String,
    tokenType: Schema.String.check(Schema.isPattern(/^bearer$/i)),
    accessToken: token,
    refreshToken: Schema.optionalKey(token),
    expiresAt: Schema.DateTimeUtcFromString,
  }),
);
const decodeProfile = Schema.decodeUnknownEffect(profile);
const encodeProfile = Schema.encodeEffect(profile);
const refreshedGrant = Schema.decodeUnknownEffect(
  Schema.Struct({
    access_token: token,
    refresh_token: Schema.optionalKey(token),
    expires_in: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 31_536_000 })),
    token_type: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^bearer$/i))),
  }),
);
const signIn = () => AcpRequestError.authRequired("Sign in to Hoplite MCP in provider settings.");

export const hopliteAuthorization = Effect.fn("Hoplite.authorization")(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* HostProcess.HomeDirectory;
    const env = yield* HostProcess.Environment;
    const filePath = path.join(
      env.XDG_CONFIG_HOME || path.join(home, ".config"),
      "hoplite",
      "mcp-oauth.json",
    );
    if (!(yield* fs.exists(filePath))) {
      if (Schema.is(token)(env.HOPLITE_API_KEY)) return `Bearer ${env.HOPLITE_API_KEY}`;
      return yield* signIn();
    }
    const read = Effect.fn("Hoplite.readGrant")(function* () {
      const stat = yield* fs.stat(filePath);
      if (
        stat.type !== "File" ||
        Number(stat.size) > 65536 ||
        ((yield* HostProcess.Platform) !== "win32" && (stat.mode & 0o077) !== 0) ||
        (yield* fs.realPath(filePath)) !==
          path.join(yield* fs.realPath(path.dirname(filePath)), path.basename(filePath))
      )
        return yield* signIn();
      return yield* fs.readFileString(filePath).pipe(Effect.flatMap(decodeProfile));
    });
    const stored = yield* read();
    if (
      DateTime.toEpochMillis(stored.expiresAt) >
      (yield* Clock.currentTimeMillis) + (stored.refreshToken ? 360_000 : 60_000)
    )
      return `Bearer ${stored.accessToken}`;
    const busy = () =>
      AcpRequestError.internalError("Hoplite sign-in is being updated. Retry shortly.");
    yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () =>
          lock(filePath, {
            retries: { retries: 22, minTimeout: 100, maxTimeout: 500, factor: 1.5 },
            stale: 30_000,
          }),
        catch: busy,
      }),
      (release) => Effect.promise(() => release().catch(() => undefined)),
    );
    const current = yield* read();
    if (current.accessToken !== stored.accessToken) return `Bearer ${current.accessToken}`;
    if (!current.refreshToken) return yield* signIn();
    const refreshToken = current.refreshToken;
    return yield* Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const transport = yield* FetchHttpClient.Fetch;
      const request = HttpClientRequest.bodyUrlParams(
        HttpClientRequest.post("https://api.hoplite.sh/api/auth/oauth2/token"),
        {
          grant_type: "refresh_token",
          client_id: current.clientId,
          refresh_token: refreshToken,
          resource: hopliteEndpoint,
        },
      );
      const refreshed = yield* client.execute(request).pipe(
        Effect.provideService(FetchHttpClient.Fetch, (url, init) =>
          transport(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) }),
        ),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.flatMap(
          Effect.fnUntraced(function* (response) {
            if (response.status === 400 || response.status === 401 || response.status === 403)
              return yield* signIn();
            if (response.status !== 200)
              return yield* AcpRequestError.internalError(
                "Hoplite MCP could not refresh the account. Retry shortly.",
              );
            return yield* refreshedGrant(yield* response.json);
          }),
        ),
      );
      yield* writeFileStringAtomically({
        filePath,
        contents: yield* encodeProfile({
          ...current,
          accessToken: refreshed.access_token,
          refreshToken: refreshed.refresh_token ?? refreshToken,
          expiresAt: DateTime.makeUnsafe(
            (yield* Clock.currentTimeMillis) + refreshed.expires_in * 1000,
          ),
        }),
        beforeRename: read().pipe(
          Effect.flatMap((latest) =>
            latest.refreshToken === current.refreshToken &&
            latest.accessToken === current.accessToken
              ? Effect.void
              : Effect.fail(busy()),
          ),
        ),
      });
      return `Bearer ${refreshed.access_token}`;
    }).pipe(Effect.uninterruptible);
  },
  Effect.scoped,
  Effect.provide(FetchHttpClient.layer),
  Effect.mapError((error) =>
    error._tag === "AcpRequestError"
      ? error
      : error._tag === "SchemaError"
        ? signIn()
        : AcpRequestError.internalError(
            "Could not verify Hoplite MCP sign-in. Check the connection on the T3 host.",
          ),
  ),
);
