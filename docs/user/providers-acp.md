# ACP providers

T3 Code can run any coding agent from the official [ACP Registry](https://agentclientprotocol.com/get-started/registry) or any local ACP-compatible command. Enable built-in providers such as Codex, Claude, Grok Build, OpenCode, Pi, GitHub Copilot, and Antigravity directly in **Settings → Providers**.

T3 Code negotiates ACP v2 preview when supported and falls back to ACP v1 automatically. For `claude-agent-acp`, set `CLAUDE_AGENT_ACP_EXPERIMENTAL_V2=0` in the instance's environment overrides if you need ACP v1.

## Add an agent

- **From the ACP Registry**: Open **Settings → Providers → Add provider**, search under **More agents** for an agent compatible with your server, click **Choose**, then **Add provider**. T3 Code then opens its settings, where you sign in. Registry agents are third-party code—review an agent's source and license before adding it. On mobile, choose **Add provider → ACP Registry**; the agent is downloaded onto each environment you chose when you add it.
- **Local ACP command**: Choose **Add provider → Set up manually → Run a local command**, then enter the command, its literal arguments (one per row—no shell expansion; e.g., `dsh` with `--profile` and `acp`), and a display name. On mobile, choose **Add provider → Enter manually** and set **Agent source** to **Local command**.

## Cloud agents in this fork

The machine running the T3 server needs Node.js, the provider’s CLI, and the `cloud-agent.mjs` file from this fork’s frontend archive. Use a copy you trust. When you connect from another device, set these up on the server.

1. Install the [Hoplite CLI](https://hoplite.sh/docs/cli/mcp-server) for MCP sign-in or a [Codex CLI](https://developers.openai.com/codex/cli/) that supports `codex exec --cloud` and `codex debug models --bundled`.
2. Open **Settings → Providers** and choose the cloud provider. On mobile, use **Add provider**. Check the path to `cloud-agent.mjs` beside `index.html`. On macOS, the desktop and web apps look in the updater’s folder and the earlier Waypost folder. If the path is empty, use **Choose folder** on the local desktop or enter the absolute path on the T3 host. From a source build, use `apps/web/dist/cloud-agent.mjs`.
3. Leave the project or environment blank to match the current repository. Hoplite uses the GitHub origin and asks before creating a linked project. If several projects match, specify the project ID. For Codex Cloud you can enter a saved environment ID. A fixed ID applies across repositories, so check the target before switching.
4. Save the provider and choose **Sign in** if prompted. For Hoplite, approve MCP access to your workspace. For Codex, use [ChatGPT OAuth](https://developers.openai.com/codex/auth/) or **ChatGPT (device code)** on a remote host. An OpenAI API key alone cannot start a Codex Cloud task.
5. In a new chat, choose **Start in** in the top-right thread details panel or select the cloud provider in the model picker. Pick a model and a reasoning level. Use **Include local changes** to send the worktree on the next turn. The first message starts the cloud task.

The bridge uses the host’s Codex login and Hoplite MCP authorization. If terminal sign-in is unavailable, run `codex login` or `hoplite mcp start` on the host and refresh providers. The Hoplite MCP login is separate from the key created by `hoplite login`. If the model picker still lists only two generic cloud choices after opening a chat, refresh providers in **Settings → Providers**. Disable a provider there to stop using it without signing out other sessions.

For an existing conversation, let the current turn finish or stop it, then choose **Continue in** and a provider in thread details. On mobile, use the thread menu. This starts a cloud turn immediately and may incur provider charges. T3 keeps the conversation in place. The selected model and reasoning level carry over when available. The local bridge speaks T3’s provider protocol and uses Hoplite’s hosted MCP service or the Codex cloud CLI for remote work. T3 shows progress and resumes the remote thread for follow-ups. To return to local work, select a local provider in the model picker. Check the provider for outstanding work after a disconnect or cancellation.

### What gets transferred

- T3 sends its handoff history and the current request. It includes supported images from the loaded conversation since the last context reset. The bridge can recover omitted messages from the same thread, within the handoff range. It stops if required history cannot be recovered or the request is too large. Private reasoning, live terminals, and the original provider’s tool state stay behind. Put any other files the agent needs inside the worktree. A path outside the worktree won’t give a cloud agent access to the file.
- For a Git project, the bridge snapshots the active worktree, including local commits, staged and unstaged edits, deletions, and untracked files. Ignored untracked files stay local. Review the files and chat for credentials first. Automatic checks catch some common credential formats. Resolve conflicts first and transfer nested repositories separately.
- If the active branch is already pushed to origin, T3 reuses that commit and sends only newer changes. For a matching GitHub project, Hoplite starts from the published branch. It receives any remaining edits as a binary-capable Git patch, compressed when needed. Codex Cloud receives small patches in the request. The agent gets the base and expected tree ID and instructions to stop if it cannot reproduce the snapshot. Without a known remote base, the patch covers the full worktree. The local index and checkout stay in place.
- Larger snapshots require your approval to push a new `feat/t3-cloud-…` branch to the matching GitHub origin. Check who can read the repository, especially if it is public. The branch contains the file snapshot only. The cloud agent needs read access. Delete the branch on GitHub once the agent no longer needs it. For patches over 32 MiB, push the work you want to share yourself and point the agent at that branch.
- The cloud workspace is independent. Bring completed work back through Git or a pull request. Selecting a local provider does not overwrite your checkout.

## Installation and updates

Registry agents run on your T3 Code server (including when accessed remotely) and install under `<t3-home>/tools/<agent-id>/<version>/` with SHA-256 verification when provided. T3 Code checks for Registry updates in the background and installs them on the next provider refresh. Set **Executable override** to use your own local binary instead.

## Sign in

Open the agent's account section in **Settings → Providers** and click **Sign in** (choose an auth method if multiple are offered).

- **Browser sign-in**: Opens the auth URL on your device while the agent runs on the server.
- **Terminal sign-in**: Runs in an in-app terminal on the server (or uses a response field on mobile).
- **API keys**: Add required variables in the instance's **Environment variables** and mark keys **Sensitive**.

Credentials stay in the agent's own store; changing a shared login stops running threads for that agent on the server while keeping history.

## Models, commands, and native sessions

- **Models & options**: Reported automatically by the agent in the model picker. Add unlisted model IDs under **Custom models**.
- **Commands & skills**: Agent slash commands appear under **Provider** in `/`; `$`-prefixed commands appear in the `$` skill menu.
- **Native sessions**: When supported by the agent, select it in **Settings → Providers**, choose a project, and select **List sessions** to import existing sessions into T3 Code threads. On mobile, open the agent in **Settings → Providers** and tap **Native sessions**.
- **Text generation**: Select an ACP model in **Settings → Threads → Text generation model** to generate titles, commit messages, and PR descriptions.

## Permissions and terminals

Registry agents enforce their own sandbox and approval rules (switchable via their mode picker in model options). When an agent asks for approval, T3 Code answers according to the thread's [permission mode](./permission-modes.md):

- **Supervised**: Shows approval requests in chat.
- **Auto-accept edits**: Auto-approves edits inside the thread's folders; asks for everything else.
- **Auto** and **Full access**: Approves automatically.

File reads and searches never wait for approval. Devin runs commands in T3 Code terminals; other agents run their own terminals and report output/exit status.

## Token usage

T3 Code records per-turn token usage from any ACP agent that returns standard `PromptResponse.usage` counters (leaving turns as unavailable when an agent omits `usage`). Older agents that report cumulative session totals instead of per-turn counters can inflate recorded turn totals until fixed upstream.

## Checkpoints

Checkpoint rollback restores workspace files as usual. Because ACP agents cannot rewind their own conversation, the next turn starts a fresh session with the kept conversation history.
