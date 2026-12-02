# Copilot Portal

A mobile-friendly web portal for GitHub Copilot CLI sessions. Start the server on your PC, then open the URL on any device — same network via QR code, or anywhere via DevTunnels.

## Features

- **Chat with Copilot** — full session management, model switching, tool approvals
- **Image attachments** — paste, drag & drop, or pick images to include in messages
- **Context window bar** — visual breakdown of token usage (system, messages, free space)
- **Rich model picker** — effective effort and context on a single-line label; supported effort/context controls inside the picker, plus context size, vision/thinking support, and cost multiplier per model
- **Agent picker** — select custom agents from `~/.copilot/agents/` or `.github/agents/`
- **Guides & Prompts** — markdown instructions and canned prompts, import from Gists
- **Working directory** — browse and change per-session CWD with folder picker
- **Themes** — per-session color themes with randomizer
- **Mobile-first** — responsive design, PWA support, touch-friendly
- **Multi-device** — use the same session from PC and phone simultaneously
- **In-portal updates** — check for and apply CLI/SDK updates without leaving the browser. Updates use only npm's configured registry (never a public-npm fallback), and Portal's own installs allow registry downloads served from another host when npm 12's `allow-remote` default would block an approved proxy
- **Remote access** — DevTunnel integration for HTTPS access from anywhere
- **Run in a container** — optional headless/NAS deployment via a published Docker image (TrueNAS SCALE, Synology, any Docker host)

## Dependencies

Copilot Portal installs what it needs on first run. If **Node.js 22+** or **PowerShell 7** (optional — used by the Copilot CLI to run some tools) aren't already present, they're installed via `winget`, which may prompt for elevation (UAC). The **Copilot runtime** ships with Portal's SDK dependency, so there's nothing to install for normal use. The standalone **GitHub Copilot CLI** is optional: Portal uses it only for the "Sign in with GitHub" screen and the console's TUI mode, and you install and update it yourself (`winget install GitHub.Copilot`). Without it, sign in with `gh auth login` or provide a token instead.

You do need a **GitHub account with Copilot access** — check at [github.com/settings/copilot](https://github.com/settings/copilot).

For an always-on headless/NAS deployment instead, jump to [Run in a container](#run-in-a-container-headless--nas).

### Which Copilot runtime and DevTunnel Portal uses

Portal runs the Copilot runtime bundled with its SDK (`@microsoft/copilot-sdk-<platform>`), launched by full path, so the runtime always matches the SDK. It never uses whichever `copilot` comes first on PATH (VS Code's shim, a WinGet/Store install, an npm global), which caused protocol-version mismatches. Set `COPILOT_CLI_PATH` to deliberately use a different runtime. On Windows the shared CLI server runs from a copy in `.cli-runtime\` so in-app updates can replace the SDK while it's running; the first start after an SDK update makes that copy and can take a minute.

If a CLI server is already listening on port 3848, Portal checks its version first. It replaces a stale server that Portal itself launched, attaches to a compatible external one (logging any version difference), and uses standalone mode instead of attaching to an incompatible one. Updates and dependency refreshes verify that the per-platform package holding the runtime is present and reinstall it if npm left it out.

The in-app updater offers only SDK updates, since the runtime moves with the SDK; it shows the runtime version an SDK update brings. It does not install or update the standalone Copilot CLI. For sign-in and TUI mode, Portal finds the installed copies (PATH plus WinGet's install location), preferring one that matches the runtime's version, otherwise the newest that works, and warns before TUI mode when the versions differ. The container image installs the standalone CLI itself, pinned to the runtime's version.

For DevTunnel, Portal finds every `devtunnel` on the machine (PATH plus WinGet's install locations), runs the newest, and logs which one it chose. After an upgrade, or when the tunnel service rejects the CLI as outdated, it re-checks and switches to a newer copy if one exists.

## Getting Started (Windows)

Open **PowerShell** and run the one-line installer:

```powershell
powershell -ex bypass "iex (irm https://aka.ms/copilotportal-install)"
```

A small installer window downloads the latest release, ensures Node.js is present, and creates Start Menu / Desktop shortcuts. Click **Open Portal** when it finishes — your browser opens to the GitHub sign-in screen automatically.

### Manual install (any platform)

Prefer to do it by hand, or on macOS/Linux?

1. Download and unzip the [latest release](https://github.com/shannonfritz/copilot-portal/releases/latest) to a folder (e.g. `C:\copilot-portal`).
2. Run `start-portal.cmd` (Windows) or `sh start-portal.sh` (macOS/Linux).
3. Sign in to **GitHub** from the browser when it opens.

On first run, the script will:
- Install **Node.js** and (optionally) **PowerShell 7** via winget if missing — restart the terminal after a Node install
- Install npm dependencies (including the bundled Copilot CLI)
- Start the server and open your browser to the sign-in screen (auto-launch is on by default; toggle with **`L`**, or press **`l`** to open it anytime)

<a href="img/screenshot-sessions.png"><img src="img/screenshot-sessions.png" width="800" alt="Session picker"></a>

<p>
<a href="img/screenshot-tools.png"><img src="img/screenshot-tools.png" width="395" alt="Tool summaries"></a>
<a href="img/screenshot-approvals.png"><img src="img/screenshot-approvals.png" width="395" alt="Approval flow"></a>
</p>

## Run in a container (headless / NAS)

Prefer an always-on, headless deployment (TrueNAS SCALE, Synology, or any Docker
host)? A published image bundles the portal **and** the Copilot CLI with a ready
agent toolset (Python/`uv`, `git`, `gh`, `jq`, PowerShell, …):

```bash
docker run -d -p 3847:3847 \
  -v copilot-home:/home/copilot \
  -v portal-data:/app/data \
  -v "$(pwd)/work:/work" \
  ghcr.io/shannonfritz/copilot-portal:latest
# then open http://<host>:3847 and sign in to GitHub from the web UI
```

Or use the repo's `docker-compose.yml`. Auth, sessions, and agent-installed tools
persist in the `copilot-home` volume across image updates. See
**[docs/DOCKER.md](docs/DOCKER.md)** for the full guide — volumes, authentication,
the TrueNAS Custom App walkthrough, sharing `/work` over SMB, and updates.

## MCP servers

Marketplace MCP plugins are loaded by the CLI's native configuration discovery, which resolves plugin-relative paths and respects plugin configuration. Portal retains user MCP configurations from `~/.copilot/mcp-config.json` but does not inject raw plugin manifests as session overrides. After updating Portal, reopen affected sessions so the corrected configuration can take effect.

## Model settings

The current compatibility baseline is Copilot SDK 2.0.3 (`@microsoft/copilot-sdk`), whose bundled runtime is CLI 1.0.116. The dependency lockfile pins it for container builds; an already-running external CLI must be updated and restarted separately.

Message timestamps use local date and time (`YYYY-Mmm-dd` followed by your locale's time format). Assistant responses also show the producing model identifier when the CLI records it on that message, including in history and synchronized replies. Missing model attribution is omitted rather than inferred from the session's current selection or Auto setting.

Model reasoning appears in a collapsible Thought. It streams live when the model sends it incrementally, then is replaced by the complete reasoning the CLI records, so it is never duplicated. Recorded reasoning is also restored when a session is reloaded. Reasoning from a step with no visible text, such as right before an `ask_user` question, is shown as its own row above the question.

The model settings row has three independent pickers on one line: `Model ▾ · Effort ▾ · Context ▾`. The model name truncates first on narrow screens. Each picker opens its own menu; selecting an option closes it. Context choices show the runtime catalog's tier-specific window sizes, including input and output capacity (for example, `328K` and `1.1M`), rather than just Standard and Long. When a tier's total size is not advertised, its menu says so; the row can still show the live session's measured input allowance, explicitly labelled `input`. The usage bar above the row measures input allowance, not the combined input/output window.

An explicit effort or an advertised model-default effort is shown by name. When neither is reported, the effort picker says Default: since CLI 1.0.77, an omitted effort can be chosen by the service, and the SDK does not necessarily report that resolved level. Portal preserves Copilot's default unless you explicitly select a level; it does not guess or silently set an override just to display a value. The picker's Default option clears an explicit override. None is a separate, explicit effort choice when advertised by the model.

Effort levels and long-context availability come from the runtime catalog. Long context can have different pricing; reducing context may require explicit compaction confirmation. Queued changes are marked below the row while its values retain the effective settings. Draft-session selections are applied before the first prompt.

Auto is an option in the Model picker. Selecting it replaces Effort and Context with an Optimized for picker. Advertised routing preferences and disabled states take precedence. When routing metadata is absent for a Copilot catalog (or a legacy catalog with no provider roster), the picker offers the three documented Copilot tiers: Efficiency, Balance, and Intelligence. This fallback is identified in the menu, leaves validation to the CLI, and does not assume which tier Copilot default resolves to. It is not used for catalogs advertising only other providers or an explicitly empty tier list. Opening the optimization picker refreshes the session catalog without its cache. Draft sessions explain that optimization choices are available after creation. Switching to a specific model omits the Auto-only routing parameter. Pending/activating Auto preferences are shown separately from the effective preference and may need a subsequent user turn to take effect. The input-usage bar remains visible for Auto sessions.

## Console Keys

While the server is running, press a key in the terminal:

| | Access | | Server |
|---|---|---|---|
| **q** | QR code & URL | **c** | CLI console |
| **l** | Launch browser | **u** | Check updates |
| **L** | Auto-launch on/off | **r** | Restart |
| **t** | Start/stop tunnel | **T** | Security reset |
| | | **x** | Exit |

**Auto-launch** (Shift+L) toggles whether the browser opens automatically on startup. It's on by default. After the server is ready (or a 15-second readiness timeout), Portal waits another 15 seconds for restored browser tabs to reconnect, then opens a browser only if no client is connected. Press **l** to open immediately; doing so cancels the pending automatic launch.

**Tunnel** creates a DevTunnel for remote access (HTTPS from anywhere). Press **t** to start, **t** again to stop. First time, it asks about access settings. The tunnel auto-restarts after a server restart.

**Security reset** (Shift+T) destroys the tunnel, rotates the access token, and disconnects all clients. Use if a URL was compromised. Press **q** for a new QR code, then **t** for a new tunnel.

<a href="img/screenshot-console.png"><img src="img/screenshot-console.png" width="800" alt="Console keys"></a>

## Guides & Prompts

Guides are markdown files that teach Copilot how to behave for a session. Prompts are canned queries that appear in an overlay above the message box.

- Click the map icon in the header to browse, apply, edit, or create guides and prompts
- **+ New** — start from scratch, pick from example templates, or import from a GitHub Gist URL
- Prompts float above the input area without resizing the chat
- Files live in `data/guides/` and `data/prompts/` — same filename pairs them
- Prompts stack across multiple sources and persist per session

<p>
<a href="img/screenshot-guides.png"><img src="img/screenshot-guides.png" width="395" alt="Guides panel"></a>
<a href="img/screenshot-prompts.png"><img src="img/screenshot-prompts.png" width="395" alt="Prompts tray"></a>
</p>

### Importing

Share guides via GitHub Gists using the naming convention:
```
my-guide_guide.md       → guide content
my-guide_prompts.md     → companion prompts
```

Import via **+ New → Import from URL** in the portal.

## Mobile & PWA

- Scan the QR code to open on your phone (same network)
- Use Share → Add to Home Screen for a standalone app experience
- Press **t** in the terminal for remote access via DevTunnel

<p>
<a href="img/screenshot-mobile1.png"><img src="img/screenshot-mobile1.png" width="260" alt="Mobile chat"></a>
<a href="img/screenshot-mobile2.png"><img src="img/screenshot-mobile2.png" width="260" alt="Mobile approvals"></a>
<a href="img/screenshot-mobile3.png"><img src="img/screenshot-mobile3.png" width="260" alt="Mobile session"></a>
</p>

## Security

- All API and WebSocket endpoints require a token (generated on first run, saved to `data/token.txt`)
- Security headers: CSP, HSTS (over tunnel), X-Frame-Options, referrer policy
- Rate limiting on failed auth attempts
- Press **T** to rotate the token and revoke all access

## Architecture

The portal connects to a headless Copilot CLI server running in the background. Messages are bidirectional — the CLI console and portal share the same sessions.

```mermaid
graph TD
    Browser["📱 Browser / PWA"] -->|"ws:// (LAN)"| Portal["Portal Server :3847"]
    Phone["📱 Mobile"] -->|"wss:// (tunnel)"| Tunnel["🌐 DevTunnel"]
    Tunnel -->|HTTPS| Portal
    Portal -->|SDK JSON-RPC| CLI["Copilot CLI :3848"]
```

<details>
<summary>ASCII version</summary>

```
  📱 Browser / PWA          📱 Mobile
        │                       │
    ws:// (LAN)          wss:// (tunnel)
        │                       │
        ▼                       ▼
  Portal Server :3847 ◄── 🌐 DevTunnel
        │
   SDK JSON-RPC
        │
        ▼
  Copilot CLI :3848
```
</details>

## Configuration

| Flag | Default | Description |
|---|---|---|
| `--port N` | 3847 | Portal server port |
| `--cli-url URL` | auto | Connect to a specific CLI server |
| `--data DIR` | `data/` | Data directory for token, rules, guides |
| `--new-token` | — | Generate a new access token on start |
| `--launch` | — | Open browser on start |
| `--no-qr` | — | Suppress QR code output |

---

## Development

For contributors working from the source repository.

```bash
npm install          # install dependencies
npm run build        # build server + web UI
npm run package      # create release zip
```

Run `node tools/test-sdk-compat.mjs` for offline regressions covering shell output, model settings/picker controls, model-switch outcomes/confirmation, and runtime-first interrupted-session recovery. These tests do not launch the CLI or modify real session transcripts.

### Versioning

- **Version** (`v0.8.0`) — semver in `package.json`, bumped for releases
- **Build** (`260414-01`) — `YYMMDD-NN` in `BUILD`, auto-incremented by `npm run package`

### Project Structure

```
src/              Server source (TypeScript)
webui/src/        React UI source
dist/             Compiled output
examples/         Shipped guide/prompt templates (read-only)
data/             User runtime data (gitignored)
docs/             Design docs and specs
```
