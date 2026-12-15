import { expect, it } from "vite-plus/test";
import { beginSpotify, coverUrl, playingPlaylist, spotifyCode, spotifyRedirect } from "./spotify";

it("requests only playback state and keeps the PKCE verifier local", async () => {
  const login = await beginSpotify("a".repeat(32));
  const url = new URL(login.url);
  expect(url.origin).toBe("https://accounts.spotify.com");
  expect(url.searchParams.get("scope")).toBe("user-read-playback-state");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("code_challenge")).toHaveLength(43);
  expect(url.searchParams.get("redirect_uri")).toBe(spotifyRedirect);
  expect(url.searchParams.has("client_secret")).toBe(false);
  expect(login.url).not.toContain(login.verifier);
  expect((await beginSpotify(login.clientId)).state).not.toBe(login.state);
  await expect(beginSpotify("x".repeat(32))).rejects.toThrow();
});

it("accepts only a unique, matching, unexpired redirect", async () => {
  const login = await beginSpotify("1".repeat(32));
  const address = spotifyRedirect + "?state=" + login.state + "&code=sample";
  expect(spotifyCode(login, address)).toBe("sample");
  for (const bad of [
    address.replace("127.0.0.1", "example.com"),
    address.replace("43821", "43822"),
    address.replace("/callback", "/unknown"),
    address + "&state=x",
    address + "&code=x",
    address + "#fragment",
    address + "&error=denied",
    address.replace(login.state, "wrong"),
    address + "x".repeat(4096),
  ]) {
    expect(spotifyCode(login, bad)).toBeNull();
  }
  expect(spotifyCode({ ...login, expires: 0 }, address)).toBeNull();
});

it("applies a scene only to an active playlist", () => {
  const id = "aB4".repeat(7) + "3";
  const context = { uri: "spotify:playlist:" + id, type: "playlist" };
  expect(playingPlaylist({ is_playing: true, context })).toBe(id);
  expect(playingPlaylist({ is_playing: false, context })).toBeNull();
  for (const other of [
    null,
    { ...context, type: "album" },
    { ...context, uri: context.uri + "?bad" },
    { ...context, uri: "spotify:playlist:../../secret" },
    { uri: 7 },
  ]) {
    expect(playingPlaylist({ is_playing: true, context: other })).toBeNull();
  }
});

it("only displays HTTPS artwork from Spotify's image hosts", () => {
  const valid = "https://i.scdn.co/image/sample";
  expect(coverUrl([{ url: valid }])).toBe(valid);
  expect(coverUrl([{ url: "https://image-cdn-ak.spotifycdn.com/a" }])).toBe(
    "https://image-cdn-ak.spotifycdn.com/a",
  );
  for (const url of [
    "https://i.scdn.co.evil.example/a",
    "https://name@i.scdn.co/image",
    "data:image/svg+xml,bad",
    "http://i.scdn.co/image",
    "https://i.scdn.co:3000/a",
    null,
  ]) {
    expect(coverUrl([{ url }])).toBeNull();
  }
});
