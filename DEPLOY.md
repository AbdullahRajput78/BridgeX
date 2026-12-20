# BridgeX deployment

Deploy the website and API as separate services. Replace every `REPLACE-WITH-...`
placeholder with a value from your own Netlify, Render, and DNS dashboards.

## Render backend

- Service type: **Web Service**
- Root directory: `backend`
- Build command: `npm install`
- Start command: `npm start`
- Instance: **Starter or higher** for production; avoid a sleeping/free instance for
  real-time Socket.IO sessions.
- Health check path: `/api/health`

Set these variables in the Render service's Environment settings. Do not put secret
values in source files or share them in logs.

| Name | Required in production? | Secret? | Example placeholder |
| --- | --- | --- | --- |
| `NODE_ENV` | Yes | No | `production` |
| `PORT` | No; Render assigns it | No | `RENDER-ASSIGNED` |
| `PUBLIC_BACKEND_URL` | Yes | No | `https://api.aabdullah.site` |
| `FRONTEND_ORIGINS` | Yes for the separate website | No | `https://REPLACE-WITH-YOUR-WEBSITE-DOMAIN` |
| `PUBLIC_FRONTEND_URL` | No; optional extra allowed origin | No | `https://REPLACE-WITH-AN-ADDITIONAL-FRONTEND-ORIGIN` |
| `GEMINI_API_KEY` | No; required only for Gemini chat | Yes | `REPLACE-WITH-GEMINI-API-KEY` |
| `APIKEY` | No; legacy alias for `GEMINI_API_KEY` | Yes | `REPLACE-WITH-GEMINI-API-KEY` |
| `TURN_URLS` | No; recommended if clients need a TURN relay | No | `turn:REPLACE-WITH-TURN-HOST:3478` |
| `TURN_USERNAME` | No; required with `TURN_CREDENTIAL` when using TURN auth | Yes | `REPLACE-WITH-TURN-USERNAME` |
| `TURN_CREDENTIAL` | No; required with `TURN_USERNAME` when using TURN auth | Yes | `REPLACE-WITH-TURN-CREDENTIAL` |
| `BRIDGEX_FORCE_ICE_RELAY` | Development only; defaults to `false` | No | `false` |
| `HOST_AGENT_DOWNLOAD_URL` | No; required to offer installer downloads | No | `https://REPLACE-WITH-INSTALLER-URL` |
| `COOKIE_SAMESITE` | No; defaults to `lax` | No | `lax` |

`GEMINI_API_KEY` takes precedence over the legacy `APIKEY`; configure only one.
`TURN_URLS` accepts comma-separated `turn:` or `turns:` URLs. Keep provider-issued
TURN credentials in Render's secret environment settings. The root and `api`
subdomains are same-site, so the default `lax` cookie setting is appropriate.
Set `TURN_URLS` to one or more comma-separated provider URLs, for example
`turn:turn.example.net:3478?transport=udp,turns:turn.example.net:5349?transport=tcp`.
Set `TURN_USERNAME` and `TURN_CREDENTIAL` to the matching provider credentials;
never put credentials in the TURN URL. The development-only
`BRIDGEX_FORCE_ICE_RELAY=true` setting verifies relay-only connectivity and is
rejected when `NODE_ENV=production`.
`COOKIE_SAMESITE=none` is only accepted when `NODE_ENV=production`, where cookies
are marked Secure and require HTTPS.

## Netlify website

- Publish directory: `website`
- Build command: **none**

The Netlify build must set `BRIDGEX_BACKEND_URL` to the public HTTPS Render API
origin. For this deployment, use `https://api.aabdullah.site`. Render serves its
own copy of `website/runtime-config.js` from the backend setting
`PUBLIC_BACKEND_URL`; keep that setting on the same custom API origin so the
Host Agent's API-hosted window loads Socket.IO same-origin.

The matching Render values are:

- `PUBLIC_BACKEND_URL`: the same API URL entered in `website/runtime-config.js`.
- `FRONTEND_ORIGINS`: the exact public Netlify website origin (scheme and hostname,
  no path or trailing slash). Include additional frontend origins as a comma-separated
  list if needed.
- `PUBLIC_FRONTEND_URL`: optional; if set, it is also added to the backend origin
  allowlist.

Do not use the placeholders in a public deployment. The runtime config reports a
console error while its production URL still contains `REPLACE`.

## Custom domains and DNS

Use your own domain and the exact targets displayed in the provider dashboards:

| Type | Host/name | Target |
| --- | --- | --- |
| Netlify apex record (`A`, or provider-supported `ALIAS`/`ANAME`) | `@` | The apex target/IP shown in Netlify's custom-domain DNS instructions |
| Render subdomain record (`CNAME`) | `api` | The Render custom-domain target shown for the API service |

Add the root domain to the Netlify site and `api.<your-domain>` to the Render
service before creating these records. DNS providers differ in apex-record support;
follow the target and record type shown by Netlify rather than inventing a value.
After DNS propagates, configure `PUBLIC_BACKEND_URL` as
`https://REPLACE-WITH-YOUR-API-DOMAIN` and `FRONTEND_ORIGINS` as
`https://REPLACE-WITH-YOUR-WEBSITE-DOMAIN`.

## Deployment test checklist

- [ ] Render starts with `npm install` and `npm start` and reports a healthy
  `/api/health` response of `{"status":"ok"}`.
- [ ] Render's `PUBLIC_BACKEND_URL` and `FRONTEND_ORIGINS` use the final HTTPS
  origins; configure `HOST_AGENT_DOWNLOAD_URL` if installer downloads are needed.
- [ ] Netlify publishes `website` with no build command, and
  `website/runtime-config.js` contains the final Render API URL.
- [ ] The Netlify page loads without runtime-config or browser-console errors.
- [ ] Create and join a session from separate browser contexts; verify session
  cookies, Socket.IO, and CORS work across the two origins.
- [ ] Test Host Agent release/download behavior and confirm the installer is
  available at the configured HTTPS URL.
- [ ] Test WebRTC on the intended networks; configure TURN if direct connectivity
  is insufficient.

## Host Agent diagnostics

The Host Agent introduction window has independent screen-capture, local WebRTC
loopback, and network/TURN diagnostics, plus **Open developer tools** and
**Copy diagnostics**. The network test calls
`/api/diagnostics/ice-servers`, which returns only sanitized ICE URLs and server
types. It never returns TURN usernames or credentials, rejects untrusted origins,
and is rate-limited. Because the standalone test intentionally withholds TURN
credentials, it can confirm whether TURN is configured but cannot prove an
authenticated relay works; validate relay connectivity through a host-approved
session on the target network.
