import { T, useGT } from "gt-react";
import { ArrowLeftIcon, CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { ensureLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  beginSpotify,
  connectSpotify,
  disconnectSpotify,
  spotifyRedirect,
  useSpotify,
} from "./spotify";

function SpotifyLogo() {
  const gt = useGT();
  return (
    <span className="shrink-0">
      <img
        alt={gt`Spotify`}
        width={80}
        height={22}
        className="dark:hidden"
        src="/spotify-black.png"
      />
      <img
        alt={gt`Spotify`}
        width={80}
        height={22}
        className="hidden dark:block"
        src="/spotify-white.png"
      />
    </span>
  );
}

export function SpotifyCover({ compact = false }: { compact?: boolean }) {
  const { playlist } = useSpotify();
  const gt = useGT();
  const [failed, setFailed] = useState<string | null>(null);
  if (!playlist?.cover || playlist.cover === failed) return null;
  const href = "https://open.spotify.com/playlist/" + playlist.id;
  return (
    <a
      className="flex items-center gap-4 border-t border-border p-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        event.preventDefault();
        void ensureLocalApi().shell.openExternal(href);
      }}
    >
      <img
        alt={gt`Current playlist cover`}
        className="size-20 rounded-sm object-contain"
        src={playlist.cover}
        referrerPolicy="no-referrer"
        onError={() => setFailed(playlist.cover)}
      />
      <span className="flex flex-col gap-3">
        {compact ? null : <SpotifyLogo />}
        <span className="inline-flex items-center gap-1 text-xs">
          <T>Open playlist</T>
          <ExternalLinkIcon className="size-3" aria-hidden />
        </span>
      </span>
    </a>
  );
}

export function SpotifySetup({ onClose }: { onClose: () => void }) {
  const gt = useGT();
  const [client, setClient] = useState("");
  const [login, setLogin] = useState<Awaited<ReturnType<typeof beginSpotify>> | null>(null);
  const [callback, setCallback] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const fieldId = useId();
  const pending = useRef<AbortController | null>(null);
  const bindForm = useStableCallback((node: HTMLFormElement | null) => {
    if (node) return () => pending.current?.abort();
  });
  const { setConnected } = useSpotify();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const submit = async () => {
    setError(false);
    setBusy(true);
    try {
      if (!login) {
        const next = await beginSpotify(client.trim());
        await ensureLocalApi().shell.openExternal(next.url);
        setLogin(next);
        setBusy(false);
        return;
      }
      const task = new AbortController();
      pending.current = task;
      await connectSpotify(login, callback.trim(), task.signal);
      task.signal.throwIfAborted();
      setConnected(true);
      onClose();
    } catch {
      setError(true);
      setCallback("");
    }
    setBusy(false);
  };
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      ref={bindForm}
    >
      <div className="flex items-center justify-between gap-4">
        <Button size="sm" variant="ghost-muted" onClick={onClose}>
          <ArrowLeftIcon aria-hidden />
          <T>Backgrounds</T>
        </Button>
        <SpotifyLogo />
      </div>
      <p className="text-sm text-muted-foreground">
        <T>
          T3 Code reads playback while this window is visible. Each playlist gets its own scene.
          Pause playback to return to your usual background.
        </T>
      </p>
      {login ? (
        <>
          <label htmlFor={fieldId} className="text-sm font-medium">
            <T>Paste the redirect URL</T>
          </label>
          <p className="text-sm text-muted-foreground">
            <T>
              After signing in, copy the full address starting with 127.0.0.1 from your browser. The
              browser may say it can’t connect. Paste the address here within five minutes.
            </T>
          </p>
          <Input
            id={fieldId}
            key="callback"
            type="password"
            autoComplete="off"
            maxLength={4096}
            value={callback}
            onChange={(event) => setCallback(event.target.value)}
          />
          <Button
            size="sm"
            variant="ghost-muted"
            onClick={() => {
              setLogin(null);
              setCallback("");
              setError(false);
            }}
            disabled={busy}
          >
            <T>Start over</T>
          </Button>
        </>
      ) : (
        <>
          <div className="space-y-2">
            <p className="text-sm">
              <T>Add this redirect URI to your app in the Spotify developer dashboard.</T>
            </p>
            <div className="flex items-center gap-2 rounded-md border border-border bg-muted px-2 py-1.5">
              <code className="min-w-0 flex-1 text-xs break-all select-all">{spotifyRedirect}</code>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Copy redirect URI`}
                onClick={() => copyToClipboard(spotifyRedirect)}
              >
                {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
              </Button>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void ensureLocalApi().shell.openExternal("https://developer.spotify.com/dashboard")
              }
            >
              <T>Developer dashboard</T>
              <ExternalLinkIcon aria-hidden />
            </Button>
          </div>
          <div className="space-y-2">
            <label htmlFor={fieldId} className="text-sm font-medium">
              <T>Spotify client ID</T>
            </label>
            <Input
              id={fieldId}
              key="client"
              autoComplete="off"
              maxLength={32}
              spellCheck={false}
              value={client}
              onChange={(event) => setClient(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              <T>Use only the public ID. Keep the client secret private.</T>
            </p>
          </div>
        </>
      )}
      {error ? (
        <p role="alert" className="text-sm text-error-foreground">
          <T>Couldn’t connect. Check the client ID and redirect URI, then sign in again.</T>
        </p>
      ) : null}
      <Button
        type="submit"
        loading={busy}
        disabled={login ? !callback.trim() : !/^[a-f0-9]{32}$/i.test(client.trim())}
      >
        {login ? <T>Connect Spotify</T> : <T>Sign in with Spotify</T>}
      </Button>
    </form>
  );
}

export function SpotifyBackground({
  onSetup,
  onClear,
}: {
  onSetup: () => void;
  onClear: () => void;
}) {
  const { connected, setConnected, status, playlist } = useSpotify();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const disconnect = async () => {
    setBusy(true);
    try {
      await disconnectSpotify();
      setConnected(false);
      onClear();
      setError(false);
    } catch {
      setError(true);
    }
    setBusy(false);
  };
  return (
    <section className="space-y-3 border-t border-border pt-3">
      <div className="flex items-center justify-between gap-4">
        <SpotifyLogo />
        {!connected ? (
          <Button variant="outline" size="sm" onClick={onSetup}>
            <T>Connect Spotify</T>
          </Button>
        ) : (
          <Button variant="outline" size="sm" loading={busy} onClick={() => void disconnect()}>
            <T>Disconnect</T>
          </Button>
        )}
      </div>
      {connected ? (
        <>
          <p role="status" className="text-sm text-muted-foreground">
            {error ? (
              <T>Couldn’t remove the saved login. Try disconnecting again.</T>
            ) : status === "expired" ? (
              <T>Sign-in expired. Disconnect and sign in again.</T>
            ) : status === "unavailable" ? (
              <T>Playback unavailable. T3 Code will retry automatically.</T>
            ) : status === "checking" ? (
              <T>Checking playback…</T>
            ) : playlist ? (
              <T>Scene changes apply to the playing playlist.</T>
            ) : (
              <T>Play a playlist to switch scenes automatically.</T>
            )}
          </p>
          <SpotifyCover compact />
        </>
      ) : null}
    </section>
  );
}
