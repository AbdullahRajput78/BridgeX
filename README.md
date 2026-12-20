# BridgeX

BridgeX is a host-approved remote support prototype. A host creates a temporary access code, reviews each guest request, chooses which screen to share, and grants only the access needed. Guests view the selected screen over WebRTC; approved mouse, keyboard, and annotation input is relayed through the backend and checked again by the Windows Host Agent. Sessions, approvals, and permissions are managed on the website; the Agent provides background capture and native input with only a small informational intro window.

The website includes Agent onboarding and release download pages. The local Agent service reports status/version, display inventory, and accepts an authenticated session handoff. It does not expose remote-control commands.

> **Project status:** The current Host Agent release is 1.2.6/API v2; the backend compatibility floor remains 1.2.5. Release tags must use `host-agent-v1.2.6`, and the matching production installer must be rebuilt before distribution. Interactive installer/uninstaller validation is still required.

## Contents

- [How BridgeX works](#how-bridgex-works)
- [Technology stack](#technology-stack)
- [Architecture](#architecture)
- [Website-created background Agent sessions](#website-created-background-agent-sessions)
- [Project structure](#project-structure)
- [Feature status](#feature-status)
- [Prerequisites and local setup](#prerequisites-and-local-setup)
- [Host Agent onboarding and installation](#host-agent-onboarding-and-installation)
- [Environment variables](#environment-variables)
- [HTTP API](#http-api)
- [Socket.IO events](#socketio-events)
- [Security model and limitations](#security-model-and-limitations)
- [Deployment](#deployment)
- [Testing](#testing)
- [Troubleshooting](#troubleshooting)
- [Future work](#future-work)

## How BridgeX works

1. The host opens BridgeX and creates a six-character access code. Unused codes expire after five minutes.
2. A guest enters the code and requests access. A code is an invitation, not approval.
3. The host reviews the request, chooses an available monitor or window, selects a permission, and explicitly allows or denies the guest.
4. The host and each approved guest negotiate a separate peer connection. Socket.IO relays signaling; screen video travels over WebRTC when a direct route is available.
5. Guest input is sent through the backend. The backend checks identity, approval, active access, display assignment, controller ownership, permission, and input sequence before relaying it. The Electron Host Agent checks the participant and permission again before using `nut-js`.
6. The host can pause or revoke access, disable viewing, revoke all control, or end the session. A guest can leave without ending other guests' sessions.

All screen sharing is unfiltered, whether hosted in a browser or through the Agent. Anything visible on the chosen screen, including passwords and private content, may be seen by the guest. Native monitor selection, annotation overlays, and mouse/keyboard execution require the Windows Host Agent.

## Technology stack

| Area | Technologies actually used |
|---|---|
| Website | HTML, CSS, browser JavaScript; hash-based routes; no frontend framework or bundler |
| Backend | Node.js, CommonJS, Express 5, Socket.IO 4, `cors`, `dotenv`, Node `crypto`, `http`, `path`, and `fs` |
| Realtime and media | Socket.IO for session events/signaling/input relay; WebRTC `RTCPeerConnection`, `getDisplayMedia`, and media tracks for screen video |
| Windows Host Agent | Electron, JavaScript, Electron `desktopCapturer`/`screen`/IPC/Tray APIs, `@nut-tree-fork/nut-js` for native mouse and keyboard input |
| Installer | Electron Builder, NSIS target, Windows x64, per-user setup and uninstaller |
| Tests | Playwright Test with Chromium; fake media and a mocked `window.bridgeXHost` for browser tests |
| Persistence | In-memory backend `Map` objects; Agent history/settings in a local JSON file. There is no database or ORM. |

## Architecture

```mermaid
flowchart LR
  H[Host browser] -->|HTTP / REST and host cookie| B[Express backend]
  G[Guest browser] -->|HTTP / REST| B
  H <-->|Socket.IO: approval, status, session control| B
  G <-->|Socket.IO: request, status, signaling, input relay| B
  A[Electron Host Agent hidden renderer] <-->|Socket.IO: session-scoped Agent token| B
  A <-->|WebRTC peer connection per approved guest| G
  B -->|Serves website and runtime config| W[Express static site]
  N[Netlify website] -->|HTTPS REST, cookies, Socket.IO| B
  N -->|Loopback status, displays, attach; exact Origin allowlist| L[Agent loopback service]
  L --> A
  A -->|Context-isolated preload / IPC| E[Electron main process]
  E -->|desktopCapturer and screen inventory| C[Host displays]
  E -->|Repeated permission checks, nut-js| C
  B -.->|Gemini chat API, API key remains server-side| AI[Google Gemini]
```

### Trust boundaries

- The backend authenticates the host socket with an HttpOnly cookie and guests with random participant tokens. It stores only token hashes in active session records.
- A host's browser can use the existing view-only path. The Electron Agent exposes native features through a context-isolated preload; its main process rejects IPC messages from untrusted frames or origins.
- The Agent status service binds to `127.0.0.1:43187`, requires an allowed `Origin` and loopback `Host`, supports browser private-network preflight, and exposes identity health, status, display inventory, and a bounded session-attach handoff. It has no endpoint for input or shell commands.
- Session attachment requires a random token minted by the backend only after checking the host's HttpOnly cookie. The token is sent over the origin-restricted loopback endpoint and used by a dedicated Agent socket; it is not exposed to guests.
- `bridgex-agent://background/` requests a hidden/background launch. The Windows NSIS installer registers the per-user protocol; the app handles first-instance and second-instance launch requests. The tray can optionally enable Windows startup after explicit user consent.
- Video is peer-to-peer when possible. Socket.IO is used for signaling and permission-checked input, not as the video transport.

## Website-created background Agent sessions

1. The website checks `http://127.0.0.1:43187/health` and the backend release/health endpoints. It validates app ID/name, API version, semantic version, running status, required capabilities, and backend connectivity before website session creation is enabled. If `/health` is missing, it probes `/status` only to recognize a legacy/incomplete response as incompatible; it never accepts that fallback as verified.
2. A failed loopback request cannot establish whether the Agent is absent or installed but stopped. An HTTP response from another application is identified as a port conflict and is never accepted as BridgeX.
3. After installation, the user clicks **Start Agent in Background**. The browser may ask permission to open `bridgex-agent://background/`; the website stays open, retries health checks, and reports a launch failure unless the local Agent actually appears.
4. The website creates a normal host session and receives its HttpOnly host cookie. For the background Agent handoff, the website requests `POST /api/sessions/:code/agent-token`; the backend returns a random credential only if the cookie authorizes that session.
5. The page posts the code/credential to the exact-origin-protected loopback `/attach` endpoint. Electron loads its hidden host renderer, which joins Socket.IO using `host:agent-join`. The browser continues to show guest approval and session controls.
6. Approved guest signaling and authorized input are routed to the Agent only while its authenticated socket is attached. If an Agent-backed session loses its Agent connection, media/input do not fall back to the browser host.

The Agent's local `/health` response identifies `com.bridgex.hostagent`, reports application name, API/version, running/backend state, and supported capabilities. `/status` adds active session state for internal polling. `GET /displays` reports sanitized display inventory. `POST /attach` validates a six-character session code and 64-hex-character credential; the credential itself remains in the request body and is not included in status responses. The service is loopback-only, checks the exact configured website `Origin` and loopback `Host`, caps the attach body at 4 KiB, and does not provide generic command execution.

## Project structure

```text
.
├── backend/
│   ├── server.js                 Express REST API, session state, Socket.IO, auth and relay
│   └── package.json              Backend runtime dependencies and start script
├── website/
│   ├── index.html                SPA shell and main navigation
│   ├── app.js                    Routes, host/guest UI, WebRTC and session tools
│   ├── socket-loader.js          Loads Socket.IO client from configured backend
│   └── runtime-config.js         Generated deployment config; ignored by Git
│   └── styles.css                Website layout and responsive styles
├── host-agent/
│   ├── main.js                   Electron main process, tray, capture and native input
│   ├── preload.js                Context-isolated website-to-main IPC bridge
│   ├── agent-status-server.js    Loopback-only, origin-validated version/status endpoint
│   ├── input-permissions.js      Per-participant native-input permission predicate
│   ├── agent-intro.html           Minimal informational Agent window
│   ├── annotation-overlay.*      Per-monitor transparent annotation overlays
│   ├── assets/bridgex.ico        Windows application icon
│   └── package.json              Electron runtime and Electron Builder configuration
├── tests/
│   ├── bridgex.spec.js           Session, WebRTC, permission, onboarding and UI tests
│   ├── agent-status.spec.js      Local status-server origin/preflight tests
│   ├── input-permissions.spec.js Host Agent permission-helper tests
│   └── playwright.config.js      Chromium, fake media, and backend test server
├── docs/                         Existing UI reference and design image
├── scripts/                      Netlify/Agent deployment-config generators
├── netlify.toml                  Netlify build and publish settings
├── render.yaml                   Render backend service settings
├── .github/workflows/
│   └── host-agent-release.yml    Tagged Windows build and GitHub Release workflow
├── .env                          Local secrets/configuration; excluded by .gitignore
└── README.md
```

The backend has no database models or migrations. Session, participant, rate-limit, and session-summary data are kept in process memory and disappear when the backend restarts. The Agent stores its recent session history and sound preference under Electron's per-user data directory.

## Feature status

### Implemented in source

- Six-character invitation codes, five-minute unused-code expiry, ten connected guest limit, host approval/denial, guest reconnection, and guest naming rules.
- Per-guest monitor assignment, five permission modes, view/pause/revoke controls, exclusive controller per display, and immediate session/participant termination.
- Socket.IO session chat, screen annotations, status updates, signaling, and permission-checked input relay. The clipboard protocol remains server-side but is not exposed by the website UI.
- WebRTC peer connections and STUN/TURN configuration.
- Electron tray, monitor/window enumeration, monitor hot-plug updates, annotation overlays, stop shortcut, lock/suspend termination, local history, and second-stage native-input validation.
- Website-owned host onboarding that checks the backend and Agent inline, checks Agent version/backend reachability, retries while the user installs or launches it, and creates a session once it is ready.
- Session-scoped Agent authentication: the backend mints a random credential only after validating the browser's HttpOnly host cookie. The local Agent accepts the session handoff and joins as a distinct socket role while the browser remains the approval UI.
- Background Agent launch, tray operation, explicit opt-in Windows startup, local status and display inventory, and backend reconnection handling.
- Electron Builder/NSIS Windows x64 installer configuration, application icon, Start Menu/Desktop shortcuts, uninstall support, and a user-launched `bridgex-agent://background/` protocol.
- Local installer download endpoint and a GitHub Actions workflow for publishing tagged Agent releases.

### Partially implemented or not yet verified

- **Host Agent installation:** The installer can be built locally. The unsigned installer has not been installed and validated on a clean Windows machine. The GitHub workflow requires pushing this project to GitHub and tagging a release; no release is published from this workspace.
- **Downloads:** `/downloads/host-agent` serves the locally built installer when present, or redirects to `HOST_AGENT_DOWNLOAD_URL`. A hosted site must configure that URL to a real HTTPS release asset.
- **Production endpoint configuration:** Netlify generates website runtime configuration from `BRIDGEX_BACKEND_URL`. Agent release builds embed a public backend URL and permitted website origins using GitHub Actions repository variables; local Windows installer builds require the same variables. There is no in-app endpoint settings UI.
- **Session bridge:** The code routes WebRTC signaling and authorized input to the Agent when attached and reports Agent/peer state to the browser. Actual clean-machine session handoff, Agent restart recovery, guest media, and native input have not been verified end-to-end.
- **Native behavior:** Browser tests mock the Host Agent bridge. Real screen capture, per-monitor mapping, Windows input, signing, installer/uninstaller, and protocol registration still need manual Windows checks.
- **Networking:** STUN is configured by default. Some NAT/firewall combinations require a real TURN service. Real external network traversal has not been verified.
- **Operations:** Active sessions and rate limits are process-local. There is no database, clustering, durable session store, telemetry, or production health/metrics service.
- **Deployment:** The site can be hosted on Netlify separately from the Render backend. It requires working cross-origin cookies, exact configured origins, Socket.IO WebSocket connectivity, and browser access to the local Agent; those deployment constraints have not been tested against live Netlify/Render services.

### Planned

- Signed installers and a documented update/signing process.
- A first-run settings UI for selecting a hosted BridgeX backend and allowed website origins.
- Real Windows integration tests for native capture/input, installer/uninstaller, upgrades, and disconnected/restarted agents.
- Persistent session coordination if sessions must survive restarts or run on multiple backend instances.
- A production-ready deployment topology with explicit CORS/CSRF policy, HTTPS, TURN operations, monitoring, and rate limits.

## Prerequisites and local setup

### Prerequisites

- Windows 10/11 x64 for the Host Agent installer and native input.
- Node.js 24 and npm (Node 20+ is recommended for development).
- A Chromium browser for Playwright tests.
- Internet access for dependencies, Gemini requests, and Electron Builder's first installer build.

### Install dependencies

From the project root in PowerShell:

```powershell
npm.cmd ci
npm.cmd --prefix backend ci
npm.cmd --prefix host-agent ci
```

### Start the website and backend

```powershell
npm.cmd --prefix backend start
```

Open `http://localhost:3000`. The Express backend also serves the static website and Socket.IO client. Do not open `website/index.html` directly or use a static-only file server for a complete session.

The default backend port is `3000`; set `PORT` before startup to change it. The server does not automatically reload source changes.

### Run the Host Agent in development

In another PowerShell terminal:

```powershell
npm.cmd --prefix host-agent start
```

The development default is `http://localhost:3000`. The Agent listens on `127.0.0.1:43187` (`GET /health`, `/status`, `/displays`; `POST /attach`) and keeps its website-backed capture renderer hidden. A normal app launch shows only a small intro window; protocol and Windows-startup launches remain hidden in the tray. Create sessions, approve guests, and choose permissions on the website. The tray can open the website or intro, opt into Windows startup, and quit the Agent.

### Build the Windows installer

The development and production targets write separate deployment configurations into the packaged Agent. Neither URL is hardcoded in application source.

For local development, run the backend/website at `http://localhost:3000`, then build:

```powershell
$env:BRIDGEX_BACKEND_URL = "http://localhost:3000"
$env:BRIDGEX_WEB_ORIGINS = "http://localhost:3000"
npm.cmd --prefix host-agent run dist:win:dev
```

The development target permits HTTP only for `localhost` and `127.0.0.1`. For a production release, supply the deployed HTTPS origins and use the production-only target:

```powershell
$env:BRIDGEX_BACKEND_URL = "https://<your-backend-origin>"
$env:BRIDGEX_WEB_ORIGINS = "https://<your-website-origin>"
npm.cmd --prefix host-agent run dist:win:prod
```

The production target rejects HTTP, credentials, and URL paths. Both targets output `host-agent/release/BridgeX-Host-Agent-Setup-x64.exe`; that file embeds the configuration selected at build time.

The installer is per-user, allows changing the install directory, creates Start Menu and Desktop shortcuts, registers `bridgex-agent://`, and does not auto-launch the application at the end of setup. After setup, open **BridgeX Host Agent** once from the Windows Start menu. It starts in the background with a tray icon, and the website detects it automatically. The registered protocol remains available as a fallback to start an installed Agent; accept the browser's external-app confirmation if shown. The installer is not code-signed; Windows SmartScreen may show a warning. A build is not a substitute for testing installation and removal on a clean Windows machine.

The package version in `host-agent/package.json` controls the Agent version. Update it before creating a release tag. Installer builds require `BRIDGEX_BACKEND_URL` and `BRIDGEX_WEB_ORIGINS`; the exact configured origins are embedded in `host-agent/deployment-config.json`, which is excluded from Git. Never publish a development-configured installer as a production release.

## Host Agent onboarding and installation

The home page's **Create Session** action checks for a usable Agent in place. Before installation, the page shows the download action and guides the user through installation and a one-time Start menu launch. It keeps checking in the background; no separate retry or "already installed" action is needed. The page:

1. Requests backend health/release information and local `GET http://127.0.0.1:43187/health`, validating exact application ID/name, API version, semantic version, required capabilities, running state, and backend connectivity. A legacy `/status` fallback only improves the incompatibility diagnosis for older releases.
2. Retries while the user remains on the page. The user installs the downloaded Agent and opens it once from the Windows Start menu; it stays available in the system tray. An unrelated HTTP responder is shown as a port conflict, not a compatible Agent.
3. Shows an update-required/incompatible state for unsupported versions, API versions, or capabilities, and a backend-disconnected state for a valid Agent unable to reach the configured backend.
4. Shows only the installer before the Agent has been detected. For a previously detected/stopped Agent, the website can offer the registered `bridgex-agent://background/` launch. A timer does not report success; verification succeeds only after a compatible local health response.
5. Once the Agent is running and connected, creates the session and requests an authenticated local attach. A timeout ends the newly-created session rather than leaving an inaccessible host code behind.

The download button is enabled only when the backend reports a local installer or `HOST_AGENT_DOWNLOAD_URL`. If neither is configured, the page explains that an installer has not been built or published instead of pretending a download exists.

### Local communication contract

The Agent local service:

- Binds only to IPv4 loopback (`127.0.0.1:43187`).
- Allows only origins listed in `BRIDGEX_WEB_ORIGINS` (for development, defaults to the Agent backend origin).
- Rejects other `Origin` values and non-loopback `Host` headers.
- Handles the browser private-network preflight for `GET` and `POST`.
- Serves identity-verified `/health`, `/status`, and sanitized `/displays` responses with `Cache-Control: no-store`.
- Accepts only the bounded `/attach` session handoff. It has no remote input or shell endpoint.

## Environment variables

| Variable | Component | Purpose |
|---|---|---|
| `PORT` | Backend | HTTP/Socket.IO listen port; defaults to `3000`. |
| `NODE_ENV` | Backend | Set to `production` in deployment; requires `PUBLIC_BACKEND_URL`, restricts allowed origins, and uses `SameSite=None; Secure` host cookies. |
| `PUBLIC_BACKEND_URL` | Backend | Required in production. Public HTTPS backend origin used by `/runtime-config.js`. |
| `FRONTEND_ORIGINS` | Backend | Comma-separated exact browser origins allowed by HTTP CORS and Socket.IO (for example the Netlify site origin). |
| `PUBLIC_FRONTEND_URL` | Backend | Optional additional allowed frontend origin. |
| `BRIDGEX_BACKEND_URL` | Netlify build | Required HTTPS backend origin. Netlify's build script generates `website/runtime-config.js` from this public value. |
| `BRIDGEX_BACKEND_URL` | Host Agent build/runtime | Backend origin embedded during installer builds. Production requires HTTPS; the explicit development build allows loopback HTTP. |
| `BRIDGEX_WEB_ORIGINS` | Host Agent build/runtime | Comma-separated exact website origins allowed to call the Agent's loopback service. Production requires HTTPS; development allows loopback HTTP only. |
| `APIKEY` or `GEMINI_API_KEY` | Backend | Gemini API key. The key stays server-side. The project-root `.env` is loaded by `dotenv`. |
| `TURN_URLS` | Backend | Comma-separated `turn:`/`turns:` URLs. |
| `TURN_USERNAME`, `TURN_CREDENTIAL` | Backend | Must both be set or both empty; use short-lived TURN credentials. |
| `BRIDGEX_FORCE_ICE_RELAY` | Backend development only | Set to `true` to require TURN relay candidates during development. Production refuses this setting. |
| `HOST_AGENT_DOWNLOAD_URL` | Backend | Optional HTTPS installer URL (or loopback HTTP for local development). If unset, the backend serves the locally built installer when it exists. |

Example local development configuration:

```powershell
$env:BRIDGEX_BACKEND_URL = "http://localhost:3000"
$env:BRIDGEX_WEB_ORIGINS = "http://localhost:3000"
npm.cmd --prefix host-agent start
```

For production installer builds, set both Agent values to the deployed Render backend and Netlify website origins. Never put Gemini or other server credentials in website JavaScript.

The root `.env` is ignored by `.gitignore`. Do not commit credentials.

## HTTP API

All backend routes below are served from the same origin as the website.

| Method and path | Request | Success response | Access and errors |
|---|---|---|---|
| `POST /api/sessions` | No body | `201 { "code": "...", "expiresAt": 0 }` | Creates a session and sets an HttpOnly `session_token_<CODE>` cookie for the host. |
| `POST /api/sessions/:code/agent-token` | Code path parameter; no body | `{ "token": "<64 hex chars>", "expiresAt": 0 }` | Requires trusted browser `Origin` and the matching HttpOnly host cookie. The raw token is returned only to this authorized host request. |
| `GET /api/sessions/:code` | Six-character code path parameter | `200 { "status": "valid", "expiresAt": 0 }` | Public code check. `404` not found, `410` expired, `409` unavailable/full, `429` rate limited. |
| `GET /api/sessions/:code/summary` | Code path parameter | Session summary JSON | Requires the host's session cookie; `401` unauthorized, `404` missing/expired summary. |
| `POST /api/sessions/:code/end` | Code path parameter; no body | `{ "status": "ended" }` | Requires host cookie; `401`, `404`, `410`, or `429` on failure. |
| `GET /api/host-agent/release` | None | `{ name, version, minimumCompatibleVersion, supportedWindows, downloadAvailable, downloadUrl }` | Public release metadata; never returns an API key. |
| `GET /api/health` | None | `{ "status": "ok" }` | Backend liveness endpoint. |
| `GET /runtime-config.js` | None | JavaScript assigning `window.BRIDGEX_CONFIG.backendUrl` | Public runtime config; no-store. Requires `PUBLIC_BACKEND_URL` in production. |
| `GET /downloads/host-agent` | None | Installer file or `302` redirect | Serves the local x64 installer or redirects to configured HTTPS `HOST_AGENT_DOWNLOAD_URL`; `503` if neither is available. |
| `POST /api/ai/chat` | `{ "messages": [{ "role": "user" \| "assistant", "text": "..." }] }` | `{ "text": "..." }` | Uses server-side Gemini key; 1–20 messages, user text at most 500 chars, assistant history at most 2500 chars, 20 requests/minute/IP. Provider, quota, and configuration failures return an `error`. |

The separate local Agent endpoint is **not** a backend route:

| Method and URL | Response |
|---|---|
| `GET http://127.0.0.1:43187/health` | `{ agent: "BridgeX Host Agent", applicationId: "com.bridgex.hostagent", apiVersion: 2, version, status: "running", backendStatus, capabilities }` |
| `GET http://127.0.0.1:43187/status` | Health identity/status fields plus `{ sessionAttached, sessionCode }`. |
| `GET http://127.0.0.1:43187/displays` | Sanitized local display list and selected display ID. |
| `POST http://127.0.0.1:43187/attach` | `{ code, token }` request; returns `202 { status: "accepted" }` after queuing a valid handoff, `409 { error: "agent_session_busy" }` if another session is attached, or `503 { error: "agent_unavailable" }` if the handoff cannot be queued. |
| `OPTIONS http://127.0.0.1:43187/...` | Exact-origin CORS/private-network preflight for `GET` and `POST`. |

## Socket.IO events

Socket.IO is mounted by the backend on the same origin. Clients join a room only after an event is validated. The server uses acknowledgements for most commands; an `ok` response means the server accepted the operation, not that a remote display or physical device was independently verified.

| Client event | Purpose |
|---|---|
| `host:join` | Host joins with the code and matching HttpOnly cookie; receives session, guest, ICE, and feature state. |
| `host:agent-join` | Agent joins with the session-bound token minted for the host; receives the session state needed for capture and per-guest media. |
| `agent:peer-state` | Agent reports approved participant media connection state to the website host UI. |
| `request:access` | Guest requests access using a code and requested permission; receives participant ID and a participant token. |
| `participant:reconnect` | Reconnects a known guest using its participant ID/token. |
| `participant:set-name` | Sets a required unique guest display name. |
| `host:decision` | Host allows/denies a pending guest and, when allowing, supplies a display assignment and permission. |
| `host:set-permission`, `guest:request-control`, `host:control-request-decision`, `host:transfer-control`, `host:revoke-control`, `host:revoke-all-control` | Grant, transfer, request, and revoke controller permission. |
| `host:pause-access`, `host:set-viewing`, `host:control-state`, `host:session-state` | Pause a participant, stop/restore individual viewing, pause global input, or pause/resume the whole session. |
| `host:display-inventory`, `host:assign-screen` | Publish validated capture inventory and assign an available source to a guest. |
| `rtc:offer`, `rtc:answer`, `rtc:ice-candidate` | Relay WebRTC signaling only between the host and the matching guest. |
| `guest:input` | Relay a guest input packet to the authenticated host after server-side permission, display, sequence, and rate checks. The Agent independently validates before native execution. |
| `session:chat-send`, `session:annotation` | Session chat and assigned-display annotation. |
| `session:clipboard-send`, `host:clipboard-sharing` | Optional legacy clipboard protocol; not exposed by the current website UI. |
| `host:annotations-enabled` | Backend event for controlling whether session annotations are allowed. |
| `session:end` | Host ends the whole session or an individual guest; a guest can end only its own participation. |
| `host:cursor-mode` | Host reports cursor-capture information. |

Server-to-client notifications include `session:update`, `session:participants`, `session:agent-state`, `session:display-inventory`, `session:agent-peer-state`, `participant:update`, `participant:name-required`, `session:warning`, `session:pause-state`, `session:control-state`, `session:cursor-mode`, `session:chat-message`, `session:clipboard-state`, `session:clipboard-message`, `session:annotation-state`, `session:annotation`, `session:annotations-clear`, `host:session-summary`, and `guest:input` (host acknowledgement).

On disconnect, the host disconnect ends the active session. A guest disconnect marks only that participant disconnected and revokes their controller assignment; other guests remain connected.

## Security model and limitations

- Session codes grant a guest the ability to request access, not to join automatically. Hosts approve every participant.
- Host credentials are random and stored in an HttpOnly cookie; local development uses SameSite=Strict and production uses SameSite=None; Secure for a separately hosted Netlify site and Render API. Guest participant tokens are random, stored server-side as hashes, and validated for reconnects and guest events.
- Session permissions are checked in the backend and again by the Host Agent. Control requires an approved, connected participant assigned to an available controllable screen and current controller ownership. Input sequences must increase; guest input is capped at 240 packets/second.
- The Host Agent accepts input only from its trusted main application frame and validates the IPC sender, participant, display, sequence, permission, input type, and coordinates. It releases pressed keys on interruption.
- Window capture is view-only because reliable native window bounds are not available for mapping input. Browser tabs cannot be enumerated as an assignable source.
- The Agent service is bound to loopback and checks exact website origins and loopback Host headers. `/attach` accepts only a session credential minted after host-cookie validation; it does not accept arbitrary control instructions. The app-protocol action is fixed and only starts the Agent in background mode after a user click.
- HTTP CORS and Socket.IO origin checks use `FRONTEND_ORIGINS` / `PUBLIC_FRONTEND_URL`. The backend still allows requests without an `Origin` header for non-browser clients; sensitive host operations require an allowed browser origin and host cookie. Production deployment still needs security review, HTTPS, and operational limits.
- Windows startup is disabled by default and only enabled through an explicit tray checkbox. No Windows service is installed.
- Session records, access codes, guest tokens, and rate-limit counters are in memory. Restarting or replacing the backend process ends active sessions.
- The Gemini endpoint is IP-rate-limited but has no user authentication; protect the backend API key and configure quotas before exposing it publicly.
- An unsigned installer can trigger Windows SmartScreen. Only distribute builds from a trusted source; signing and release verification are not configured.

## Deployment

### GitHub source and Host Agent releases

The workflow `.github/workflows/host-agent-release.yml` builds the Windows x64 NSIS installer and creates a GitHub Release when a tag matching `host-agent-v*` is pushed:

```powershell
git tag host-agent-v1.2.6
git push origin host-agent-v1.2.6
```

Before tagging, configure GitHub Actions repository variables `BRIDGEX_BACKEND_URL` and `BRIDGEX_WEB_ORIGINS` with the public HTTPS Render backend and Netlify site origins. The workflow embeds these values in the installer, uses `GITHUB_TOKEN` with `contents: write`, and publishes `BridgeX-Host-Agent-Setup-x64.exe`. This workspace currently has no Git repository or configured GitHub remote, so the workflow cannot publish from here.

To serve the latest published asset from a deployed backend, set:

```text
HOST_AGENT_DOWNLOAD_URL=https://github.com/<owner>/<repo>/releases/latest/download/BridgeX-Host-Agent-Setup-x64.exe
```

### Render

The included `render.yaml` configures the Node web service with `backend/` as its root, `npm install` as its build command, and `npm start` as its launch command. Set `NODE_ENV=production`, `PUBLIC_BACKEND_URL` to the Render HTTPS origin, `FRONTEND_ORIGINS` to the exact Netlify origin, and `HOST_AGENT_DOWNLOAD_URL` to the published release asset. Configure `GEMINI_API_KEY` (or `APIKEY`) and TURN credentials if those features are used. The runtime config endpoint returns the public backend origin; it never includes secrets.

The backend's active session store is process memory. Use a single instance for current behavior; a restart or multiple unsynchronized instances will lose or split sessions. WebRTC may require an operational TURN service. A Render deployment does not by itself provide a signed Windows installer; publish the Agent through the GitHub workflow and point the download URL at that release.

### Netlify

The included `netlify.toml` publishes `website/` and runs `scripts/write-netlify-config.js`. Set the Netlify environment variable `BRIDGEX_BACKEND_URL` to the public Render backend HTTPS origin. The website uses it for REST and Socket.IO; local Agent calls still go to loopback. On the backend, set `FRONTEND_ORIGINS` to the exact deployed Netlify origin so CORS and Socket.IO accept that site.

The split Netlify/Render topology uses credentialed cross-origin cookies. Production host cookies are `SameSite=None; Secure`; browser third-party-cookie restrictions and provider proxy/WebSocket behavior can still affect operation and must be tested with actual deployed domains. No same-origin proxy is configured by this project.

### Production configuration

Use HTTPS for the public site/backend. Set Render `NODE_ENV`, `PUBLIC_BACKEND_URL`, exact `FRONTEND_ORIGINS`, Gemini/TURN secrets, and `HOST_AGENT_DOWNLOAD_URL`. Set Netlify `BRIDGEX_BACKEND_URL`. For Agent releases, set GitHub Actions variables `BRIDGEX_BACKEND_URL` and `BRIDGEX_WEB_ORIGINS`; local installer builds use the same environment variables. These are public origins, not secrets. Do not expose API credentials in Agent build variables or website JavaScript.

## Testing

Install dependencies and Playwright's Chromium once:

```powershell
npm.cmd ci
npm.cmd --prefix backend ci
npx.cmd playwright install chromium
```

Run the full browser and Agent status suite:

```powershell
npm.cmd test
```

The Playwright configuration starts/reuses the backend at `http://localhost:3000`, launches visible Chromium, and enables fake capture. `tests/bridgex.spec.js` covers session creation, approval/rejection, expiry display, guest lifecycle, monitor inventory/assignment, WebRTC video delivery and reassignment, permission-specific input relay, pause/revoke/end paths, Gemini UI/API behavior, and Host Agent onboarding states. `tests/agent-status.spec.js` checks local endpoint origin restrictions, preflight, and status/version output. `tests/input-permissions.spec.js` covers the Host Agent's pure permission predicate.

The browser suite mocks `window.bridgeXHost`; it does **not** exercise real native mouse/keyboard operations, Electron capture permission prompts, a clean-machine installer/uninstaller, signed updates, or public network traversal. Use a trusted Windows test machine and a second guest browser for those checks. Do not test remote control on a machine or session without explicit owner approval.

Build the installer separately with `dist:win:dev` for local loopback endpoints or `dist:win:prod` for HTTPS production endpoints (see the Windows installer section above). The default `dist:win` alias is production-only:

```powershell
npm.cmd --prefix host-agent run dist:win
```

## Troubleshooting

| Symptom | Checks |
|---|---|
| Host Agent not detected | Download and install it, then open **BridgeX Host Agent** once from the Windows Start menu. Keep the onboarding page open; it retries detection automatically. |
| Previously detected Agent is not running | Use **Start Agent in Background** or open BridgeX Host Agent from the Start menu. The page confirms connection only after `GET /health` verifies the app. |
| Another service is using port `43187` | Close that application and retry. The website checks the app ID and never treats an arbitrary responder as BridgeX. Keep the endpoint loopback-only; do not expose or forward it on the LAN. |
| Agent reports an old/incompatible version | Download and install the current release; the website checks app identity, API version, semantic version, and required capabilities. |
| `bridgex-agent://background/` does nothing | Confirm the per-user installer completed and registered the protocol. Accept the browser's external-app prompt. If it is not registered, reinstall the official NSIS installer or launch from the Start menu. Development builds are not automatically registered. |
| Download button is unavailable | Build `host-agent/release/BridgeX-Host-Agent-Setup-x64.exe` or set `HOST_AGENT_DOWNLOAD_URL` to a published HTTPS asset, then restart the backend. |
| Host Agent opens the wrong backend | Set `BRIDGEX_BACKEND_URL` before launching it. Set `BRIDGEX_WEB_ORIGINS` to the exact origin used by the browser. |
| Session creation says the Agent is already connected elsewhere | End the existing session in its website tab, then retry. If no session is open, restart the Host Agent to clear its in-memory attachment state. |
| Session handoff returns HTTP 403 | The website's exact origin is not in the Agent's `BRIDGEX_WEB_ORIGINS` allowlist; use the configured website origin or reinstall/build the Agent with the correct origin. |
| Invalid/expired code | Ask the host for a new code. Unused codes expire after five minutes and unknown-code attempts are rate-limited. |
| Guest connects but sees no video | Confirm the host selected an available display, allowed the guest, and accepted the browser/Electron capture prompt. A restrictive NAT/firewall may need TURN. |
| Remote input does not work | Confirm the Agent is running, the source is a controllable screen (not a window), the guest was explicitly granted a control mode, and global/individual control is not paused. The browser test mock does not verify physical Windows input. |
| Backend restart disconnects everyone | Active sessions are intentionally in memory. Create a new code after restart. |

## Future work

1. Sign the installer and document how to verify published releases.
2. Add a user-facing settings screen for backend URL and permitted website origins.
3. Verify install/upgrade/uninstall and native capture/input on clean Windows 10/11 x64 machines.
4. Publish releases from a connected GitHub repository and configure the production backend's download URL.
5. Harden CORS, CSRF, HTTPS, rate limits, logging, and backend persistence before public deployment.
6. Test TURN and WebRTC behavior across restrictive networks and supported deployment topologies.
