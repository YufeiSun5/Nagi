<div align="center">

# Nagi Browser (静航)

[English](https://yufeisun5.github.io/Nagi/) · [日本語](https://yufeisun5.github.io/Nagi/ja.html) · [中文](https://yufeisun5.github.io/Nagi/zh.html)

**Background navigation for AI agents, with shared control of the same live page.**

A local macOS and Windows multi-slot Chromium browser built for Codex and MCP agents — designed so AI works quietly in the background while you watch or operate the same live page alongside the agent.

![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-0F172A?style=flat-square&logo=apple&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-Chromium-0284C7?style=flat-square&logo=electron&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP%20%26%20stdio-4F46E5?style=flat-square)
![Node](https://img.shields.io/badge/Node.js-26-059669?style=flat-square&logo=node.js&logoColor=white)

</div>

---

## Table of Contents

- [Why Nagi? Pain Points Solved](#why-nagi-pain-points-solved)
- [System Architecture](#system-architecture)
- [Same-Page Human-AI Handover](#same-page-human-ai-handover)
- [Key Capabilities](#key-capabilities)
- [Quick Start](#quick-start)
- [Unattended & Background Launch](#unattended--background-launch)
- [Connecting Codex & MCP Clients](#connecting-codex--mcp-clients)
  - [Option 1: Local Codex Plugin (Recommended)](#option-1-local-codex-plugin-recommended)
  - [Option 2: Workspace stdio Bridge](#option-2-workspace-stdio-bridge)
- [Core MCP Tools & Governance](#core-mcp-tools--governance)
  - [Desktop Settings & Extensions via MCP](#desktop-settings--extensions-via-mcp)
  - [Slot Leases & Subagent Hot Handover](#slot-leases--subagent-hot-handover)
  - [Capability Packs & Per-Platform Tool Policies](#capability-packs--per-platform-tool-policies)
  - [Page State Indexing, On-Demand Actions & Screenshots](#page-state-indexing-on-demand-actions--screenshots)
  - [Table Row & Fence-Scoped Targeting](#table-row--fence-scoped-targeting)
  - [Hot-Reloadable Workflow Plugins](#hot-reloadable-workflow-plugins)
- [Enterprise Managed Site Case Study: WOS 4.5](#enterprise-managed-site-case-study-wos-45)
- [Benchmarks & Verification](#benchmarks--verification)

---

## Why Nagi? Pain Points Solved

Running real-world browser automation with AI agents (headless Playwright, driving a personal Chrome window, or pure vision-based clicking) consistently breaks down on six practical problems:

| Pain Point | Traditional Browser Automation | How Nagi Solves It |
| --- | --- | --- |
| **1. Focus stealing interrupts your work** | Headed browsers pop windows to the foreground and hijack your mouse/keyboard; pure headless browsers are opaque black boxes when things go wrong. | **Quiet background execution + low-distraction overview**: AI slots run off-screen with dedicated Chromium surfaces and fixed viewports without ever stealing macOS focus. Monitor all slots via frosted thumbnails or open a read-only **View** window while AI keeps working. |
| **2. Fragile human handoff on CAPTCHA / 2FA / login** | Headless runs stall or fail on logins, QR codes, CAPTCHAs, or unexpected modals; switching to a manual browser usually means reloading and losing form state. | **Same-Page Handover**: Clicking **Takeover** reparents the *exact* live `WebContentsView` into a desktop window — preserving unsaved inputs, modals, scroll positions, and JS memory. The agent can keep using MCP on the same page while you interact with it. Click **Hand Back** or close the window to return the page to its background host. |
| **3. Cross-account collisions & state pollution** | Sharing one browser profile across concurrent tasks or subagents causes cookies, IndexedDB, LocalStorage, and active tabs to collide. | **Strict per-slot isolation + scoped Slot Leases**: Every slot runs in its own persistent or ephemeral Electron Session partition. Master agents can mint single-slot Bearer tokens (`issue_slot_lease`) for subagents and atomically hand over or reclaim them. |
| **4. Brittle selectors & high token burn on complex UIs** | Pure screenshot loops are slow and token-heavy; raw CSS selectors misclick in nested iframes, virtualized grids (jsGrid / Tabulator), or tables with repeated "Edit" buttons. | **Same-origin Page State Index + merged outcome verification**: Lightweight isolated-world indexing (`query_page_state`, `act_on_page_state`, `run_page_flow`), row/fence targeting, region screenshots, and pixel-level `hit_test_page` cut tool payload tokens by **68%** (`2593 → 816`) with **72/72** zero-misclick accuracy. |
| **5. No verifiable business receipts or safety guardrails** | Clicking a button and sleeping N seconds cannot prove persistence; exposing unrestricted page eval and network reads on enterprise systems risks accidental writes or credential leaks. | **WriteGate + Network Receipts + Capability Packs**: Actions correlate directly with same-turn HTTP receipts and UI end-states. **Capability Packs** enforce per-platform tool policies; managed platforms add credential isolation, single-use tickets, and cold-read verification. MCP binds strictly to `127.0.0.1` with Host, Origin, and Bearer validation. |
| **6. Disconnected daily browsing & automation workflows** | Updating domain automation requires rebuilding the app; extensions and daily browsing live in a separate browser. | **Hot-reloadable workflow plugins + Personal Browser**: Workflow modules reload live without restarting Nagi. Includes an adaptive-viewport Personal Browser with one-click Chrome extension import, ZIP/CRX detection, and custom new-tab extension support. |

---

## System Architecture

Nagi separates generic Chromium automation from site-specific contracts across clean process boundaries:

<p align="center">
  <img src="docs/diagrams/architecture.svg" alt="Nagi Browser System Architecture" width="100%" />
</p>

- **Renderer & IPC (`src/renderer/`, `src/preload/`)**: Frosted slot overview, independent View/Takeover windows, settings drawer, and Capability Packs UI — communicating exclusively through validated preload IPC.
- **Slot Service & WriteGate (`src/slots/`, `src/main/`)**: Manages slot lifecycle, persistent/ephemeral profiles, per-slot `WriteGate` serialization, and zero-reload `WebContentsView` reparenting.
- **MCP Gateway & Governance (`src/mcp/`, `src/packs/`)**: Loopback Streamable HTTP server (`127.0.0.1:47136`), master & slot-scoped lease authentication, `.nagi-pack` registry with SHA-256 verification, and per-platform tool policy enforcement.
- **Browser Core & Site Engine (`src/browser/`, `src/sites/`)**: CDP input/screenshot/network/console diagnostics, isolated-world page state indexing, `browser-harness` integration, and managed site adapters (such as WOS 4.5).

For detailed module boundaries, consistency guarantees, and verification contracts, see [Architecture, Feature Map & Verification Contract](.ai/docs/architecture.md).

---

## Same-Page Human-AI Handover

Instead of tearing down pages or duplicating sessions when a human needs to step in, Nagi moves the single underlying `WebContentsView` across states under a per-slot `WriteGate`:

<p align="center">
  <img src="docs/diagrams/handover-flow.svg" alt="Same-Page Human-AI Handover Lifecycle" width="100%" />
</p>

- **Safe address bar by default**: View and Takeover windows display a read-only, one-click-copy URL bar. Right-click → **Edit URL** unlocks navigation (triggering a Takeover confirmation first if invoked from View mode).
- **Native browser ergonomics**: Taken-over pages support full Chromium native context menus, keyboard shortcuts, and multi-window parallel supervision across different slots.

---

## Key Capabilities

- **Multi-Slot Frosted Overview**: Single-column frosted thumbnails displaying platform, verified account status, and live control state (`Idle`, `AI Automating`, `Shared Control`).
- **Batch Read-Only Observation**: `observe_pages` concurrently reads DOM summaries and matching network requests across multiple slots with cursor-based pagination and automatic stale-navigation protection.
- **Capability Packs (`.nagi-pack`)**: Built-in `Core` pack plus installable site packs with manifest schema validation, SHA-256 file integrity checks, automatic rollback to the last healthy version, and per-platform tool disable rules.
- **Subagent Slot Leases**: Delegate a single live authenticated slot to a subagent without exposing the master token, then atomically hand over or reclaim control.
- **Personal Browser & Extensions**: Adaptive native viewport for personal browsing, one-click import from local Chrome extensions, automatic CRX/ZIP extension detection in downloads, and extension-powered new tab pages (e.g., iTab).

---

## Quick Start

### Production Nagi and remote MCP

On a fresh Linux server with Docker Compose v2 and a public IPv4 address, allow inbound TCP 443 and run these commands. Replace the example IP with your server's public address.

```sh
curl -fL -o nagi-relay.tar.gz https://github.com/YufeiSun5/Nagi/releases/download/v0.1.24/nagi-relay-0.1.24.tar.gz && tar -xzf nagi-relay.tar.gz
sh nagi-relay/setup.sh 203.0.113.10
```

Pass an optional HTTPS port, for example `sh nagi-relay/setup.sh 203.0.113.10 9443`. Open TCP 9443 for clients and TCP 80 for certificate renewal. 已有 Nginx 的服务器也可指定端口。两种部署方式、配对步骤及证书续期见[云中转快速部署指南](cloud/relay/README.md)。

Windows and Linux x64 instances can share one cloud relay. Sign in at `/admin` to pair each Nagi, copy its MCP address, or pause forwarding for one device or all devices. In Nagi, open **设置 → MCP 用户管理** to configure the connection and add users. Each production machine stores its own accounts, verifies logins and coordinates editing. Run the Linux desktop in a graphical session. Existing deployments can follow the [upgrade and recovery guide](cloud/relay/README.md).

### Windows x64

Run `npm ci` in the checkout. Double-click `Nagi-Dev.cmd` or run `npm run dev` to start the development build with renderer hot reload. The development build uses `%APPDATA%\Nagi Dev` and MCP port 47137.

Run `npm run package:win` to create the per-user installer in `dist\Nagi-Setup-<version>-x64.exe`. The installed app uses `%APPDATA%\Nagi` and MCP port 47136. Both editions can run together. Use the settings window to import a local `.nagi-pack` into each edition and copy its authenticated HTTP MCP configuration. The macOS stdio bridge instructions below apply to macOS.

For WOS 4.5, the pack manifest lists the host tools it uses. Managed login, leases, and authorized writes also require a compatible WOS host CLI and private login configuration. Check MCP `tools/list` for the tools available on the running instance.

In **设置 → 能力包**, choose a product and select one, several, or all of its installed packs. Export a local `.nagi-product` or start a LAN share. On the other computer, select the receiver role, enter the sender’s code, review the packages and confirm the import. Existing single-pack archives remain importable. LAN discovery uses IPv4 multicast on UDP 47139 and a separate encrypted TCP connection on the same subnet.

Set a personal tool name in the capability settings and search by that name or the technical ID. Local exports and LAN shares carry notes for selected tools. Imports keep existing local notes. MCP tool discovery uses technical IDs. The master connection can explicitly call `read_capability_tool_notes` and `set_capability_tool_note`.

Minimize the overview to keep Nagi running in the Windows system tray. Click the tray icon to reopen it. Nagi checks official GitHub releases once at startup. When a newer Windows version is available, the title bar shows an update icon. Open it to read the release notes and choose a version. The newest is expanded first. The **检查更新** button at the bottom of the Settings sidebar is available from every section. Installing verifies the SHA-256 digest before restarting. Versions through 0.1.5 need a one-time manual installation of 0.1.6 or later.

Add the release notes to `release-notes/<version>.md`. When publishing a Windows release, attach both the installer and the generated `nagi-update.json` from the same build. Nagi reads this manifest from the latest official release when GitHub rate-limits the anonymous API.

### Prerequisites

- **OS**: macOS (Apple Silicon `arm64`)
- **Runtime**: Node.js 26 & npm

### Install, Package & Launch

```sh
npm ci
npm run package:mac
open dist/mac-arm64/Nagi.app
```

> Packaged builds and development runs (`npm run dev`) share a single running instance per macOS user.

- With the master MCP connection, call `reload_capability_packs` with `{}` after staging an installed pack. The receipt includes elapsed milliseconds, active versions, tools and fallback status. Refresh `tools/list` on the same connection. Existing seat leases and open pages stay live.
- **Hot-update workflow plugins only**:
  ```sh
  npm run build:codex-plugin -- --workflows-only
  ```
  Then click **Refresh** in **Settings → Workflow Tools**.
- **Signed macOS release build** (requires a `Developer ID Application` certificate in Keychain; set `NAGI_SIGN_TEAM_ID` if multiple teams exist):
  ```sh
  npm run package:mac:signed
  ```
  Outputs to `dist/signed/mac-arm64/Nagi.app`, verifies code signing, and checks code-identity compatibility against any existing installation.

### Personal Browser & New-Tab Extensions

After installing and enabling a new-tab extension (such as iTab), select it under **Settings → General & Workspace → Extension Start Page**. Opening the Personal Browser and creating new tabs will load that extension automatically, falling back to your configured start URL or a blank tab if disabled.

### First MCP Call

Open **Settings → MCP Integration** from the top-right of the slot overview to copy your local config into Codex's `config.toml` (or install the local Codex plugin below). In a fresh Codex session:

1. Call `list_slots` to verify connectivity and inspect active slots.
2. Call `start_slot` with `profile_id`, `url` (and optional `platform` / `viewport`) to create or restore a persistent profile.
3. Pass the returned `slot_id` and `page_id` to subsequent page operations. Account badges show unverified until backed by supported page identity evidence.

---

## Unattended & Background Launch

```sh
./dist/mac-arm64/Nagi.app/Contents/MacOS/Nagi --background
```

- Re-running with `--background` keeps the existing instance hidden in the background; `--show-inactive` reveals the management window without stealing foreground focus (`--background` takes precedence if both are passed).
- On macOS, cold start binds to `~/Library/Application Support/Nagi` and `127.0.0.1:47136`. Click the Dock icon anytime to open the overview window.
- Automation scripts can read `nagi-ready.json` in that directory, verify the PID, and send an MCP `initialize` or `list_slots` request with the local Bearer token. Startup failures are logged to `nagi-errors.log`.
- `mcp.token` is a local-only secret (`0600`). Pass it via a private environment variable (`bearer_token_env_var`) rather than committing it to any workspace. The HTTP server rejects non-loopback `Host` headers and browser `Origin` headers.
- `browser-harness 0.1.13` is discovered at `~/.local/bin/browser-harness` (override via `NAGI_BROWSER_HARNESS`); check target status via `harness_status`.

---

## Connecting Codex & MCP Clients

### Option 1: Local Codex Plugin (Recommended)

Build the local marketplace and register the Nagi plugin in Codex. Once Nagi is running, new Codex sessions automatically discover `nagi_browser`:

```sh
npm run build:codex-plugin
codex plugin marketplace add "$PWD/dist/nagi-codex-marketplace"
codex plugin add nagi@nagi-local
```

The bridge and workflow tools are published to `~/Library/Application Support/Nagi/codex-plugin/`, and tokens are read directly from Nagi's private `0600` files on disk — keeping secrets out of config files. Re-run `codex plugin add nagi@nagi-local` after rebuilding or switching Node versions.

Verify the plugin integration:

```sh
npm run test:codex-plugin                # Isolated Codex install against running Nagi
npm run test:codex-plugin -- --installed # Verify locally installed plugin
```

### Option 2: Workspace stdio Bridge

Add the stdio bridge to `.codex/config.toml` inside a trusted workspace (requires a running packaged Nagi instance):

```toml
[mcp_servers.nagi]
command = "node"
args = ["/Users/admin/Documents/DEV/Nagi/scripts/nagi-mcp-stdio.mjs"]
startup_timeout_sec = 10
tool_timeout_sec = 90
```

The bridge validates the loopback listener, PID, and app ownership before performing an MCP handshake. Verify end-to-end tool discovery, image content blocks, and error handling with `npm run test:codex`.

> For WOS workspaces, appending `"--wos-bound-observe", "/Users/admin/Documents/DEV/WOS4.5VSY"` restricts `observe_pages` to root pages currently bound in the official WOS lock table, checking `wos4 lock Status` both before and after each read.

---

## Core MCP Tools & Governance

### Desktop Settings & Extensions via MCP

Desktop settings and authenticated MCP tools share the same persistence and live-broadcast pipeline:

| Tool | Purpose |
| --- | --- |
| `get_nagi_settings` | Read current theme, personal start URL, installed extensions, and local MCP endpoint. |
| `set_nagi_preferences` | Update `theme`, `startup_url`, or `startup_extension_id` (`null` clears optional fields). |
| `list_chrome_extensions`, `install_browser_extension` | Scan local Chrome extensions and import by `chrome_id`, or open the native macOS file picker. |
| `update_browser_extension`, `remove_browser_extension` | Enable, disable, pin, unpin, or uninstall extensions by `extension_id`. |
| `list_seat_browser_extensions` | Inspect extensions actually loaded in a specific slot's Electron Session. |
| `list_workflow_tools` | Refresh and inspect registered workflow tools and their plugin directory. |

### Slot Leases & Subagent Hot Handover

Delegate individual slots to subagents with least-privilege isolation:

- `issue_slot_lease`: Mints a 256-bit single-slot Bearer token bound to one `slot_id`, `holder`, and optional `ttl_seconds`. Use `capability_pack_ids` to expose only Core and selected site-pack tools on that token. Omit it for the existing tool set. An empty array exposes Core without installed site packs. `handover_slot_lease` inherits the existing selection unless the master supplies a new one.
- To find a pack from the master connection, call `list_capability_packs` with `{"catalog_only":true}`. To inspect just one pack's tools, pass `{"pack_ids":["pack-id"]}`. Query `tools/list` using the issued lease token to get the callable schemas.
- `handover_slot_lease`: Atomically transfers the slot to `next_holder` (invalidating the previous token and incrementing `generation`), or reclaims control back to the master agent when `next_holder` is omitted.
- `revoke_slot_lease` / `list_slot_leases`: Immediately revoke or audit active slot leases.

### Capability Packs & Per-Platform Tool Policies

Managed in **Settings → Capability Packs** (`src/packs/`):

- **Built-in Core Pack**: Multi-slot isolation, semantic page state, gated interactions, screenshots/recordings, redacted network inspection (`read_request` / `read_response`), and slot lease handover.
- **Installable Site Packs (`.nagi-pack`)**: Import/export portable archives with strict `manifest.json` schema validation, per-file SHA-256 verification, multi-version storage, and automatic rollback to the previous working version on load failure.
- **Tool Policy Engine**: Configure any tool as `allow`, `disable_all`, or `disable_on_platforms` (for example, `read_request` is disabled by default on `wos` slots to preserve managed audit boundaries).

### Page State Indexing, On-Demand Actions & Screenshots

Nagi maintains an in-memory, isolated-world index per same-origin document (never written to disk; password inputs and editor buffers are excluded and redacted):

| MCP Tool | Typical Usage & Behavior |
| --- | --- |
| `query_page_state` | Query by region, record, role, or field — e.g. `{"region":"Inventory","record":"Record 02","role":"button","name":"Edit"}`. Supports `include_value: true` and `after` version diffing. |
| `act_on_page_state` | Dispatch an action by short-lived `ref` and verify multiple expected `outcomes` in a single round-trip. |
| `observe_page_action` | Resume observing a timed-out `action_id` without ever triggering a duplicate click. |
| `run_page_flow` | Execute a deterministic sequence of `target + outcomes` steps, halting immediately on mismatch. |
| `observe_pages` | Concurrently read DOM summaries and matching network requests (`text` or allowlisted `fields`) across multiple slots. |
| `screenshot` | Capture full-page PNGs, or pass `region_ref` for a cropped region PNG with viewport geometry and a short-lived `screenshot_id`. |
| `hit_test_page` | Map `(screenshot_id, x, y)` back to live same-origin DOM context (frame, role, class, label). |
| `page_state_metrics` | Inspect initial indexing latency, incremental update cost, and region counts. |

Example multi-outcome verification payload:

```json
{
  "ref": "<active-action-ref>",
  "outcomes": [
    {
      "id": "validation",
      "result": "business_rejected",
      "all": [{"query": {"region": "Edit inventory record", "role": "alert"}, "equals": "Qty must be positive"}]
    },
    {
      "id": "saved",
      "result": "success",
      "all": [
        {"query": {"record": "Record 02", "role": "button", "name": "Edit"}},
        {"query": {"record": "Record 02", "field": "Qty"}, "equals": "73"}
      ]
    }
  ]
}
```

### Table Row & Fence-Scoped Targeting

When every row in an admin table renders an identical button (e.g., "Edit"), scope `click_and_observe` with `within`:

```json
{
  "target": {
    "role": "button",
    "text": "Edit",
    "within": {
      "row_selector": "tr",
      "cell_selector": "td.model-name",
      "cell_text": "Test Model 01"
    }
  }
}
```

- Matches exact normalized cell text within the same frame, requiring both a unique row and a unique target button (returning `target_not_interactable` if scrolling invalidates the target).
- Disambiguate repeated buttons across cards using a fence anchor: `within: {"fence_selector":"#system-cards","anchor":{"selector":".system-title","text":"Configuration"}}`.
- Guard clicks with an input precondition via `require_input: { "selector": "#name", "value": "INagiEditorProbe" }` (fails safely with `input_precondition_failed` without echoing input values).

### Hot-Reloadable Workflow Plugins

Nagi's desktop process owns browser sessions, CDP, and write gates, while the Codex plugin bridge dynamically loads domain workflow modules from `workflow-plugins/` without restarting Nagi (in-flight calls finish on their starting version):

- Call `list_nagi_workflow_plugins` to refresh and inspect loaded modules; the bridge emits MCP `tools/list_changed` notifications automatically.
- Modules export `workflowApiVersion = 1`, `workflowName`, `workflowNumber` (e.g., `NAGI-002`), `workflowVersion`, `operationTools`, and `operationHandler(directory, forward)` with `nagi_workflow_<module>_` tool prefixes.
- `run_nagi_operation` and `get_nagi_operation` persist step journals under `operations/`, enabling deterministic resume across Codex sessions using the same client-generated UUID.
- End-to-end verification: `node tests/e2e/workflow-plugin.mjs`.

---

## Enterprise Managed Site Case Study: WOS 4.5

Nagi is battle-tested in production-like **WOS 4.5 (WellinOS / WellinFusion)** industrial engineering workflows, demonstrating end-to-end managed automation under strict lease, identity, and audit constraints:

- **Dedicated Editor Workflow Plugins**:
  | Module | Codex Entrypoint | Documentation |
  | --- | --- | --- |
  | `NAGI-003` Frontend Configuration | `nagi_workflow_wos_frontend_editor_run` | [Frontend Editor Contract](.ai/docs/wos-frontend-editor.md) |
  | `NAGI-004` Backend Code Editor | `nagi_workflow_wos_backend_editor_inspect`, `nagi_workflow_wos_backend_editor_run` | [Backend Editor Contract](.ai/docs/wos-backend-editor.md) |
  Update individually via `npm run build:codex-plugin -- --workflows-only --module=wos_frontend_editor` (or `wos_backend_editor`).
- **Managed Authentication & Seat Binding (`wos_login`, `wos_observe_login`, `wos_verify_identity`)**: Loads `0600`-protected local config, validates `wos4 browser check-nagi-lease` inside the slot WriteGate, disables "Remember Password", pauses public diagnostics during credential submission, detects password-expired/locked/invalid states early, and cold-verifies account identity after human takeover hand-back.
- **Background Login Diagnostic**:
  ```sh
  npm run --silent diagnose:wos-login -- "$HOME/.config/nagi/wos-login.json"
  npm run --silent diagnose:wos-login -- "$HOME/.config/nagi/wos-login.json" --keep-slot
  ```
- **Native Editor Discovery, Undo & Persistence**: Supports Ace (frontend) and Monaco (backend `/worker-space/index.html`) discovery, SHA-256 baseline verification, non-destructive Undo probes (`wos_inspect_editor` / `wos_probe_editor_undo`), single-use ticketed saves with close-and-reopen cold reads (`wos_worker_save`, `wos_calculation_property_roundtrip`), responsive layout adjustments (`wos_layout`), page creation (`wos_page_create`), and full page assembly (`wos_page_assemble`).

---

## Benchmarks & Verification

### Standard Checks

```sh
npm run typecheck
npm run test:unit
npm run build
```

### Page State 4-Path Benchmark

Tested on a packaged Nagi build across **jsGrid** and **Tabulator** (initial load, sorted, and page 2) with 4 equivalent strategies interleaved 18 times each (**72 runs total**), verifying edited values, cancel read-backs, and trusted event targets:

| Strategy | Pass Rate | MCP Calls | Median Payload Tokens (`o200k_base`) | Client Latency Median / P95 |
| --- | ---: | ---: | ---: | ---: |
| Full-table step-by-step | 18/18 | 7 | 2,593 | 30.15 / 133.55 ms |
| Target-scoped step-by-step | 18/18 | 7 | 1,808 | 27.59 / 120.81 ms |
| Target-scoped merged verification | 18/18 | 3 | 1,219 | 19.38 / 130.49 ms |
| **Deterministic Flow (`run_page_flow`)** | **18/18** | **1** | **816** | **15.02 / 116.81 ms** |

- **0 wrong-target hits** and **0 visual fallbacks** across all 72 runs.
- Median in-browser action latency: **5.61–6.60 ms**; initial index build: **~1.30 ms**; incremental updates: **0.33–0.43 ms**.
- Run the packaged benchmark suite:
  ```sh
  NAGI_TEST_EXECUTABLE="$PWD/dist/page-state-release/mac-arm64/Nagi.app/Contents/MacOS/Nagi" \
  NAGI_TEST_EVIDENCE=test-results/page-state-release/state npm run test:app -- --page-state
  ```

### Live & Release Acceptance Highlights

- **Multi-Slot Concurrent WOS Verification**: Dual-slot concurrent Ace Undo & Monaco backend save/close/reopen cold-read runs (overlapping 8,788 ms) verified byte-exact SHA-256 persistence while keeping the macOS foreground app completely untouched.
- **Same-Origin iframe Re-attachment**: Re-indexed 3 regions inside live modeling iframes with `unchanged` version diffing on repeat reads.
- **Packaged macOS Acceptance**: Passed `codesign --verify --deep --strict`, same-page takeover continuity checks, offline app regressions, single-instance checks (`tests/e2e/official-single-instance.mjs`), and real Codex app-server MCP integration tests.

For ongoing work and architectural decisions, see [AI_BOARD.md](AI_BOARD.md) and [MEMORY.md](MEMORY.md).
