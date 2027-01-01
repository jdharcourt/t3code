# T3 Code (unofficial fork)

This custom desktop frontend is based on [T3 Code](https://github.com/pingdotgg/t3code). It is independent of T3 Tools, Inc. and is neither endorsed nor maintained by them.

Your existing T3 Code installation runs the local server, manages permissions and keeps your conversations.

## Open T3 Code

1. Download `t3code-web.tar.gz` from the [latest release of this fork](https://github.com/jdharcourt/t3code/releases/latest) and extract it to a folder you control.
2. In T3 Code, choose **View → Use Custom Frontend** and select the folder containing `index.html`. Review the trust prompt. This folder and future changes to it run with the app’s permissions.
3. Choose a project to see its chats. **All projects** returns to the directory, where projects with running chats appear first. **All threads** opens the combined inbox.

**Usage** shows the tightest account limits and when they reset. The controls in the right panel let you choose which project, Git, task, and context details to display.

To go back, choose **View → Restore Bundled Frontend**. See the [desktop frontend guide](./docs/user/custom-frontends.md) for recovery instructions.

## Cloud agents

Set up **Hoplite** or **Codex Cloud** in **Settings → Providers**. In a new chat, choose the provider, model and reasoning level in the model picker. To continue existing work, open **Thread details** at the top right and choose a provider under **Continue in**. Responses and progress appear in the same chat.

The [cloud setup guide](./docs/user/providers-acp.md#cloud-agents-in-this-fork) covers ChatGPT sign-in, Hoplite MCP, and what leaves the machine. Review untracked files before handing off a repository.

## Backgrounds

Open **Chat background** in the sidebar or under **Settings → Appearance**. Select a landscape, generate another variation, or turn a photograph into ASCII. Uploaded PNG, JPEG, and WebP files stay on the device. T3 Code re-encodes one local image at a time. **Remove** deletes that copy.

**Connect Spotify** is optional. Add `http://127.0.0.1:43821/spotify/callback` to your app in the [Spotify developer dashboard](https://developer.spotify.com/dashboard). Enter the public client ID in T3 Code, sign in through the browser, then paste the full return address into T3 Code. The loopback page can show a connection error because the return address is copied manually. Keep the address and any credentials private.

T3 Code uses [PKCE](https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow) and requests read-only playback status. While the window is visible, the playing playlist selects a repeatable scene. Pick another scene to remember it for that playlist. Pausing restores the regular background. The original cover links to Spotify in the details panel so no text obscures the artwork. Disconnecting removes the saved sign-in and playlist choices on this device. You can also [revoke access at Spotify](https://www.spotify.com/account/apps/).

## Automatic updates from cloud agents (Mac)

Hoplite and Codex Cloud can push a branch and open a pull request on this fork. **Only after merge to main** does GitHub Actions build and publish the tested frontend and cloud bridge. Push builds do not wait for an upstream merge. A branch push, chat message or failed build cannot trigger an installation.

For an existing custom frontend in either Waypost or T3 Code Frontend (exactly one), download and extract this fork's source, open [packaging/t3code](./packaging/t3code), double-click **Enable.command** and confirm. Requires Python 3.9+ on macOS. This trusts future releases with T3's permissions. A per-user login item checks every five minutes, verifies the publisher, current main commit and archive digest, then replaces the entry point last so T3 reloads. Open windows can refresh during work. Active provider processes may keep the old bridge until a new session. No inbound port, remote shell or GitHub login is needed.

Double-click **Disable.command** to stop future checks without uninstalling T3. Check `frontend-updates.log` beside the web folder for errors. Don't run the manual follower at the same time.

## Nightly updates

The [nightly workflow](./.github/workflows/t3code-nightly.yml) follows the published T3 Code nightly feed. A successful build tests a merge before advancing the fork and publishing its web archive. A source conflict or failed test stops the update. The desktop app and its server use their own update track in **Settings → About**. Save your work before installing a downloaded desktop update.

On macOS, with Python 3.9 or later, run the following command from this checkout to install the latest release in `~/Library/Application Support/T3 Code Frontend/web`. It checks GitHub’s SHA-256 digest and stages the files before replacing the entry point.

```sh
python3 packaging/t3code/update.py
```

Select that folder as the custom frontend once. To follow future releases automatically, open this checkout in T3 Code and run **Follow T3 Code nightlies on Mac** from the project scripts, or run `python3 packaging/t3code/update.py --follow`. Keep the command open to receive updates. A successful update reloads the frontend. The updater leaves the desktop app and servers running and does not register a background service.

To build from source, follow [the development guide](./docs/operations/00_development.md), run `vp build` in `apps/web`, and select `apps/web/dist`. The [upstream documentation](./docs/README.md) covers agent setup, source control and connected environments.

## Credits

The controls use [Notra UI](https://ui.usenotra.com/introduction) registry components, including its [button](https://ui.usenotra.com/components/button), input, switch and step slider, adapted to the host app’s existing controls. The sidebar, card layout and visual treatment also draw on Notra and [Hoplite](https://hoplite.sh/).

The three pixel scenes are drawn in [code](./apps/web/src/components/backgrounds/pixelScenes.ts). The ASCII scenes use public-domain photographs of [the Tetons by Ansel Adams](https://commons.wikimedia.org/wiki/File:Adams_The_Tetons_and_the_Snake_River.jpg), [Buzz Aldrin on Apollo 11](https://commons.wikimedia.org/wiki/File:Aldrin_Apollo_11.jpg), and [Earth from the Moon](https://commons.wikimedia.org/wiki/File:Earth-moon.jpg). Spotify logos and artwork belong to their respective owners and follow [Spotify’s design guidelines](https://developer.spotify.com/documentation/design).

The upstream source is distributed under the [MIT license](./LICENSE). See the [trademark policy](./TRADEMARK.md) for branding restrictions.
