# Waypost

Waypost is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). It is independent of T3 Tools, Inc. and is neither endorsed nor maintained by them.

Waypost is a custom desktop frontend. Your existing T3 Code installation runs the local server, manages permissions and keeps your conversations.

## Open Waypost

1. Download `waypost-web.tar.gz` from the [latest Waypost release](https://github.com/jdharcourt/waypost/releases/latest) and extract it to a folder you control.
2. In T3 Code, choose **View → Use Custom Frontend** and select the folder containing `index.html`. Review the trust prompt. This folder and future changes to it run with the app’s permissions.
3. Choose a project to see its chats. **All projects** returns to the directory, where projects with running chats appear first. **All threads** opens the combined inbox.

**Usage** shows the tightest account limits and when they reset. The controls in the right panel let you choose which project, Git, task, and context details to display.

To go back, choose **View → Restore Bundled Frontend**. See the [desktop frontend guide](./docs/user/custom-frontends.md) for recovery instructions.

## Backgrounds

Open **Chat background** in the sidebar or under **Settings → Appearance**. Select a landscape, generate another variation, or turn a photograph into ASCII. Uploaded PNG, JPEG, and WebP files stay on the device. Waypost re-encodes one local image at a time. **Remove** deletes that copy.

**Connect Spotify** is optional. Add `http://127.0.0.1:43821/spotify/callback` to your app in the [Spotify developer dashboard](https://developer.spotify.com/dashboard). Enter the public client ID in Waypost, sign in through the browser, then paste the full return address into Waypost. The loopback page can show a connection error because the return address is copied manually. Keep the address and any credentials private.

Waypost uses [PKCE](https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow) and requests read-only playback status. While the window is visible, the playing playlist selects a repeatable scene. Pick another scene to remember it for that playlist. Pausing restores the regular background. The original cover links to Spotify in the details panel so no text obscures the artwork. Disconnecting removes the saved sign-in and playlist choices on this device. You can also [revoke access at Spotify](https://www.spotify.com/account/apps/).

## Nightly updates

The [Waypost workflow](./.github/workflows/waypost-nightly.yml) follows the published T3 Code nightly feed. A successful build tests a merge before advancing the fork and publishing its web archive. A source conflict or failed test stops the update. The desktop app and its server use T3 Code’s own update track in **Settings → About**. Save your work before installing a downloaded desktop update.

On macOS, with Python 3.9 or later, run the following command from this checkout to install the latest release in `~/Library/Application Support/Waypost/web`. It checks GitHub’s SHA-256 digest and stages the files before replacing the entry point.

```sh
python3 packaging/waypost/update.py
```

Select that folder as the custom frontend once. To follow future releases automatically, open this checkout in T3 Code and run **Follow Waypost nightlies on Mac** from the project scripts, or run `python3 packaging/waypost/update.py --follow`. Keep the command open to receive updates. A successful update reloads the frontend. The updater leaves the desktop app and servers running and does not register a background service.

To build from source, follow [the development guide](./docs/operations/00_development.md), run `vp build` in `apps/web`, and select `apps/web/dist`. The [upstream documentation](./docs/README.md) covers agent setup, source control and connected environments.

## Credits

The controls use [Notra UI](https://ui.usenotra.com/introduction) registry components, including its [button](https://ui.usenotra.com/components/button), input, switch and step slider, adapted to the host app’s existing controls. The sidebar, card layout and visual treatment also draw on Notra and [Hoplite](https://hoplite.sh/).

The three pixel scenes are drawn in [code](./apps/web/src/components/backgrounds/pixelScenes.ts). The ASCII scenes use public-domain photographs of [the Tetons by Ansel Adams](https://commons.wikimedia.org/wiki/File:Adams_The_Tetons_and_the_Snake_River.jpg), [Buzz Aldrin on Apollo 11](https://commons.wikimedia.org/wiki/File:Aldrin_Apollo_11.jpg), and [Earth from the Moon](https://commons.wikimedia.org/wiki/File:Earth-moon.jpg). Spotify logos and artwork belong to their respective owners and follow [Spotify’s design guidelines](https://developer.spotify.com/documentation/design).

The upstream source is distributed under the [MIT license](./LICENSE). See the [trademark policy](./TRADEMARK.md) for branding restrictions.
