const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const dotenv = require("dotenv");
const express = require("express");
const cors = require("cors");
const net = require("node:net");
const { Server } = require("socket.io");

dotenv.config({ path: path.resolve(__dirname, "..", ".env") });

const PORT = process.env.PORT || 3000;
const COOKIE_SAMESITE = (process.env.COOKIE_SAMESITE || "lax").toLowerCase();
const PUBLIC_BACKEND_URL = (process.env.PUBLIC_BACKEND_URL || "").trim();
const HOST_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: COOKIE_SAMESITE,
  path: "/"
};
if (!["lax", "strict", "none"].includes(COOKIE_SAMESITE)) {
  throw new Error("COOKIE_SAMESITE must be lax, strict, or none.");
}
if (COOKIE_SAMESITE === "none" && !HOST_COOKIE_OPTIONS.secure) {
  throw new Error("COOKIE_SAMESITE=none requires NODE_ENV=production and HTTPS.");
}
const FRONTEND_ORIGINS = new Set(
  `${process.env.FRONTEND_ORIGINS || ""},${process.env.PUBLIC_FRONTEND_URL || ""}`
    .split(",")
    .map(origin => origin.trim())
    .filter(Boolean)
    .map(origin => new URL(origin).origin)
);
const SOCKET_CORS_ORIGINS = new Set(FRONTEND_ORIGINS);
if (PUBLIC_BACKEND_URL) {
  SOCKET_CORS_ORIGINS.add(new URL(PUBLIC_BACKEND_URL).origin);
}
if (process.env.NODE_ENV !== "production") {
  SOCKET_CORS_ORIGINS.add(`http://localhost:${PORT}`);
  SOCKET_CORS_ORIGINS.add(`http://127.0.0.1:${PORT}`);
}
function safeOriginForLog(origin) {
  if (typeof origin !== "string") {
    return "none";
  }
  if (origin === "null" || origin === "file://") {
    return origin;
  }
  try {
    return new URL(origin).origin;
  } catch {
    return "invalid";
  }
}
const isAllowedOrigin = (origin, request) => {
  if (!origin || FRONTEND_ORIGINS.has(origin)) {
    return true;
  }
  if (process.env.NODE_ENV !== "production") {
    return origin === `http://localhost:${PORT}` ||
      origin === `http://127.0.0.1:${PORT}`;
  }
  if (request && request.headers.host) {
    const forwardedProtocol = String(request.headers["x-forwarded-proto"] || "")
      .split(",")[0].trim();
    const protocol = forwardedProtocol || (request.socket.encrypted ? "https" : "http");
    return origin === `${protocol}://${request.headers.host}`;
  }
  return false;
};
function safeRequestPath(request) {
  try {
    return new URL(request.originalUrl || request.url, "http://localhost")
      .pathname.replace(/\/api\/sessions\/[^/]+/g, "/api/sessions/:code");
  } catch {
    return "/";
  }
}
const app = express();
app.set("trust proxy", 1);
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: (origin, callback) => {
      const allowed = !origin || SOCKET_CORS_ORIGINS.has(origin);
      if (!allowed) {
        console.warn("[socket] rejected request", {
          reason: "origin_rejected",
          source: "cors",
          origin: safeOriginForLog(origin)
        });
      }
      callback(null, allowed);
    },
    credentials: true
  },
  allowRequest: (request, callback) => {
    const origin = request.headers.origin;
    const allowed = isAllowedOrigin(origin, request);
    let transport = "unknown";
    try {
      transport = new URL(request.url, "http://localhost")
        .searchParams.get("transport") || transport;
    } catch {
      transport = "unknown";
    }
    console.info("[socket] connection attempt", {
      origin: safeOriginForLog(origin),
      transport
    });
    if (!allowed) {
      console.warn("[socket] rejected connection", {
        reason: "origin_rejected",
        origin: safeOriginForLog(origin)
      });
    }
    callback(null, allowed);
  }
});
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || process.env.APIKEY || "";
const GEMINI_MODEL = "gemini-3.5-flash-lite";
const HOST_AGENT_MINIMUM_VERSION = "1.2.5";
function compareHostAgentVersions(version, minimum) {
  const parse = value => {
    if (typeof value !== "string" || !/^\d+\.\d+\.\d+$/.test(value)) {
      return null;
    }
    return value.split(".").map(Number);
  };
  const versionParts = parse(version);
  const minimumParts = parse(minimum);
  if (!versionParts || !minimumParts) {
    return null;
  }
  for (let index = 0; index < versionParts.length; index += 1) {
    if (versionParts[index] !== minimumParts[index]) {
      return versionParts[index] > minimumParts[index] ? 1 : -1;
    }
  }
  return 0;
}
function getHostAgentVersion() {
  try {
    return require("../host-agent/package.json").version;
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") {
      throw error;
    }
    return HOST_AGENT_MINIMUM_VERSION;
  }
}
const HOST_AGENT_DOWNLOAD_URL = (process.env.HOST_AGENT_DOWNLOAD_URL || "").trim();
const HOST_AGENT_INSTALLER_PATH = path.resolve(
  __dirname,
  "..",
  "host-agent",
  "release",
  "BridgeX-Host-Agent-Setup-x64.exe"
);
const CODE_CHARACTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SESSION_LIFETIME_MS = 5 * 60 * 1000;
const APPROVED_SESSION_LIFETIME_MS = 60 * 60 * 1000;
const SESSION_WARNING_MS = 5 * 60 * 1000;
const MAX_GUESTS_PER_SESSION = 10;
const MAX_GUEST_NAME_LENGTH = 40;
const MAX_CAPTURE_SOURCES = 32;
const MAX_GUEST_INPUTS_PER_SECOND = 240;
const MAX_SESSION_MESSAGES = 300;
const MAX_CHAT_MESSAGE_LENGTH = 1000;
const MAX_CLIPBOARD_TEXT_LENGTH = 10000;
const SESSION_SUMMARY_RETENTION_MS = 24 * 60 * 60 * 1000;
const GUEST_PERMISSIONS = new Set([
  "view-only",
  "full-control",
  "mouse-only",
  "keyboard-only",
  "annotation-only"
]);
const GUESS_WINDOW_MS = 15 * 60 * 1000;
const HOST_COOKIE_LIFETIME_SECONDS = Math.ceil(
  (SESSION_LIFETIME_MS + APPROVED_SESSION_LIFETIME_MS + SESSION_SUMMARY_RETENTION_MS) / 1000
);
const MAX_FAILED_GUESSES = 10;
const MAX_GEMINI_REQUESTS_PER_MINUTE = 20;
const GEMINI_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MAX_GEMINI_MESSAGES = 20;
const MAX_GEMINI_USER_MESSAGE_LENGTH = 500;
const MAX_GEMINI_ASSISTANT_MESSAGE_LENGTH = 2500;
const MAX_RTC_RESTARTS_PER_MINUTE = 3;
const MAX_ICE_DIAGNOSTIC_REQUESTS_PER_MINUTE = 10;
const ICE_DIAGNOSTIC_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const TURN_URLS = (process.env.TURN_URLS || "")
  .split(",")
  .map(url => url.trim())
  .filter(Boolean);
const TURN_USERNAME = process.env.TURN_USERNAME || "";
const TURN_CREDENTIAL = process.env.TURN_CREDENTIAL || "";
const forceIceRelaySetting = (process.env.BRIDGEX_FORCE_ICE_RELAY || "")
  .trim().toLowerCase();
if (!["", "0", "false", "1", "true"].includes(forceIceRelaySetting)) {
  throw new Error("BRIDGEX_FORCE_ICE_RELAY must be true or false.");
}
const FORCE_ICE_RELAY = ["1", "true"].includes(forceIceRelaySetting);
if (FORCE_ICE_RELAY && process.env.NODE_ENV === "production") {
  throw new Error("BRIDGEX_FORCE_ICE_RELAY is development-only.");
}
const sessions = new Map();
const sessionSummaries = new Map();
const expiredCodes = new Map();
const failedGuesses = new Map();
const geminiRequestsByIp = new Map();
const iceDiagnosticRequestsByIp = new Map();

if (TURN_URLS.some(url => !/^turns?:/i.test(url))) {
  throw new Error("TURN_URLS entries must use the turn: or turns: scheme.");
}
if (Boolean(TURN_USERNAME) !== Boolean(TURN_CREDENTIAL)) {
  throw new Error("TURN_USERNAME and TURN_CREDENTIAL must be configured together.");
}
if (HOST_AGENT_DOWNLOAD_URL) {
  const downloadUrl = new URL(HOST_AGENT_DOWNLOAD_URL);
  const isLoopback = ["localhost", "127.0.0.1", "::1"].includes(downloadUrl.hostname);
  if ((downloadUrl.protocol !== "https:" &&
      !(downloadUrl.protocol === "http:" && isLoopback)) ||
      downloadUrl.username || downloadUrl.password) {
    throw new Error("HOST_AGENT_DOWNLOAD_URL must be an HTTPS URL (or a loopback URL for local development).");
  }
}
if (PUBLIC_BACKEND_URL) {
  const backendUrl = new URL(PUBLIC_BACKEND_URL);
  const isLoopback = ["localhost", "127.0.0.1", "::1"].includes(backendUrl.hostname);
  if ((backendUrl.protocol !== "https:" &&
      !(backendUrl.protocol === "http:" && isLoopback)) ||
      backendUrl.username || backendUrl.password ||
      backendUrl.origin !== PUBLIC_BACKEND_URL.replace(/\/+$/, "")) {
    throw new Error("PUBLIC_BACKEND_URL must be an HTTPS origin (or a loopback URL for local development).");
  }
} else if (process.env.NODE_ENV === "production") {
  throw new Error("PUBLIC_BACKEND_URL is required in production.");
}

function getIceServers() {
  const iceServers = [{ urls: "stun:stun.l.google.com:19302" }];
  if (TURN_URLS.length > 0) {
    iceServers.push({
      urls: TURN_URLS,
      ...(TURN_USERNAME ? { username: TURN_USERNAME, credential: TURN_CREDENTIAL } : {})
    });
  }
  return iceServers;
}

function getRtcConfiguration() {
  return {
    iceServers: getIceServers(),
    iceTransportPolicy: FORCE_ICE_RELAY ? "relay" : "all"
  };
}

function safeDiagnosticIceUrl(value) {
  if (typeof value !== "string") {
    return null;
  }
  const match = value.match(/^(stuns?|turns?):(.+)$/i);
  if (!match) {
    return null;
  }
  const scheme = match[1].toLowerCase();
  const remainder = match[2];
  const suffixIndex = remainder.search(/[/?#]/);
  const authority = suffixIndex < 0 ? remainder : remainder.slice(0, suffixIndex);
  const safeAuthority = authority.split("@").pop();
  if (!safeAuthority || !/^[a-z0-9.:[\]-]+$/i.test(safeAuthority)) {
    return null;
  }
  const suffix = suffixIndex < 0 ? "" : remainder.slice(suffixIndex);
  const transport = suffix.match(/[?&]transport=(udp|tcp)(?:&|$)/i);
  return `${scheme}:${safeAuthority}${transport ? `?transport=${transport[1].toLowerCase()}` : ""}`;
}

function getDiagnosticIceConfiguration() {
  const iceServers = getIceServers().map(server => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return {
      urls: urls.map(safeDiagnosticIceUrl).filter(Boolean)
    };
  }).filter(server => server.urls.length > 0);
  return {
    iceServers,
    serverTypes: [...new Set(iceServers.flatMap(server =>
      server.urls.map(url => url.split(":")[0])
    ))],
    turnConfigured: TURN_URLS.length > 0
  };
}

app.use(cors((request, callback) => {
  const origin = request.headers.origin;
  const allowed = isAllowedOrigin(origin, request);
  request.bridgeCorsRejected = Boolean(origin && !allowed);
  callback(null, {
    origin: !origin || allowed,
    credentials: true
  });
}));
app.use((request, response, next) => {
  response.on("finish", () => {
    if (!request.bridgeCorsRejected &&
        (response.statusCode < 400 || !request.path.startsWith("/api/"))) {
      return;
    }
    console.warn("[http] rejected request", {
      reason: response.locals.rejectionReason ||
        (request.bridgeCorsRejected ? "origin_rejected" : `http_${response.statusCode}`),
      status: response.statusCode,
      method: request.method,
      path: safeRequestPath(request),
      origin: safeOriginForLog(request.headers.origin)
    });
  });
  next();
});
app.use(express.json());

app.get("/runtime-config.js", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.type("application/javascript").send(
    `window.BRIDGEX_CONFIG=${JSON.stringify({ backendUrl: PUBLIC_BACKEND_URL })};`
  );
});

app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

app.get(
  "/api/diagnostics/ice-servers",
  requireTrustedDiagnosticOrigin,
  (req, res, next) => {
    const forwardedFor = req.headers["x-forwarded-for"];
    const forwardedAddresses = typeof forwardedFor === "string"
      ? forwardedFor.split(",").map(address => address.trim()).filter(Boolean)
      : [];
    const forwardedClientIp = forwardedAddresses[forwardedAddresses.length - 1];
    const clientIp = forwardedClientIp && net.isIP(forwardedClientIp)
      ? forwardedClientIp : req.socket.remoteAddress || "unknown";
    const now = Date.now();
    if (iceDiagnosticRequestsByIp.size >= 10000) {
      for (const [ip, item] of iceDiagnosticRequestsByIp) {
        if (now - item.startedAt >= ICE_DIAGNOSTIC_RATE_LIMIT_WINDOW_MS) {
          iceDiagnosticRequestsByIp.delete(ip);
        }
      }
      if (!iceDiagnosticRequestsByIp.has(clientIp) &&
          iceDiagnosticRequestsByIp.size >= 10000) {
        res.set("Retry-After", "60");
        res.locals.rejectionReason = "rate_limited";
        return res.status(429).json({ error: "Diagnostic request limit reached." });
      }
    }
    let entry = iceDiagnosticRequestsByIp.get(clientIp);
    if (!entry || now - entry.startedAt >= ICE_DIAGNOSTIC_RATE_LIMIT_WINDOW_MS) {
      entry = { startedAt: now, requests: 0 };
      iceDiagnosticRequestsByIp.set(clientIp, entry);
    }
    if (entry.requests >= MAX_ICE_DIAGNOSTIC_REQUESTS_PER_MINUTE) {
      const retryAfter = Math.max(1, Math.ceil(
        (entry.startedAt + ICE_DIAGNOSTIC_RATE_LIMIT_WINDOW_MS - now) / 1000
      ));
      res.set("Retry-After", String(retryAfter));
      res.locals.rejectionReason = "rate_limited";
      return res.status(429).json({ error: "Diagnostic request limit reached." });
    }
    entry.requests += 1;
    return next();
  },
  (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(getDiagnosticIceConfiguration());
  }
);

app.get("/api/host-agent/release", (_req, res) => {
  const localInstallerAvailable = fs.existsSync(HOST_AGENT_INSTALLER_PATH);
  const downloadUrl = HOST_AGENT_DOWNLOAD_URL || (
    localInstallerAvailable ? "/downloads/host-agent" : null
  );
  return res.json({
    name: "BridgeX Host Agent",
    version: getHostAgentVersion(),
    minimumCompatibleVersion: HOST_AGENT_MINIMUM_VERSION,
    supportedWindows: "Windows 10 and Windows 11 (64-bit)",
    downloadAvailable: Boolean(downloadUrl),
    downloadUrl
  });
});

app.get("/downloads/host-agent", (_req, res, next) => {
  if (HOST_AGENT_DOWNLOAD_URL) {
    return res.redirect(302, HOST_AGENT_DOWNLOAD_URL);
  }
  if (!fs.existsSync(HOST_AGENT_INSTALLER_PATH)) {
    return res.status(404).json({
      error: "The Windows installer is not available."
    });
  }
  return res.download(HOST_AGENT_INSTALLER_PATH, error => {
    if (!error) {
      return;
    }
    if (error.code === "ENOENT" && !res.headersSent) {
      return res.status(404).json({
        error: "The Windows installer is not available."
      });
    }
    return next(error);
  });
});

app.post("/api/ai/chat", async (req, res) => {
  if (!GEMINI_API_KEY) {
    return res.status(503).json({
      error: "Gemini is not configured. Set APIKEY in the project .env file and restart the backend."
    });
  }

  const messages = req.body && req.body.messages;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_GEMINI_MESSAGES) {
    return res.status(400).json({ error: `Send between 1 and ${MAX_GEMINI_MESSAGES} chat messages.` });
  }

  const validMessages = messages.every(message =>
    message &&
    ["user", "assistant"].includes(message.role) &&
    typeof message.text === "string" &&
    message.text.trim().length > 0 &&
    message.text.length <= (message.role === "user"
      ? MAX_GEMINI_USER_MESSAGE_LENGTH
      : MAX_GEMINI_ASSISTANT_MESSAGE_LENGTH)
  );
  if (!validMessages || messages[messages.length - 1].role !== "user") {
    return res.status(400).json({ error: "The chat message history is invalid." });
  }

  const now = Date.now();
  const clientIp = req.ip || req.socket.remoteAddress || "unknown";
  let usage = geminiRequestsByIp.get(clientIp);
  if (!usage || now - usage.startedAt >= GEMINI_RATE_LIMIT_WINDOW_MS) {
    usage = { startedAt: now, count: 0 };
    geminiRequestsByIp.set(clientIp, usage);
  }
  if (usage.count >= MAX_GEMINI_REQUESTS_PER_MINUTE) {
    const retryAfter = Math.max(1, Math.ceil(
      (usage.startedAt + GEMINI_RATE_LIMIT_WINDOW_MS - now) / 1000
    ));
    res.set("Retry-After", String(retryAfter));
    return res.status(429).json({ error: "Too many assistant requests. Please try again in a minute." });
  }
  usage.count += 1;

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": GEMINI_API_KEY
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text: "You are the BridgeX assistant. Help users understand BridgeX setup, sessions, permissions, and security. Be accurate, concise, and clear when unsure. Never claim to perform actions in the app."
            }]
          },
          contents: messages.map(message => ({
            role: message.role === "assistant" ? "model" : "user",
            parts: [{ text: message.text.trim() }]
          })),
          generationConfig: { maxOutputTokens: 512 }
        }),
        signal: AbortSignal.timeout(30000)
      }
    );

    if (!response.ok) {
      const providerError = await response.json().catch(() => null);
      const providerMessage = typeof providerError?.error?.message === "string"
        ? providerError.error.message.replaceAll(GEMINI_API_KEY, "[redacted]").slice(0, 200)
        : "";
      console.error(
        `[Gemini] API returned HTTP ${response.status}` +
        `${providerError?.error?.status ? ` (${providerError.error.status})` : ""}.` +
        `${providerMessage ? ` ${providerMessage}` : ""}`
      );
      if (response.status === 429) {
        return res.status(429).json({
          error: "Gemini is rate limited or the API quota is exhausted. Please try again later."
        });
      }
      if (response.status === 400 || response.status === 403) {
        if (response.status === 403 && /billing|free tier/i.test(providerMessage)) {
          return res.status(502).json({
            error: "Gemini requires billing for this Google project. Enable billing in Google AI Studio, then try again."
          });
        }
        return res.status(502).json({
          error: "Gemini rejected the request. Check that the API key is valid and Gemini API access is enabled."
        });
      }
      return res.status(502).json({ error: "Gemini could not complete the request. Please try again later." });
    }

    const result = await response.json();
    const text = result.candidates?.[0]?.content?.parts
      ?.filter(part => !part.thought && typeof part.text === "string")
      .map(part => part.text)
      .join("")
      .trim();
    if (!text) {
      return res.status(502).json({
        error: "Gemini did not return a text reply. Please rephrase your question and try again."
      });
    }
    return res.json({ text });
  } catch (error) {
    console.error(`[Gemini] Request failed (${error.name || "Error"}).`);
    return res.status(502).json({
      error: "Could not reach Gemini. Check the backend connection and try again."
    });
  }
});

function createCode() {
  let code;

  do {
    code = Array.from(
      { length: 6 },
      () => CODE_CHARACTERS[crypto.randomInt(CODE_CHARACTERS.length)]
    ).join("");
  } while (sessions.has(code) || expiredCodes.has(code));

  return code;
}

function tokenCookieName(code) {
  return `session_token_${code}`;
}

function tokenHash(token) {
  return crypto.createHash("sha256").update(token).digest();
}

function readCookie(header, name) {
  const cookies = (header || "").split(";");
  const cookie = cookies.find(value => value.trim().startsWith(`${name}=`));
  return cookie ? cookie.trim().slice(name.length + 1) : "";
}

function requireTrustedBrowserOrigin(req, res, next) {
  const origin = req.headers.origin;
  if (typeof origin !== "string" || !isAllowedOrigin(origin, req)) {
    res.locals.rejectionReason = "origin_rejected";
    return res.status(403).json({ error: "Untrusted request origin." });
  }
  return next();
}

function requireTrustedDiagnosticOrigin(req, res, next) {
  const origin = req.headers.origin;
  if (typeof origin === "string") {
    if (origin === "null" || origin === "file://" || origin.includes("*") ||
        !isAllowedOrigin(origin, req)) {
      res.locals.rejectionReason = "origin_rejected";
      return res.status(403).json({ error: "Untrusted request origin." });
    }
    return next();
  }
  const referer = req.headers.referer;
  let refererOrigin = "";
  try {
    refererOrigin = new URL(referer).origin;
  } catch {
    refererOrigin = "";
  }
  if (!refererOrigin || !isAllowedOrigin(refererOrigin, req)) {
    res.locals.rejectionReason = "origin_rejected";
    return res.status(403).json({ error: "Untrusted request origin." });
  }
  return next();
}

function getSocketClientIp(socket) {
  const forwardedFor = socket.handshake.headers["x-forwarded-for"];
  const forwardedAddresses = typeof forwardedFor === "string"
    ? forwardedFor.split(",").map(address => address.trim()).filter(Boolean)
    : [];
  const forwardedClientIp = forwardedAddresses[forwardedAddresses.length - 1];
  return forwardedClientIp && net.isIP(forwardedClientIp)
    ? forwardedClientIp : socket.handshake.address || "unknown";
}

function isOwnerCredentialValid(session, token) {
  return crypto.timingSafeEqual(session.tokenHash, tokenHash(token));
}

function isParticipantTokenValid(participant, token) {
  if (!participant || !participant.tokenHash || typeof token !== "string" || !token) {
    return false;
  }
  const actual = tokenHash(token);
  if (participant.tokenHash.length !== actual.length) {
    return false;
  }
  return crypto.timingSafeEqual(participant.tokenHash, actual);
}

function isSessionHostSocket(socket, session) {
  return (socket.data.role === "host" && session.hostSocketId === socket.id) ||
    (socket.data.role === "agent" && session.agentSocketId === socket.id);
}

function sessionMediaSocketId(session) {
  const agentSocket = session.agentSocketId && io.sockets.sockets.get(session.agentSocketId);
  if (session.agentTokenHash) {
    return agentSocket ? session.agentSocketId : null;
  }
  return session.hostSocketId;
}

function getGuessLimit(key) {
  const now = Date.now();
  let entry = failedGuesses.get(key);

  if (!entry || now - entry.startedAt >= GUESS_WINDOW_MS) {
    entry = { startedAt: now, failures: 0 };
    failedGuesses.set(key, entry);
  }

  return {
    entry,
    retryAfter: Math.ceil((entry.startedAt + GUESS_WINDOW_MS - now) / 1000)
  };
}

function rejectIfRateLimited(key, acknowledge) {
  const { entry, retryAfter } = getGuessLimit(key);
  if (entry.failures < MAX_FAILED_GUESSES) {
    return false;
  }

  acknowledge({ ok: false, status: "rate_limited", retryAfter });
  return true;
}

function recordFailedGuess(key, status) {
  const { entry, retryAfter } = getGuessLimit(key);
  entry.failures += 1;
  return entry.failures >= MAX_FAILED_GUESSES
    ? { ok: false, status: "rate_limited", retryAfter }
    : { ok: false, status };
}

function emitSessionUpdate(code, session) {
  io.to(code).emit("session:update", {
    code,
    status: session.state,
    expiresAt: session.expiresAt,
    startedAt: session.approvedAt || null,
    serverNow: Date.now(),
    ...(session.endReason ? { endReason: session.endReason } : {}),
    ...(session.endedBy ? { endedBy: session.endedBy } : {})
  });
}

function recordPermissionGrant(session, participant, permission) {
  if (!Array.isArray(participant.permissionHistory)) {
    participant.permissionHistory = [];
  }
  const previous = participant.permissionHistory[participant.permissionHistory.length - 1];
  if (previous && previous.permission === permission &&
      previous.displayId === participant.assignedDisplayId) {
    return;
  }
  participant.permissionHistory.push({
    permission,
    displayId: participant.assignedDisplayId || null,
    grantedAt: Date.now()
  });
}

function createSessionSummary(code, session, status, endedBy, endedAt = Date.now()) {
  const startedAt = session.approvedAt || null;
  return {
    sessionId: code,
    host: { label: "BridgeX host" },
    status,
    endedBy: endedBy || "unknown",
    startedAt,
    endedAt,
    durationMs: startedAt ? Math.max(0, endedAt - startedAt) : 0,
    participants: [...session.participants.values()].map(participant => ({
      participantId: participant.participantId,
      name: participant.displayName || participant.label,
      status: participant.status,
      permissionsGranted: (participant.permissionHistory || []).map(grant => ({
        permission: grant.permission,
        displayId: grant.displayId,
        grantedAt: grant.grantedAt
      }))
    }))
  };
}

function saveSessionSummary(code, session, status, endedBy) {
  const summary = createSessionSummary(code, session, status, endedBy);
  sessionSummaries.set(code, {
    tokenHash: session.tokenHash,
    expiresAt: Date.now() + SESSION_SUMMARY_RETENTION_MS,
    summary
  });
  if (session.hostSocketId) {
    io.to(session.hostSocketId).emit("host:session-summary", summary);
  }
}

function getConnectedGuests(session) {
  return [...session.participants.values()].filter(participant =>
    participant.socketId && ["pending", "approved"].includes(participant.status)
  );
}

function permissionCapabilities(permission) {
  return {
    canView: true,
    canControlMouse: permission === "full-control" || permission === "mouse-only",
    canControlKeyboard: permission === "full-control" || permission === "keyboard-only",
    canAnnotate: permission === "full-control" || permission === "annotation-only"
  };
}

function getPublicParticipants(session) {
  return [...session.participants.values()].map(participant => {
    const source = participant.assignedDisplayId
      ? session.displays.get(participant.assignedDisplayId) : null;
    return ({
    participantId: participant.participantId,
    label: participant.label,
    ...(participant.displayName ? { displayName: participant.displayName } : {}),
    requiresName: participant.requiresName,
    status: participant.status,
    ...(participant.status === "approved"
      ? {
        permission: participant.permission || "view-only",
        ...permissionCapabilities(participant.permission || "view-only")
      } : {}),
    requestedPermission: participant.requestedPermission || "view-only",
    accessPaused: participant.accessPaused === true,
    viewingEnabled: participant.viewingEnabled !== false,
    controlRequest: participant.controlRequest || null,
    isController: participant.status === "approved" &&
      session.controllersByDisplay?.get(participant.assignedDisplayId) === participant.participantId,
    ...(participant.assignedDisplayId
      ? { assignedDisplayId: participant.assignedDisplayId } : {}),
    ...(source ? {
      assignedSourceName: source.name,
      assignedSourceType: source.type,
      sourceControlSupported: source.controlSupported
    } : {}),
    ...(participant.screenUnavailable ? { screenUnavailable: true } : {})
    });
  });
}

function emitParticipantList(code, session) {
  const hostSocketIds = [session.hostSocketId, session.agentSocketId].filter(Boolean);
  const payload = {
      code,
      status: session.state,
      expiresAt: session.expiresAt,
      startedAt: session.approvedAt || null,
      serverNow: Date.now(),
      clipboardEnabled: session.clipboardEnabled === true,
      annotationsEnabled: session.annotationsEnabled !== false,
      participants: getPublicParticipants(session)
  };
  for (const socketId of new Set(hostSocketIds)) {
    io.to(socketId).emit("session:participants", payload);
  }
}

function getChatHistory(session, role, participantId = null) {
  const messages = Array.isArray(session.chatMessages) ? session.chatMessages : [];
  if (role === "host") {
    return messages;
  }
  return messages.filter(message =>
    message.senderId === participantId ||
    message.recipientId === participantId ||
    message.senderRole === "host" && message.recipientId === null
  );
}

function isValidMessageText(value, maxLength) {
  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maxLength &&
    !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value);
}

function emitParticipantUpdate(code, participant, expiresAt) {
  const session = getActiveSession(code);
  const source = session && participant.assignedDisplayId
    ? session.displays.get(participant.assignedDisplayId) : null;
  io.to(participant.socketId || "").emit("participant:update", {
    code,
    participantId: participant.participantId,
    status: participant.status,
    requiresName: participant.requiresName,
    permission: participant.permission || "view-only",
    ...permissionCapabilities(participant.permission || "view-only"),
    accessPaused: participant.accessPaused === true,
    viewingEnabled: participant.viewingEnabled !== false,
    controlRequest: participant.controlRequest || null,
    isController: participant.status === "approved" && session &&
      session.controllersByDisplay?.get(participant.assignedDisplayId) === participant.participantId,
    assignedDisplayId: participant.assignedDisplayId || null,
    sourceControlSupported: source ? source.controlSupported : false,
    sessionPaused: session && session.sessionPaused === true,
    ...(source ? {
      assignedSourceName: source.name,
      assignedSourceType: source.type
    } : {}),
    screenUnavailable: participant.screenUnavailable === true,
    ...(participant.endReason ? { endReason: participant.endReason } : {}),
    ...(participant.displayName ? { displayName: participant.displayName } : {}),
    expiresAt,
    startedAt: session && session.approvedAt || null,
    serverNow: Date.now(),
    clipboardEnabled: session && session.clipboardEnabled === true,
    annotationsEnabled: session && session.annotationsEnabled !== false
  });
}

function normalizeGuestName(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function clearSessionAnnotations(code) {
  io.to(code).emit("session:annotations-clear");
}

function expireSession(code, session) {
  if (sessions.get(code) !== session) {
    return;
  }

  session.state = "expired";
  if (session.approvedAt) {
    session.endReason = "Your session time expired. Please generate a new code for sharing.";
    session.endedBy = "time limit";
  }
  clearSessionAnnotations(code);
  saveSessionSummary(code, session, "expired", session.endedBy || "time limit");
  emitSessionUpdate(code, session);
  sessions.delete(code);
  expiredCodes.set(code, Date.now() + SESSION_LIFETIME_MS);
}

function endSession(code, session, endedBy) {
  if (sessions.get(code) !== session) {
    return;
  }

  session.state = "ended";
  session.endedBy = endedBy || "unknown";
  clearSessionAnnotations(code);
  saveSessionSummary(code, session, "ended", session.endedBy);
  emitSessionUpdate(code, session);
  sessions.delete(code);
}

function getActiveSession(code) {
  const session = sessions.get(code);
  if (session && Date.now() >= session.expiresAt) {
    expireSession(code, session);
    return null;
  }
  return session;
}

function removeExpiredSessions() {
  const now = Date.now();
  for (const [code, session] of sessions) {
    if (session.state === "approved" && !session.warningSent &&
        session.expiresAt - now <= SESSION_WARNING_MS) {
      session.warningSent = true;
      io.to(code).emit("session:warning", {
        code,
        remainingMs: Math.max(0, session.expiresAt - now)
      });
    }
    if (now >= session.expiresAt) {
      expireSession(code, session);
    }
  }

  for (const [ip, entry] of failedGuesses) {
    if (now - entry.startedAt >= GUESS_WINDOW_MS) {
      failedGuesses.delete(ip);
    }
  }

  for (const [code, keepUntil] of expiredCodes) {
    if (now >= keepUntil) {
      expiredCodes.delete(code);
    }
  }
  for (const [code, record] of sessionSummaries) {
    if (now >= record.expiresAt) {
      sessionSummaries.delete(code);
    }
  }
}

function relaySignal(socket, eventName, payload, acknowledge) {
  const code = socket.data.code;
  const session = code && getActiveSession(code);
  const isHost = session && isSessionHostSocket(socket, session);
  const participantId = payload && payload.participantId;
  const participant = session && session.participants.get(participantId);
  const isRemote = session && socket.data.role === "remote" &&
    socket.data.participantId === participantId && participant &&
    participant.socketId === socket.id;

  if (!session || session.state !== "approved" || (!isHost && !isRemote) ||
      session.sessionPaused === true ||
      !participant || participant.status !== "approved" ||
      participant.viewingEnabled === false ||
      !participant.assignedDisplayId ||
      !session.displays.get(participant.assignedDisplayId)?.available ||
      !payload || payload.displayId !== participant.assignedDisplayId ||
      (eventName === "rtc:offer" && !isHost) ||
      (eventName === "rtc:answer" && !isRemote)) {
    console.warn("[webrtc] signaling rejected", {
      event: eventName,
      senderRole: socket.data.role || "unknown",
      reason: "not_authorized"
    });
    acknowledge({ ok: false, status: "not_authorized" });
    return;
  }

  const targetSocketId = isHost ? participant.socketId : sessionMediaSocketId(session);
  if (!targetSocketId || !io.sockets.adapter.rooms.get(code)?.has(targetSocketId)) {
    console.warn("[webrtc] signaling rejected", {
      event: eventName,
      senderRole: socket.data.role || "unknown",
      reason: "participant_unavailable"
    });
    acknowledge({ ok: false, status: "participant_unavailable" });
    return;
  }

  if (eventName === "rtc:offer" || eventName === "rtc:answer") {
    const expectedType = eventName === "rtc:offer" ? "offer" : "answer";
    if (!payload || payload.type !== expectedType ||
        typeof payload.sdp !== "string" || payload.sdp.length === 0 ||
        payload.sdp.length > 250000) {
      acknowledge({ ok: false, status: "invalid_signal" });
      return;
    }
  } else if (!payload || (payload.candidate !== null &&
      (typeof payload.candidate !== "string" || payload.candidate.length > 4096))) {
    acknowledge({ ok: false, status: "invalid_signal" });
    return;
  }

  io.to(targetSocketId).emit(eventName, payload);
  const candidateDetails = eventName === "rtc:ice-candidate" &&
      typeof payload.candidate === "string"
    ? {
      candidateType: payload.candidate.match(/\btyp\s+([a-z0-9]+)/i)?.[1] || "unknown",
      protocol: payload.candidate.match(/^candidate:\S+\s+\d+\s+([a-z0-9]+)/i)?.[1] || "unknown"
    } : {};
  console.info("[webrtc] signaling forwarded", {
    event: eventName,
    senderRole: socket.data.role || "unknown",
    ...candidateDetails
  });
  acknowledge({ ok: true });
}

function relayIceRestartRequest(socket, payload, acknowledge) {
  const code = socket.data.code;
  const session = code && getActiveSession(code);
  const participantId = payload && payload.participantId;
  const participant = session && session.participants.get(participantId);
  const isRemote = session && socket.data.role === "remote" &&
    socket.data.participantId === participantId && participant &&
    participant.socketId === socket.id;
  if (!session || session.state !== "approved" || !isRemote ||
      participant.status !== "approved" ||
      participant.viewingEnabled === false || session.sessionPaused === true ||
      !participant.assignedDisplayId ||
      payload.displayId !== participant.assignedDisplayId ||
      !session.displays.get(participant.assignedDisplayId)?.available) {
    console.warn("[webrtc] ICE restart rejected", {
      senderRole: socket.data.role || "unknown",
      reason: "not_authorized"
    });
    acknowledge({ ok: false, status: "not_authorized" });
    return;
  }

  const now = Date.now();
  if (!Number.isFinite(participant.rtcRestartWindowStartedAt) ||
      now - participant.rtcRestartWindowStartedAt >= 60000) {
    participant.rtcRestartWindowStartedAt = now;
    participant.rtcRestartCount = 0;
  }
  if (participant.rtcRestartCount >= MAX_RTC_RESTARTS_PER_MINUTE) {
    console.warn("[webrtc] ICE restart rejected", {
      senderRole: socket.data.role,
      reason: "rate_limited"
    });
    acknowledge({ ok: false, status: "rate_limited" });
    return;
  }

  const targetSocketId = sessionMediaSocketId(session);
  if (!targetSocketId || !io.sockets.adapter.rooms.get(code)?.has(targetSocketId)) {
    acknowledge({ ok: false, status: "participant_unavailable" });
    return;
  }
  participant.rtcRestartCount += 1;
  io.to(targetSocketId).emit("rtc:restart-request", {
    participantId,
    displayId: participant.assignedDisplayId
  });
  console.info("[webrtc] ICE restart request forwarded", {
    senderRole: socket.data.role,
    restartsInWindow: participant.rtcRestartCount
  });
  acknowledge({ ok: true });
}

function inputCategory(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return null;
  }
  if (["move", "click", "doubleClick", "scroll"].includes(input.type)) {
    return "mouse";
  }
  if (input.type === "key") {
    return "keyboard";
  }
  if (input.type === "annotation") {
    return "annotation";
  }
  return input.type === "releaseAll" ? "releaseAll" : null;
}

function permissionAllowsInput(permission, input) {
  const category = inputCategory(input);
  if (!category || !GUEST_PERMISSIONS.has(permission)) {
    return false;
  }
  if (category === "releaseAll") {
    return true;
  }
  if (permission === "full-control") {
    return true;
  }
  return (permission === "mouse-only" && category === "mouse") ||
    (permission === "keyboard-only" && category === "keyboard") ||
    (permission === "annotation-only" && category === "annotation");
}

function revokeController(session, displayId, exceptParticipantId = null) {
  if (!session.controllersByDisplay) {
    session.controllersByDisplay = new Map();
  }
  for (const participant of session.participants.values()) {
    if (participant.participantId !== exceptParticipantId &&
        participant.assignedDisplayId === displayId &&
        ["view-only", "mouse-only", "keyboard-only", "full-control", "annotation-only"]
          .includes(participant.permission)) {
      if (participant.permission !== "view-only") {
        participant.permission = "view-only";
        recordPermissionGrant(session, participant, "view-only");
      }
    }
  }
  session.controllersByDisplay.delete(displayId);
}

function transferController(code, session, target, permission = "full-control") {
  if (!target.assignedDisplayId ||
      !session.displays.get(target.assignedDisplayId)?.available ||
      target.status !== "approved" || target.accessPaused ||
      target.viewingEnabled === false) {
    return { ok: false, status: "not_authorized" };
  }
  if (!GUEST_PERMISSIONS.has(permission) || permission === "view-only") {
    return { ok: false, status: "invalid_permission" };
  }
  const displayId = target.assignedDisplayId;
  const source = session.displays.get(displayId);
  if (source && source.controlSupported === false) {
    return { ok: false, status: "source_not_controllable" };
  }
  // Controller ownership is exclusive per source; separate sources remain independent.
  revokeController(session, displayId, target.participantId);
  target.permission = permission;
  recordPermissionGrant(session, target, permission);
  target.controlRequest = null;
  session.controllersByDisplay.set(displayId, target.participantId);
  for (const participant of session.participants.values()) {
    if (participant.participantId !== target.participantId &&
        participant.assignedDisplayId === displayId &&
        participant.controlRequest) {
      participant.controlRequest = null;
      emitParticipantUpdate(code, participant, session.expiresAt);
    }
    if (participant.participantId !== target.participantId &&
        participant.assignedDisplayId === displayId) {
      emitParticipantUpdate(code, participant, session.expiresAt);
    }
  }
  emitParticipantUpdate(code, target, session.expiresAt);
  emitParticipantList(code, session);
  return { ok: true, participantId: target.participantId, permission };
}

function validGuestInput(input) {
  const category = inputCategory(input);
  if (!category) {
    return false;
  }
  if (category === "releaseAll") {
    return true;
  }
  if (input.type === "move") {
    return Number.isFinite(input.x) && input.x >= 0 && input.x <= 1 &&
      Number.isFinite(input.y) && input.y >= 0 && input.y <= 1;
  }
  if (input.type === "click" || input.type === "doubleClick") {
    return Number.isFinite(input.x) && input.x >= 0 && input.x <= 1 &&
      Number.isFinite(input.y) && input.y >= 0 && input.y <= 1 &&
      (input.type !== "click" || ["left", "right"].includes(input.button));
  }
  if (input.type === "scroll") {
    return Number.isFinite(input.delta) && Math.abs(input.delta) <= 1000 &&
      Number.isFinite(input.x) && input.x >= 0 && input.x <= 1 &&
      Number.isFinite(input.y) && input.y >= 0 && input.y <= 1;
  }
  if (input.type === "key") {
    return typeof input.code === "string" && input.code.length <= 32 &&
      ["down", "up"].includes(input.action);
  }
  if (input.type === "annotation") {
    if (input.action === "clear") {
      return true;
    }
    return ["start", "move", "end"].includes(input.action) &&
      Number.isFinite(input.x) && input.x >= 0 && input.x <= 1 &&
      Number.isFinite(input.y) && input.y >= 0 && input.y <= 1 &&
      ["#ff3b30", "#ffd60a", "#00c7be", "#0a84ff", "#30d158", "#ffffff"].includes(input.color) &&
      Number.isFinite(input.width) && input.width >= 1 && input.width <= 48 &&
      ["draw", "highlight", "pointer"].includes(input.style || "draw");
  }
  return false;
}

app.post("/api/sessions", requireTrustedBrowserOrigin, (req, res) => {
  const code = createCode();
  sessionSummaries.delete(code);
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = Date.now() + SESSION_LIFETIME_MS;

  sessions.set(code, {
    tokenHash: tokenHash(token),
    expiresAt,
    state: "waiting",
    approvedAt: null,
    hostSocketId: null,
    agentSocketId: null,
    agentTokenHash: null,
    selectedDisplayId: null,
    participants: new Map(),
    chatMessages: [],
    clipboardEnabled: false,
    annotationsEnabled: true,
    nextParticipantNumber: 1,
    displays: new Map(),
    controllersByDisplay: new Map(),
    globalViewOnly: false,
    sessionPaused: false
  });
  res.cookie(tokenCookieName(code), token, {
    ...HOST_COOKIE_OPTIONS,
    maxAge: HOST_COOKIE_LIFETIME_SECONDS * 1000
  });
  return res.status(201).json({ code, expiresAt });
});

app.post("/api/sessions/:code/agent-token", requireTrustedBrowserOrigin, (req, res) => {
  const code = req.params.code.toUpperCase();
  const session = getActiveSession(code);
  if (!session) {
    const expired = expiredCodes.has(code);
    return res.status(expired ? 410 : 404).json({
      error: expired ? "Session expired." : "Session not found."
    });
  }

  const hostToken = readCookie(req.headers.cookie, tokenCookieName(code));
  if (!isOwnerCredentialValid(session, hostToken)) {
    return res.status(401).json({ error: "Host authorization required." });
  }

  const agentToken = crypto.randomBytes(32).toString("hex");
  session.agentTokenHash = tokenHash(agentToken);
  return res.json({ token: agentToken, expiresAt: session.expiresAt });
});

app.get("/api/sessions/:code", (req, res) => {
  const key = req.ip || req.socket.remoteAddress;
  if (rejectIfRateLimited(key, result => {
    res.locals.rejectionReason = "rate_limited";
    res.set("Retry-After", String(result.retryAfter));
    res.status(429).json({ status: result.status });
  })) {
    return;
  }

  const code = req.params.code.toUpperCase();
  const session = getActiveSession(code);
  if (!session) {
    if (expiredCodes.has(code)) {
      res.locals.rejectionReason = "session_expired";
      return res.status(410).json({ status: "expired" });
    }
    const result = recordFailedGuess(key, "not_found");
    if (result.status === "rate_limited") {
      res.locals.rejectionReason = "rate_limited";
      res.set("Retry-After", String(result.retryAfter));
      return res.status(429).json({ status: result.status });
    }
    res.locals.rejectionReason = "session_not_found";
    return res.status(404).json({ status: "not_found" });
  }

  if (!["waiting", "approved"].includes(session.state)) {
    res.locals.rejectionReason = "session_state_conflict";
    return res.status(409).json({ status: session.state, expiresAt: session.expiresAt });
  }
  if (getConnectedGuests(session).length >= MAX_GUESTS_PER_SESSION) {
    res.locals.rejectionReason = "session_full";
    return res.status(409).json({ status: "session_full", expiresAt: session.expiresAt });
  }

  return res.json({ status: "valid", expiresAt: session.expiresAt });
});

app.get("/api/sessions/:code/summary", (req, res) => {
  const code = req.params.code.toUpperCase();
  const record = sessionSummaries.get(code);
  if (!record || record.expiresAt <= Date.now()) {
    sessionSummaries.delete(code);
    return res.status(404).json({ status: "summary_not_found" });
  }
  const token = readCookie(req.headers.cookie, tokenCookieName(code));
  if (!isOwnerCredentialValid(record, token)) {
    return res.status(401).json({ status: "not_authorized" });
  }
  return res.json(record.summary);
});

app.post("/api/sessions/:code/end", requireTrustedBrowserOrigin, (req, res) => {
  const key = req.ip || req.socket.remoteAddress;
  if (rejectIfRateLimited(key, result => {
    res.set("Retry-After", String(result.retryAfter));
    res.status(429).json({ status: result.status });
  })) {
    return;
  }

  const code = req.params.code.toUpperCase();
  const session = getActiveSession(code);
  if (!session) {
    if (expiredCodes.has(code)) {
      return res.status(410).json({ status: "expired" });
    }
    const result = recordFailedGuess(key, "not_found");
    if (result.status === "rate_limited") {
      res.set("Retry-After", String(result.retryAfter));
      return res.status(429).json({ status: result.status });
    }
    return res.status(404).json({ status: result.status });
  }

  const token = readCookie(req.headers.cookie, tokenCookieName(code));
  if (!isOwnerCredentialValid(session, token)) {
    const result = recordFailedGuess(key, "not_authorized");
    if (result.status === "rate_limited") {
      res.set("Retry-After", String(result.retryAfter));
      return res.status(429).json({ status: result.status });
    }
    return res.status(401).json({ status: result.status });
  }

  endSession(code, session, "host");
  res.clearCookie(tokenCookieName(code), HOST_COOKIE_OPTIONS);
  return res.json({ status: "ended" });
});

io.on("connection", socket => {
  socket.on("host:join", (payload, acknowledge = () => {}) => {
    const code = String(payload && payload.code || "").toUpperCase();
    const key = getSocketClientIp(socket);
    if (rejectIfRateLimited(key, acknowledge)) {
      return;
    }
    if (!/^[A-Z0-9]{6}$/.test(code)) {
      acknowledge(recordFailedGuess(key, "invalid_code"));
      return;
    }

    const session = getActiveSession(code);
    const token = readCookie(socket.handshake.headers.cookie, tokenCookieName(code));
    if (!session || !isOwnerCredentialValid(session, token)) {
      if (expiredCodes.has(code)) {
        acknowledge({ ok: false, status: "expired" });
        return;
      }
      acknowledge(recordFailedGuess(key, "not_authorized"));
      return;
    }
    if (session.state === "ended" || session.state === "expired") {
      acknowledge({ ok: false, status: session.state });
      return;
    }

    const previousHost = session.hostSocketId;
    session.hostSocketId = socket.id;
    socket.data.role = "host";
    socket.data.code = code;
    socket.join(code);
    if (previousHost && previousHost !== socket.id) {
      io.sockets.sockets.get(previousHost)?.disconnect(true);
    }
    acknowledge({
      ok: true,
      status: session.state,
      expiresAt: session.expiresAt,
      startedAt: session.approvedAt || null,
      serverNow: Date.now(),
      clipboardEnabled: session.clipboardEnabled === true,
      annotationsEnabled: session.annotationsEnabled !== false,
      messages: getChatHistory(session, "host"),
      screenSharing: true,
      agentConnected: Boolean(session.agentSocketId &&
        io.sockets.sockets.get(session.agentSocketId)),
      displays: [...session.displays.values()],
      selectedDisplayId: session.selectedDisplayId,
      globalViewOnly: session.globalViewOnly === true,
      sessionPaused: session.sessionPaused === true,
      ...getRtcConfiguration(),
      displays: [...session.displays.values()],
      selectedDisplayId: session.selectedDisplayId,
      participants: getPublicParticipants(session)
    });
  });

  socket.on("host:agent-join", (payload, acknowledge = () => {}) => {
    const code = String(payload && payload.code || "").toUpperCase();
    const token = payload && payload.token;
    const agentVersion = payload && payload.agentVersion;
    console.info("[socket] host-agent join attempt", {
      origin: safeOriginForLog(socket.handshake.headers.origin),
      agentVersion: typeof agentVersion === "string" &&
        /^\d+\.\d+\.\d+$/.test(agentVersion) ? agentVersion : "invalid"
    });
    const session = getActiveSession(code);
    if (!session || !session.agentTokenHash ||
        typeof token !== "string" || !/^[a-f0-9]{64}$/i.test(token) ||
        !crypto.timingSafeEqual(session.agentTokenHash, tokenHash(token))) {
      console.warn("[socket] rejected host-agent join", {
        reason: "not_authorized",
        origin: safeOriginForLog(socket.handshake.headers.origin)
      });
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    const versionComparison = compareHostAgentVersions(
      agentVersion,
      HOST_AGENT_MINIMUM_VERSION
    );
    if (versionComparison === null || versionComparison < 0) {
      console.warn("[socket] rejected host-agent join", {
        reason: "version_too_old",
        agentVersion: typeof agentVersion === "string" &&
          /^\d+\.\d+\.\d+$/.test(agentVersion) ? agentVersion : "invalid",
        minimumVersion: HOST_AGENT_MINIMUM_VERSION,
        origin: safeOriginForLog(socket.handshake.headers.origin)
      });
      acknowledge({ ok: false, status: "incompatible_agent" });
      return;
    }

    const previousAgent = session.agentSocketId;
    session.agentSocketId = socket.id;
    socket.data.role = "agent";
    socket.data.code = code;
    socket.join(code);
    if (previousAgent && previousAgent !== socket.id) {
      io.sockets.sockets.get(previousAgent)?.disconnect(true);
    }
    if (session.hostSocketId) {
      io.to(session.hostSocketId).emit("session:agent-state", { connected: true });
    }
    console.info("[socket] host-agent joined", {
      origin: safeOriginForLog(socket.handshake.headers.origin),
      agentVersion
    });
    acknowledge({
      ok: true,
      status: session.state,
      expiresAt: session.expiresAt,
      startedAt: session.approvedAt || null,
      serverNow: Date.now(),
      clipboardEnabled: session.clipboardEnabled === true,
      annotationsEnabled: session.annotationsEnabled !== false,
      screenSharing: true,
      globalViewOnly: session.globalViewOnly === true,
      sessionPaused: session.sessionPaused === true,
      ...getRtcConfiguration(),
      participants: getPublicParticipants(session)
    });
  });

  socket.on("request:access", (payload, acknowledge = () => {}) => {
    const code = String(payload && payload.code || "").toUpperCase();
    const requestedPermission = payload && payload.requestedPermission || "view-only";
    const key = getSocketClientIp(socket);
    if (rejectIfRateLimited(key, acknowledge)) {
      return;
    }
    if (!/^[A-Z0-9]{6}$/.test(code)) {
      acknowledge(recordFailedGuess(key, "not_found"));
      return;
    }

    const session = getActiveSession(code);
    if (!session) {
      if (expiredCodes.has(code)) {
        acknowledge({ ok: false, status: "expired" });
        return;
      }
      acknowledge(recordFailedGuess(key, "not_found"));
      return;
    }
    if (!["waiting", "approved"].includes(session.state)) {
      acknowledge({ ok: false, status: session.state });
      return;
    }
    if (!GUEST_PERMISSIONS.has(requestedPermission)) {
      acknowledge({ ok: false, status: "invalid_permission" });
      return;
    }
    if (socket.data.role === "remote" || [...session.participants.values()].some(participant =>
      participant.socketId === socket.id)) {
      acknowledge({ ok: false, status: "already_joined" });
      return;
    }
    if (getConnectedGuests(session).length >= MAX_GUESTS_PER_SESSION) {
      acknowledge({ ok: false, status: "session_full" });
      return;
    }

    const participantId = crypto.randomUUID();
    const participantToken = crypto.randomBytes(32).toString("hex");
    const participant = {
      participantId,
      tokenHash: tokenHash(participantToken),
      label: `Guest ${session.nextParticipantNumber++}`,
      socketId: socket.id,
      displayName: null,
      requiresName: true,
      assignedDisplayId: null,
      screenUnavailable: false,
      permission: "view-only",
      requestedPermission,
      accessPaused: false,
      viewingEnabled: true,
      controlRequest: null,
      lastInputSequence: 0,
      inputWindowStartedAt: 0,
      inputWindowCount: 0,
      permissionHistory: [],
      status: "pending"
    };
    session.participants.set(participantId, participant);
    const connectedGuests = getConnectedGuests(session);
    for (const guest of connectedGuests) {
      if (!guest.displayName) {
        guest.requiresName = true;
        io.to(guest.socketId).emit("participant:name-required", {
          code,
          participantId: guest.participantId
        });
      }
    }
    socket.data.role = "remote";
    socket.data.code = code;
    socket.data.participantId = participantId;
    socket.join(code);
    emitParticipantList(code, session);
    acknowledge({
      ok: true,
      status: participant.status,
      participantId,
      participantToken,
      requestedPermission,
      expiresAt: session.expiresAt,
      startedAt: session.approvedAt || null,
      serverNow: Date.now(),
      clipboardEnabled: session.clipboardEnabled === true,
      annotationsEnabled: session.annotationsEnabled !== false,
      requiresName: participant.requiresName,
      messages: getChatHistory(session, "remote", participantId),
      ...getRtcConfiguration()
    });
  });

  socket.on("participant:reconnect", (payload, acknowledge = () => {}) => {
    const code = String(payload && payload.code || "").toUpperCase();
    const session = code && getActiveSession(code);
    const participantId = payload && payload.participantId;
    const participant = session && session.participants.get(participantId);
    if (!session || !participant ||
        !isParticipantTokenValid(participant, payload && payload.participantToken)) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    if (participant.status === "ended" || participant.status === "denied") {
      acknowledge({ ok: false, status: participant.status });
      return;
    }
    if (participant.socketId && participant.socketId !== socket.id) {
      io.sockets.sockets.get(participant.socketId)?.disconnect(true);
    }
    participant.socketId = socket.id;
    participant.status = participant.reconnectStatus || "approved";
    participant.reconnectStatus = null;
    socket.data.role = "remote";
    socket.data.code = code;
    socket.data.participantId = participantId;
    socket.join(code);
    emitParticipantUpdate(code, participant, session.expiresAt);
    emitParticipantList(code, session);
    acknowledge({
      ok: true,
      status: participant.status,
      participantId,
      participantToken: payload.participantToken,
      expiresAt: session.expiresAt,
      startedAt: session.approvedAt || null,
      serverNow: Date.now(),
      clipboardEnabled: session.clipboardEnabled === true,
      annotationsEnabled: session.annotationsEnabled !== false,
      messages: getChatHistory(session, "remote", participantId),
      requiresName: participant.requiresName,
      globalViewOnly: session.globalViewOnly === true,
      sessionPaused: session.sessionPaused === true,
      assignedDisplayId: participant.assignedDisplayId,
      sourceControlSupported: session.displays.get(participant.assignedDisplayId)?.controlSupported === true,
      assignedSourceName: session.displays.get(participant.assignedDisplayId)?.name,
      assignedSourceType: session.displays.get(participant.assignedDisplayId)?.type,
      permission: participant.permission,
      requestedPermission: participant.requestedPermission,
      viewingEnabled: participant.viewingEnabled !== false,
      accessPaused: participant.accessPaused === true,
      isController: session.controllersByDisplay?.get(participant.assignedDisplayId) === participant.participantId,
      ...getRtcConfiguration()
    });
  });

  socket.on("participant:set-name", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const participant = session && session.participants.get(socket.data.participantId);
    if (!session || socket.data.role !== "remote" || !participant ||
        participant.socketId !== socket.id ||
        !isParticipantTokenValid(participant, payload && payload.participantToken)) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    if (!participant.requiresName) {
      acknowledge({ ok: false, status: "not_required" });
      return;
    }

    const displayName = normalizeGuestName(payload && payload.name);
    if (!displayName) {
      acknowledge({ ok: false, status: "invalid_name", reason: "empty" });
      return;
    }
    if (Array.from(displayName).length > MAX_GUEST_NAME_LENGTH) {
      acknowledge({ ok: false, status: "invalid_name", reason: "too_long" });
      return;
    }
    const normalizedName = displayName.toLowerCase();
    const duplicate = [...session.participants.values()].some(other =>
      other.participantId !== participant.participantId && other.displayName &&
      normalizeGuestName(other.displayName).toLowerCase() === normalizedName
    );
    if (duplicate) {
      acknowledge({ ok: false, status: "duplicate_name" });
      return;
    }

    participant.displayName = displayName;
    participant.requiresName = false;
    emitParticipantUpdate(code, participant, session.expiresAt);
    emitParticipantList(code, session);
    acknowledge({ ok: true, displayName });
  });

  socket.on("host:decision", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const decision = payload && payload.decision;
    const participant = session && session.participants.get(payload && payload.participantId);
    if (!session || socket.data.role !== "host" || session.hostSocketId !== socket.id) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    if (!participant || participant.status !== "pending" || !["allow", "deny"].includes(decision)) {
      acknowledge({ ok: false, status: participant ? participant.status : "not_found" });
      return;
    }
    const displayId = payload && payload.displayId;
    const permission = payload && payload.permission || "view-only";
    const assignedSource = typeof displayId === "string"
      ? session.displays.get(displayId) : null;
    if (decision === "allow" && (!assignedSource || !assignedSource.available)) {
      acknowledge({ ok: false, status: "screen_unavailable" });
      return;
    }
    if (decision === "allow" && !GUEST_PERMISSIONS.has(permission)) {
      acknowledge({ ok: false, status: "invalid_permission" });
      return;
    }
    if (decision === "allow" && participant.requiresName) {
      acknowledge({ ok: false, status: "name_required" });
      return;
    }
    if (decision === "allow" && session.sessionPaused) {
      acknowledge({ ok: false, status: "session_paused" });
      return;
    }
    if (decision === "allow" && permission !== "view-only" &&
        assignedSource.controlSupported === false) {
      acknowledge({ ok: false, status: "source_not_controllable" });
      return;
    }

    if (decision === "allow") {
      participant.status = "approved";
      if (participant.assignedDisplayId &&
          participant.assignedDisplayId !== displayId &&
          session.controllersByDisplay?.get(participant.assignedDisplayId) === participant.participantId) {
        if (session.controllersByDisplay?.get(participant.assignedDisplayId) === participant.participantId) {
          revokeController(session, participant.assignedDisplayId);
        }
      }
      participant.assignedDisplayId = displayId;
      participant.screenUnavailable = false;
      participant.permission = "view-only";
      participant.viewingEnabled = true;
      recordPermissionGrant(session, participant, "view-only");
      if (!session.approvedAt) {
        session.state = "approved";
        session.approvedAt = Date.now();
        session.expiresAt = session.approvedAt + APPROVED_SESSION_LIFETIME_MS;
        session.warningSent = false;
      }
      if (permission !== "view-only") {
        const result = transferController(code, session, participant, permission);
        if (!result.ok) {
          participant.status = "pending";
          participant.assignedDisplayId = null;
          participant.permission = "view-only";
          acknowledge(result);
          return;
        }
      }
    } else {
      participant.status = "denied";
    }
    emitParticipantUpdate(code, participant, session.expiresAt);
    emitParticipantList(code, session);
    acknowledge({
      ok: true,
      status: participant.status,
      expiresAt: session.expiresAt,
      permission: participant.permission
    });
  });

  socket.on("host:set-permission", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const participant = session && session.participants.get(payload && payload.participantId);
    const permission = payload && payload.permission;
    if (!session || socket.data.role !== "host" || session.hostSocketId !== socket.id ||
        !participant || participant.status !== "approved") {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    if (!GUEST_PERMISSIONS.has(permission)) {
      acknowledge({ ok: false, status: "invalid_permission" });
      return;
    }
    if (permission === "view-only") {
      if (session.controllersByDisplay?.get(participant.assignedDisplayId) === participant.participantId) {
        revokeController(session, participant.assignedDisplayId);
      }
      participant.permission = "view-only";
      recordPermissionGrant(session, participant, permission);
    } else {
      const transfer = transferController(code, session, participant, permission);
      if (!transfer.ok) {
        acknowledge(transfer);
        return;
      }
    }
    emitParticipantUpdate(code, participant, session.expiresAt);
    emitParticipantList(code, session);
    acknowledge({ ok: true, permission });
  });

  socket.on("session:chat-send", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const isHost = session && socket.data.role === "host" &&
      session.hostSocketId === socket.id;
    const participant = session && session.participants.get(socket.data.participantId);
    const isRemote = session && socket.data.role === "remote" && participant &&
      participant.socketId === socket.id && participant.status === "approved" &&
      isParticipantTokenValid(participant, payload && payload.participantToken);
    if (!session || session.state !== "approved" || (!isHost && !isRemote)) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    const text = payload && payload.text;
    if (!isValidMessageText(text, MAX_CHAT_MESSAGE_LENGTH)) {
      acknowledge({ ok: false, status: "invalid_message" });
      return;
    }
    const senderId = isHost ? "host" : participant.participantId;
    const now = Date.now();
    const recentMessages = session.chatMessages.filter(message =>
      message.senderId === senderId && now - message.sentAt < 10000
    );
    if (recentMessages.length >= (isHost ? 30 : 12)) {
      acknowledge({ ok: false, status: "rate_limited" });
      return;
    }
    let recipientId = isHost ? null : "host";
    if (isHost && payload && payload.recipientId != null) {
      const target = session.participants.get(payload.recipientId);
      if (!target || target.status !== "approved") {
        acknowledge({ ok: false, status: "recipient_not_found" });
        return;
      }
      recipientId = target.participantId;
    }
    const message = {
      messageId: crypto.randomUUID(),
      senderId,
      senderRole: isHost ? "host" : "guest",
      senderName: isHost ? "Host" : participant.displayName || participant.label,
      recipientId,
      text: text.trim(),
      sentAt: now
    };
    session.chatMessages.push(message);
    if (session.chatMessages.length > MAX_SESSION_MESSAGES) {
      session.chatMessages.splice(0, session.chatMessages.length - MAX_SESSION_MESSAGES);
    }
    if (session.hostSocketId) {
      io.to(session.hostSocketId).emit("session:chat-message", message);
    }
    if (isRemote) {
      io.to(socket.id).emit("session:chat-message", message);
    }
    for (const guest of session.participants.values()) {
      if (guest.status !== "approved" || !guest.socketId ||
          recipientId && recipientId !== guest.participantId ||
          !recipientId && isRemote) {
        continue;
      }
      io.to(guest.socketId).emit("session:chat-message", message);
    }
    acknowledge({ ok: true, message });
  });

  socket.on("host:clipboard-sharing", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    if (!session || socket.data.role !== "host" ||
        session.hostSocketId !== socket.id ||
        typeof (payload && payload.enabled) !== "boolean") {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    session.clipboardEnabled = payload.enabled;
    for (const participant of session.participants.values()) {
      if (participant.status === "approved" && participant.socketId) {
        io.to(participant.socketId).emit("session:clipboard-state", {
          enabled: session.clipboardEnabled
        });
      }
    }
    acknowledge({ ok: true, enabled: session.clipboardEnabled });
  });

  socket.on("host:annotations-enabled", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    if (!session || socket.data.role !== "host" ||
        session.hostSocketId !== socket.id ||
        typeof (payload && payload.enabled) !== "boolean") {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    session.annotationsEnabled = payload.enabled;
    for (const participant of session.participants.values()) {
      if (participant.status === "approved" && participant.socketId) {
        io.to(participant.socketId).emit("session:annotation-state", {
          enabled: session.annotationsEnabled
        });
      }
    }
    acknowledge({ ok: true, enabled: session.annotationsEnabled });
  });

  socket.on("session:annotation", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const isHost = session && socket.data.role === "host" &&
      session.hostSocketId === socket.id;
    const participant = session && session.participants.get(socket.data.participantId);
    const isRemote = session && socket.data.role === "remote" && participant &&
      participant.socketId === socket.id && participant.status === "approved" &&
      participant.viewingEnabled !== false && !participant.accessPaused &&
      isParticipantTokenValid(participant, payload && payload.participantToken);
    const input = payload && payload.input;
    const displayId = isHost ? payload && payload.displayId :
      participant && participant.assignedDisplayId;
    const source = displayId && session && session.displays.get(displayId);
    if (!session || session.state !== "approved" ||
        !session.annotationsEnabled && !(input && input.action === "clear") ||
        (!isHost && !isRemote) || !source || !source.available ||
        !validGuestInput(input) || input.type !== "annotation" ||
        input.displayId !== displayId ||
        !isHost && !permissionAllowsInput(participant.permission || "view-only", input)) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    const annotation = {
      participantId: isHost ? "host" : participant.participantId,
      displayId,
      input
    };
    if (isHost && input.action === "clear") {
      if (session.hostSocketId) {
        io.to(session.hostSocketId).emit("session:annotation", annotation);
        for (const guest of session.participants.values()) {
          if (guest.assignedDisplayId === displayId) {
            io.to(session.hostSocketId).emit("session:annotation", {
              participantId: guest.participantId,
              displayId,
              input
            });
          }
        }
      }
      for (const guest of session.participants.values()) {
        if (guest.status === "approved" && guest.assignedDisplayId === displayId &&
            guest.socketId) {
          io.to(guest.socketId).emit("session:annotation", annotation);
        }
      }
      acknowledge({ ok: true });
      return;
    }
    if (session.hostSocketId) {
      io.to(session.hostSocketId).emit("session:annotation", annotation);
    }
    for (const guest of session.participants.values()) {
      if (guest.status !== "approved" || guest.assignedDisplayId !== displayId ||
          !guest.socketId || guest.participantId === (isRemote ? participant.participantId : null)) {
        continue;
      }
      io.to(guest.socketId).emit("session:annotation", annotation);
    }
    acknowledge({ ok: true });
  });

  socket.on("session:clipboard-send", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const isHost = session && socket.data.role === "host" &&
      session.hostSocketId === socket.id;
    const participant = session && session.participants.get(socket.data.participantId);
    const isRemote = session && socket.data.role === "remote" && participant &&
      participant.socketId === socket.id && participant.status === "approved" &&
      isParticipantTokenValid(participant, payload && payload.participantToken);
    if (!session || !session.clipboardEnabled || (!isHost && !isRemote) ||
        !isValidMessageText(payload && payload.text, MAX_CLIPBOARD_TEXT_LENGTH)) {
      acknowledge({
        ok: false,
        status: !session || (!isHost && !isRemote) ? "not_authorized" :
          !session.clipboardEnabled ? "clipboard_disabled" : "invalid_clipboard_text"
      });
      return;
    }
    let target;
    if (isHost) {
      target = session.participants.get(payload && payload.recipientId);
      if (!target || target.status !== "approved" || !target.socketId) {
        acknowledge({ ok: false, status: "recipient_not_found" });
        return;
      }
      if (!permissionAllowsInput(target.permission || "view-only", { type: "key" })) {
        acknowledge({ ok: false, status: "clipboard_permission_required" });
        return;
      }
    } else {
      target = participant;
      if (!permissionAllowsInput(participant.permission || "view-only", { type: "key" })) {
        acknowledge({ ok: false, status: "clipboard_permission_required" });
        return;
      }
    }
    const transfer = {
      senderRole: isHost ? "host" : "guest",
      senderName: isHost ? "Host" : participant.displayName || participant.label,
      text: payload.text,
      sentAt: Date.now()
    };
    if (isHost) {
      io.to(target.socketId).emit("session:clipboard-message", transfer);
    } else if (session.hostSocketId) {
      io.to(session.hostSocketId).emit("session:clipboard-message", transfer);
    } else {
      acknowledge({ ok: false, status: "host_unavailable" });
      return;
    }
    acknowledge({ ok: true });
  });

  socket.on("guest:request-control", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const participant = session && session.participants.get(socket.data.participantId);
    if (!session || socket.data.role !== "remote" || !participant ||
        participant.socketId !== socket.id || participant.status !== "approved" ||
        participant.viewingEnabled === false ||
        !isParticipantTokenValid(participant, payload && payload.participantToken)) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    if (session.sessionPaused || participant.accessPaused || !participant.assignedDisplayId ||
        !session.displays.get(participant.assignedDisplayId)?.available) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    if (session.displays.get(participant.assignedDisplayId).controlSupported === false) {
      acknowledge({ ok: false, status: "source_not_controllable" });
      return;
    }
    if (session.controllersByDisplay?.get(participant.assignedDisplayId) === participant.participantId) {
      acknowledge({ ok: true, status: "already_controller" });
      return;
    }
    participant.controlRequest = {
      displayId: participant.assignedDisplayId,
      requestedAt: Date.now()
    };
    emitParticipantUpdate(code, participant, session.expiresAt);
    emitParticipantList(code, session);
    acknowledge({ ok: true, status: "pending" });
  });

  socket.on("host:control-request-decision", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const participant = session && session.participants.get(payload && payload.participantId);
    const decision = payload && payload.decision;
    if (!session || socket.data.role !== "host" || session.hostSocketId !== socket.id ||
        !participant || participant.status !== "approved") {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    if (!participant.controlRequest || !["approve", "reject"].includes(decision)) {
      acknowledge({ ok: false, status: "invalid_request" });
      return;
    }
    if (decision === "reject") {
      participant.controlRequest = null;
      emitParticipantUpdate(code, participant, session.expiresAt);
      emitParticipantList(code, session);
      acknowledge({ ok: true, status: "rejected" });
      return;
    }
    const permission = payload.permission && GUEST_PERMISSIONS.has(payload.permission) &&
      payload.permission !== "view-only" ? payload.permission : "full-control";
    acknowledge(transferController(code, session, participant, permission));
  });

  socket.on("host:transfer-control", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const participant = session && session.participants.get(payload && payload.participantId);
    if (!session || socket.data.role !== "host" || session.hostSocketId !== socket.id ||
        !participant) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    const permission = payload.permission && GUEST_PERMISSIONS.has(payload.permission) &&
      payload.permission !== "view-only" ? payload.permission : "full-control";
    acknowledge(transferController(code, session, participant, permission));
  });

  socket.on("host:revoke-control", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const participant = session && session.participants.get(payload && payload.participantId);
    if (!session || socket.data.role !== "host" || session.hostSocketId !== socket.id ||
        !participant || !participant.assignedDisplayId) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    if (session.controllersByDisplay?.get(participant.assignedDisplayId) === participant.participantId) {
      revokeController(session, participant.assignedDisplayId);
    }
    participant.permission = "view-only";
    recordPermissionGrant(session, participant, "view-only");
    participant.controlRequest = null;
    emitParticipantUpdate(code, participant, session.expiresAt);
    emitParticipantList(code, session);
    acknowledge({ ok: true, status: "revoked" });
  });

  socket.on("host:pause-access", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const participant = session && session.participants.get(payload && payload.participantId);
    if (!session || socket.data.role !== "host" || session.hostSocketId !== socket.id ||
        !participant || participant.status !== "approved") {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    participant.accessPaused = payload.resume !== true;
    participant.controlRequest = null;
    if (participant.accessPaused) {
      if (participant.assignedDisplayId &&
          session.controllersByDisplay?.get(participant.assignedDisplayId) === participant.participantId) {
        revokeController(session, participant.assignedDisplayId);
      }
      participant.permission = "view-only";
      recordPermissionGrant(session, participant, "view-only");
    }
    emitParticipantUpdate(code, participant, session.expiresAt);
    emitParticipantList(code, session);
    acknowledge({ ok: true, accessPaused: participant.accessPaused });
  });

  socket.on("host:set-viewing", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const participant = session && session.participants.get(payload && payload.participantId);
    if (!session || socket.data.role !== "host" || session.hostSocketId !== socket.id ||
        !participant || participant.status !== "approved" ||
        typeof (payload && payload.enabled) !== "boolean") {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    participant.viewingEnabled = payload.enabled;
    if (!participant.viewingEnabled) {
      if (participant.assignedDisplayId &&
          session.controllersByDisplay?.get(participant.assignedDisplayId) === participant.participantId) {
        revokeController(session, participant.assignedDisplayId);
      }
      participant.permission = "view-only";
      recordPermissionGrant(session, participant, "view-only");
      participant.controlRequest = null;
    }
    emitParticipantUpdate(code, participant, session.expiresAt);
    emitParticipantList(code, session);
    acknowledge({ ok: true, viewingEnabled: participant.viewingEnabled });
  });

  socket.on("host:revoke-all-control", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    if (!session || socket.data.role !== "host" || session.hostSocketId !== socket.id) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    for (const [displayId] of session.controllersByDisplay || []) {
      revokeController(session, displayId);
    }
    for (const participant of session.participants.values()) {
      participant.permission = "view-only";
      recordPermissionGrant(session, participant, "view-only");
      participant.controlRequest = null;
      emitParticipantUpdate(code, participant, session.expiresAt);
    }
    emitParticipantList(code, session);
    acknowledge({ ok: true, status: "revoked" });
  });

  socket.on("guest:input", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const participantId = payload && payload.participantId;
    const participant = session && session.participants.get(participantId);
    const isParticipant = session && socket.data.role === "remote" &&
      socket.data.participantId === participantId && participant &&
      participant.socketId === socket.id && participant.status === "approved" &&
      participant.viewingEnabled !== false &&
      isParticipantTokenValid(participant, payload && payload.participantToken);
    const input = payload && payload.input;
    const sequence = payload && payload.sequence;
    if (!isParticipant || !participant.assignedDisplayId ||
        !session.displays.get(participant.assignedDisplayId)?.available ||
        participant.accessPaused || session.globalViewOnly || session.sessionPaused ||
        input && input.type === "annotation" && session.annotationsEnabled === false ||
        !validGuestInput(input) ||
        session.controllersByDisplay?.get(participant.assignedDisplayId) !== participantId ||
        !permissionAllowsInput(participant.permission || "view-only", input) ||
        input.type === "annotation" &&
          input.displayId !== participant.assignedDisplayId) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    if (!Number.isSafeInteger(sequence) || sequence < 1) {
      acknowledge({ ok: false, status: "invalid_input" });
      return;
    }
    if (sequence <= participant.lastInputSequence) {
      acknowledge({ ok: false, status: "replayed_input" });
      return;
    }
    if (JSON.stringify(input).length > 2048) {
      acknowledge({ ok: false, status: "invalid_input" });
      return;
    }
    const now = Date.now();
    if (now - participant.inputWindowStartedAt >= 1000) {
      participant.inputWindowStartedAt = now;
      participant.inputWindowCount = 0;
    }
    if (participant.inputWindowCount >= MAX_GUEST_INPUTS_PER_SECOND) {
      acknowledge({ ok: false, status: "rate_limited" });
      return;
    }
    participant.lastInputSequence = sequence;
    participant.inputWindowCount += 1;
    const hostSocketId = sessionMediaSocketId(session);
    const hostSocket = hostSocketId && io.sockets.sockets.get(hostSocketId);
    if (hostSocket) {
      hostSocket.timeout(5000).emit("guest:input", {
        participantId,
        displayId: participant.assignedDisplayId,
        sequence,
        input
      }, (error, result) => {
        if (error) {
          acknowledge({ ok: false, status: "host_input_timeout" });
        } else if (!result || !result.ok) {
          acknowledge({
            ok: false,
            status: result && result.status || "host_input_rejected"
          });
        } else {
          acknowledge({ ok: true });
        }
      });
    } else {
      acknowledge({ ok: false, status: "host_unavailable" });
    }
  });

  socket.on("host:display-inventory", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    if (!session || !isSessionHostSocket(socket, session) ||
        !payload || !Array.isArray(payload.displays) ||
        payload.displays.length > MAX_CAPTURE_SOURCES) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }

    const displays = new Map();
    for (const display of payload.displays) {
      if (!display || typeof display.displayId !== "string" ||
          !display.displayId || display.displayId.length > 120 ||
          typeof display.name !== "string" || display.name.length > 100 ||
          !["screen", "window", "browser-picker"].includes(display.type || "screen") ||
          typeof display.available !== "boolean" ||
          !Number.isInteger(display.width) || display.width < 0 || display.width > 32768 ||
          !Number.isInteger(display.height) || display.height < 0 || display.height > 32768 ||
          displays.has(display.displayId)) {
        acknowledge({ ok: false, status: "invalid_inventory" });
        return;
      }
      displays.set(display.displayId, {
        displayId: display.displayId,
        name: display.name,
        type: display.type || "screen",
        controlSupported: display.controlSupported !== false &&
          (display.type || "screen") === "screen",
        width: display.width,
        height: display.height,
        available: display.available
      });
    }

    const previousDisplays = session.displays;
    session.displays = displays;
    session.selectedDisplayId = typeof payload.selectedDisplayId === "string" &&
      displays.get(payload.selectedDisplayId)?.available
      ? payload.selectedDisplayId : null;
    if (socket.data.role === "agent" && session.hostSocketId) {
      io.to(session.hostSocketId).emit("session:display-inventory", {
        displays: [...displays.values()],
        selectedDisplayId: payload.selectedDisplayId || null
      });
    }
    for (const participant of session.participants.values()) {
      if (participant.status !== "approved" || !participant.assignedDisplayId) {
        continue;
      }
      const source = session.displays.get(participant.assignedDisplayId);
      const previousSource = previousDisplays.get(participant.assignedDisplayId);
      const sourceChanged = source && previousSource &&
        (source.type !== previousSource.type ||
          source.controlSupported !== previousSource.controlSupported);
      if (!source || !source.available ||
          source.controlSupported === false && participant.permission !== "view-only" ||
          sourceChanged) {
        if (session.controllersByDisplay?.get(participant.assignedDisplayId) === participant.participantId) {
          revokeController(session, participant.assignedDisplayId);
        }
        participant.permission = "view-only";
        recordPermissionGrant(session, participant, "view-only");
        participant.controlRequest = null;
        if (!source || !source.available) {
          participant.assignedDisplayId = null;
          participant.screenUnavailable = true;
        }
        emitParticipantUpdate(code, participant, session.expiresAt);
      }
    }
    emitParticipantList(code, session);
    acknowledge({ ok: true });
  });

  socket.on("agent:peer-state", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const participant = session && session.participants.get(payload && payload.participantId);
    const state = payload && payload.state;
    if (!session || socket.data.role !== "agent" ||
        session.agentSocketId !== socket.id || !participant ||
        participant.status !== "approved" ||
        payload.displayId !== participant.assignedDisplayId ||
        !["new", "connecting", "connected", "disconnected", "failed", "closed"]
          .includes(state)) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    if (session.hostSocketId) {
      io.to(session.hostSocketId).emit("session:agent-peer-state", {
        participantId: participant.participantId,
        displayId: participant.assignedDisplayId,
        state
      });
    }
    acknowledge({ ok: true });
  });

  socket.on("host:assign-screen", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const participant = session && session.participants.get(payload && payload.participantId);
    const displayId = payload && payload.displayId;
    if (!session || socket.data.role !== "host" || session.hostSocketId !== socket.id ||
        !participant || participant.status !== "approved") {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    if (typeof displayId !== "string" ||
        !session.displays.get(displayId)?.available) {
      acknowledge({ ok: false, status: "screen_unavailable" });
      return;
    }

    const previousDisplayId = participant.assignedDisplayId;
    if (previousDisplayId && previousDisplayId !== displayId &&
        session.controllersByDisplay?.get(previousDisplayId) === participant.participantId) {
      revokeController(session, previousDisplayId);
    }
    participant.assignedDisplayId = displayId;
    participant.screenUnavailable = false;
    if (previousDisplayId !== displayId) {
      participant.permission = "view-only";
      recordPermissionGrant(session, participant, "view-only");
      participant.controlRequest = null;
    }
    emitParticipantUpdate(code, participant, session.expiresAt);
    emitParticipantList(code, session);
    acknowledge({ ok: true, status: participant.status, displayId });
  });

  socket.on("rtc:offer", (offer, acknowledge = () => {}) => {
    relaySignal(socket, "rtc:offer", offer, acknowledge);
  });

  socket.on("rtc:answer", (answer, acknowledge = () => {}) => {
    relaySignal(socket, "rtc:answer", answer, acknowledge);
  });

  socket.on("rtc:ice-candidate", (candidate, acknowledge = () => {}) => {
    relaySignal(socket, "rtc:ice-candidate", candidate, acknowledge);
  });

  socket.on("rtc:restart-request", (payload, acknowledge = () => {}) => {
    relayIceRestartRequest(socket, payload, acknowledge);
  });

  socket.on("session:end", (payload, acknowledge) => {
    if (typeof payload === "function") {
      acknowledge = payload;
      payload = {};
    }
    if (typeof acknowledge !== "function") {
      acknowledge = () => {};
    }
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    const isHost = socket.data.role === "host" && session && session.hostSocketId === socket.id;
    const participant = session && session.participants.get(socket.data.participantId);
    const isRemote = socket.data.role === "remote" && participant &&
      participant.socketId === socket.id &&
      isParticipantTokenValid(participant, payload && payload.participantToken);
    if (!session || (!isHost && !isRemote)) {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }

    if (isHost && payload && payload.participantId) {
      const target = session.participants.get(payload.participantId);
      if (!target || !["pending", "approved"].includes(target.status)) {
        acknowledge({ ok: false, status: target ? target.status : "not_found" });
        return;
      }
      if (target.assignedDisplayId &&
          session.controllersByDisplay?.get(target.assignedDisplayId) === target.participantId) {
        revokeController(session, target.assignedDisplayId);
      }
      target.controlRequest = null;
      target.endReason = "The host ended your access. The rest of the session is still active.";
      target.status = "ended";
      const targetSocketId = target.socketId;
      emitParticipantUpdate(code, target, session.expiresAt);
      emitParticipantList(code, session);
      target.socketId = null;
      if (targetSocketId) {
        io.sockets.sockets.get(targetSocketId)?.disconnect(true);
      }
    } else if (isHost) {
      endSession(code, session, "host");
    } else {
      if (participant.assignedDisplayId &&
          session.controllersByDisplay?.get(participant.assignedDisplayId) === participant.participantId) {
        revokeController(session, participant.assignedDisplayId);
      }
      participant.permission = "view-only";
      recordPermissionGrant(session, participant, "view-only");
      participant.accessPaused = true;
      participant.controlRequest = null;
      participant.endReason = "You left the session. The host can continue with other guests.";
      participant.status = "ended";
      emitParticipantUpdate(code, participant, session.expiresAt);
      emitParticipantList(code, session);
      participant.socketId = null;
      socket.disconnect(true);
    }
    acknowledge({ ok: true, status: "ended" });
  });

  socket.on("host:cursor-mode", payload => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    if (!session || session.state !== "approved" || !isSessionHostSocket(socket, session) ||
        !payload ||
        typeof payload.cursorIncluded !== "boolean") {
      return;
    }
    socket.to(code).emit("session:cursor-mode", {
      cursorIncluded: payload.cursorIncluded
    });
  });

  socket.on("host:control-state", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    if (!session || session.state !== "approved" || socket.data.role !== "host" ||
        session.hostSocketId !== socket.id || !payload ||
        typeof payload.viewOnly !== "boolean") {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    session.globalViewOnly = payload.viewOnly;
    socket.to(code).emit("session:control-state", {
      viewOnly: payload.viewOnly
    });
    acknowledge({ ok: true, viewOnly: session.globalViewOnly });
  });

  socket.on("host:session-state", (payload, acknowledge = () => {}) => {
    const code = socket.data.code;
    const session = code && getActiveSession(code);
    if (!session || socket.data.role !== "host" || session.hostSocketId !== socket.id ||
        typeof (payload && payload.paused) !== "boolean") {
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    if (session.state !== "approved") {
      acknowledge({ ok: false, status: "session_not_active" });
      return;
    }
    session.sessionPaused = payload.paused;
    socket.to(code).emit("session:pause-state", {
      paused: session.sessionPaused
    });
    acknowledge({ ok: true, paused: session.sessionPaused });
  });

  socket.on("disconnect", () => {
    const { code, role } = socket.data;
    const session = code && sessions.get(code);
    if (!session) {
      return;
    }

    if (role === "host" && session.hostSocketId === socket.id) {
      endSession(code, session, "host disconnected");
    } else if (role === "agent" && session.agentSocketId === socket.id) {
      session.agentSocketId = null;
      if (session.hostSocketId) {
        io.to(session.hostSocketId).emit("session:agent-state", { connected: false });
      }
    } else if (role === "remote") {
      const participant = session.participants.get(socket.data.participantId);
      if (!participant || participant.socketId !== socket.id) {
        return;
      }
      participant.socketId = null;
      if (["pending", "approved"].includes(participant.status)) {
        participant.reconnectStatus = participant.status;
        participant.status = "disconnected";
        participant.controlRequest = null;
        if (participant.assignedDisplayId &&
            session.controllersByDisplay?.get(participant.assignedDisplayId) === participant.participantId) {
          revokeController(session, participant.assignedDisplayId);
          participant.permission = "view-only";
          recordPermissionGrant(session, participant, "view-only");
        }
        emitParticipantList(code, session);
      }
    }
  });
});

const cleanupTimer = setInterval(removeExpiredSessions, 1000);
cleanupTimer.unref();
const geminiRateLimitCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [ip, usage] of geminiRequestsByIp) {
    if (now - usage.startedAt >= GEMINI_RATE_LIMIT_WINDOW_MS) {
      geminiRequestsByIp.delete(ip);
    }
  }
}, GEMINI_RATE_LIMIT_WINDOW_MS);
geminiRateLimitCleanupTimer.unref();

app.use(express.static(path.resolve(__dirname, "..", "website")));

app.get('/api/health', (req, res) => res.json({ ok: true }));
server.listen(PORT, '0.0.0.0', () => {
  console.log(`BridgeX server listening on port ${PORT}`);
});