const path = require("node:path");
const fs = require("node:fs");
const { fileURLToPath } = require("node:url");
const {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  powerMonitor,
  screen,
  session,
  Tray
} = require("electron");
const { shell } = require("electron");
const { Button, Key, Point, keyboard, mouse } = require("@nut-tree-fork/nut-js");
const { isParticipantInputAllowed } = require("./input-permissions");
const { CredentialProtection } = require("./credential-protection");
const { createAgentStatusServer } = require("./agent-status-server");

const packagedConfigPath = path.join(__dirname, "deployment-config.json");
const packagedConfig = app.isPackaged && fs.existsSync(packagedConfigPath)
  ? JSON.parse(fs.readFileSync(packagedConfigPath, "utf8"))
  : {};
if (app.isPackaged &&
    !["development", "production"].includes(packagedConfig.environment)) {
  throw new Error("This Host Agent build is missing a valid deployment configuration.");
}
const configuredHostUrl = process.env.BRIDGEX_BACKEND_URL === undefined
  ? packagedConfig.backendUrl || (app.isPackaged ? "" : "http://localhost:3000")
  : process.env.BRIDGEX_BACKEND_URL.trim();
if (!configuredHostUrl) {
  throw new Error("This Host Agent build is missing its deployment configuration. Reinstall a configured release.");
}
const parsedHostUrl = new URL(configuredHostUrl);
const isLoopbackBackend = ["localhost", "127.0.0.1", "::1"].includes(parsedHostUrl.hostname);
const isProductionBuild = app.isPackaged && packagedConfig.environment === "production";
if ((parsedHostUrl.protocol !== "https:" &&
     !(parsedHostUrl.protocol === "http:" && isLoopbackBackend)) ||
    parsedHostUrl.username || parsedHostUrl.password ||
    isProductionBuild && isLoopbackBackend) {
  throw new Error("BRIDGEX_BACKEND_URL must be an HTTPS origin (or loopback HTTP for development).");
}
const HOST_URL = parsedHostUrl.origin;
const HOST_ORIGIN = parsedHostUrl.origin;
const HOST_AGENT_PROTOCOL = "bridgex-agent";
const HOST_AGENT_STATUS_PORT = 43187;
const HOST_AGENT_VERSION = require("./package.json").version;
const configuredWebOrigins = process.env.BRIDGEX_WEB_ORIGINS === undefined
  ? Array.isArray(packagedConfig.webOrigins) ? packagedConfig.webOrigins.join(",") : ""
  : process.env.BRIDGEX_WEB_ORIGINS.trim();
if (!configuredWebOrigins && app.isPackaged) {
  throw new Error("This Host Agent build is missing its website-origin allow-list.");
}
const HOST_AGENT_ALLOWED_ORIGINS = (configuredWebOrigins || HOST_ORIGIN)
  .split(",")
  .map(origin => {
    const parsedOrigin = new URL(origin.trim());
    const isLoopbackOrigin = ["localhost", "127.0.0.1", "::1"].includes(parsedOrigin.hostname);
    if (parsedOrigin.origin !== origin.trim() ||
        (parsedOrigin.protocol !== "https:" &&
         !(parsedOrigin.protocol === "http:" &&
           isLoopbackOrigin)) ||
        isProductionBuild && isLoopbackOrigin) {
      throw new Error("BRIDGEX_WEB_ORIGINS must contain exact HTTPS origins (or loopback HTTP for development).");
    }
    return parsedOrigin.origin;
  });
const HOST_AGENT_LOCAL_STATUS_ORIGINS = isProductionBuild
  ? ["https://aabdullah.site", "https://www.aabdullah.site"]
    .filter(origin => HOST_AGENT_ALLOWED_ORIGINS.includes(origin))
  : HOST_AGENT_ALLOWED_ORIGINS;
if (isProductionBuild && HOST_AGENT_ALLOWED_ORIGINS.length === 0) {
  throw new Error("Production Host Agent builds require at least one website origin.");
}
if (isProductionBuild && HOST_AGENT_LOCAL_STATUS_ORIGINS.length !== 2) {
  throw new Error("Production Host Agent builds require both approved BridgeX website origins.");
}
const agentStatusServer = createAgentStatusServer({
  version: HOST_AGENT_VERSION,
  allowedOrigins: HOST_AGENT_LOCAL_STATUS_ORIGINS,
  getAgentStatus: () => ({
    backendStatus: backendSocketStatus,
    backendHealthStatus: backendStatus,
    phase: agentPhase,
    lastError: agentLastError,
    sessionAttached: Boolean(agentSessionCode),
    sessionCode: agentSessionCode,
    displays: monitorInventory,
    selectedDisplayId
  }),
  attachSession: queueAgentSession,
  onAttachError: handleAgentAttachError
});
const hasSingleInstanceLock = app.requestSingleInstanceLock();
const STOP_SHORTCUT = "Control+Alt+Shift+S";
const MAX_SESSION_HISTORY = 10;
const BACKEND_HEALTH_CHECK_INTERVAL_MS = 15000;
const AGENT_SESSION_START_TIMEOUT_MS = 30000;
const BACKEND_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000, 30000];
const remoteParticipants = new Map();
const lastInputSequences = new Map();
const pressedKeysByParticipant = new Map();
const keyPressCounts = new Map();
const NAMED_KEYS = new Set([
  "Escape", "Backspace", "Tab", "Enter", "Return", "Delete", "Insert",
  "Home", "End", "PageUp", "PageDown", "Up", "Down", "Left", "Right",
  "Space", "LeftShift", "RightShift", "LeftControl", "RightControl",
  "LeftAlt", "RightAlt", "LeftWin", "RightWin", "Minus", "Equal",
  "LeftBracket", "RightBracket", "Backslash", "Semicolon", "Quote",
  "Comma", "Period", "Slash", "Grave", "CapsLock", "Print", "ScrollLock",
  "Pause", "NumLock", "NumPadEqual"
]);
let mainWindow = null;
let introWindow = null;
let tray = null;
let controlApproved = false;
let controlConnected = false;
let controlPending = false;
let viewOnly = false;
let sessionExpiresAt = null;
let sessionStartedAt = null;
let forcedEndReason = null;
let soundEnabled = false;
let sessionWarningShown = false;
let appHistory = [];
let inputQueue = Promise.resolve();
let monitorInventory = [];
let selectedDisplayId = null;
let displayRefreshTimer = null;
let monitorRefreshPromise = null;
let lastInputTimingLog = 0;
let trayIconState = "idle";
let backendStatus = "disconnected";
let backendSocketStatus = "disconnected";
let agentPhase = "idle";
let agentLastError = null;
let agentRtcStatusText = "Waiting for guest";
const recentAgentDiagnostics = [];
let agentAttachReceivedAt = null;
let agentSessionTimeoutTimer = null;
let backendCheckTimer = null;
let backendCheckInProgress = false;
let backendRetryIndex = 0;
let backendConnectionAttempt = 0;
let agentSessionCode = null;
let agentSessionConnected = false;
let pendingAgentAttach = null;
let credentialProtection = null;
const annotationWindows = new Map();

mouse.config.autoDelayMs = 0;
keyboard.config.autoDelayMs = 0;

function historyFilePath() {
  return path.join(app.getPath("userData"), "session-history.json");
}

function diagnosticsLogPath() {
  return path.join(app.getPath("userData"), "bridgex-host-agent.log");
}

function logDiagnostic(event, details = {}) {
  const entry = JSON.stringify({
    timestamp: new Date().toISOString(),
    event,
    ...details
  });
  try {
    fs.mkdirSync(path.dirname(diagnosticsLogPath()), { recursive: true });
    fs.appendFileSync(diagnosticsLogPath(), `${entry}\n`, "utf8");
  } catch (error) {
    console.error("[Host Agent diagnostics] Could not write the diagnostic log.", {
      code: error.code || error.name || "unknown"
    });
  }
}

function safeDiagnosticText(value, fallback = "Unknown error") {
  return String(value || fallback).replace(/[\r\n\t]/g, " ").replace(/\s+/g, " ").slice(0, 180);
}

function safeDiagnosticCode(value) {
  return typeof value === "string" && /^[a-z0-9_-]{1,48}$/i.test(value)
    ? value : "unknown";
}

function publishAgentDiagnostics() {
  if (!introWindow || introWindow.isDestroyed() ||
      introWindow.webContents.isDestroyed() || introWindow.webContents.isLoading()) {
    return;
  }
  introWindow.webContents.send("bridgex:agent-diagnostics", {
    backendUrl: HOST_URL,
    backendStatus: backendSocketStatus,
    backendHealthStatus: backendStatus,
    phase: agentPhase,
    lastError: agentLastError,
    rtcStatus: agentRtcStatusText,
    logPath: diagnosticsLogPath()
  });
}

function recordAgentRtcDiagnostic(report) {
  const allowedRtcEvents = new Set([
    "approve_received", "capture_start_requested", "capture_started",
    "capture_error", "webrtc_offer_created", "offer_sent", "offer_received",
    "answer_received", "webrtc_answer_created", "answer_sent",
    "remote_description_set", "ice_candidate_local", "ice_candidate_remote_received",
    "ice_candidate_remote_queued", "ice_candidate_remote_added",
    "ice_candidate_add_error", "ice_candidate_send_error", "ice_gathering_state",
    "ice_connection_state", "connection_state", "selected_candidate_pair",
    "selected_candidate_pair_unavailable", "selected_candidate_pair_error",
    "ice_servers_configured", "ice_configuration_error", "connection_timeout",
    "ice_restart_requested", "ice_restart_accepted", "ice_restart_received",
    "ice_restart_started", "ice_restart_error", "peer_connection_created",
    "remote_track_received", "video_src_object_set", "video_playing",
    "video_play_error", "signaling_error", "webrtc_error", "status_updated",
    "offer_deferred", "offer_ignored"
  ]);
  if (!allowedRtcEvents.has(report.rtcEvent)) {
    return;
  }
  const details = {};
  for (const key of ["role", "state", "type", "errorName", "trackReadyState",
    "iceTransportPolicy", "candidateType", "protocol", "localType",
    "localProtocol", "remoteType", "remoteProtocol"]) {
    if (typeof report[key] === "string" &&
        report[key].length <= 48 &&
        /^[a-z0-9_-]+$/i.test(report[key])) {
      details[key] = report[key];
    }
  }
  for (const key of ["displayId", "sourceId"]) {
    if (typeof report[key] === "string" &&
        /^[a-z0-9:_-]{1,120}$/i.test(report[key])) {
      details[key] = report[key];
    }
  }
  for (const key of ["displayName", "message", "status"]) {
    if (typeof report[key] === "string") {
      details[key] = safeDiagnosticText(report[key]);
    }
  }
  if (Number.isInteger(report.displayCount) && report.displayCount >= 0 &&
      report.displayCount <= 64) {
    details.displayCount = report.displayCount;
  }
  if (Number.isInteger(report.elapsedMs) && report.elapsedMs >= 0 &&
      report.elapsedMs <= 300000) {
    details.elapsedMs = report.elapsedMs;
  }
  if (Array.isArray(report.serverTypes)) {
    details.serverTypes = report.serverTypes.filter(value =>
      ["stun", "turn", "turns"].includes(value)
    ).slice(0, 8);
  }
  if (Array.isArray(report.serverUrls)) {
    details.serverUrls = report.serverUrls.filter(value =>
      typeof value === "string" &&
      /^(?:stun|stuns|turn|turns):[a-z0-9.:-]{1,253}$/i.test(value)
    ).slice(0, 8);
  }
  if (Array.isArray(report.candidateTypes)) {
    details.candidateTypes = report.candidateTypes.filter(value =>
      ["host", "srflx", "relay", "prflx"].includes(value)
    ).slice(0, 4);
  }
  if (typeof report.complete === "boolean") {
    details.complete = report.complete;
  }
  const entry = {
    timestamp: new Date().toISOString(),
    event: report.rtcEvent,
    ...details
  };
  recentAgentDiagnostics.push(entry);
  if (recentAgentDiagnostics.length > 30) {
    recentAgentDiagnostics.shift();
  }
  if (typeof report.status === "string") {
    agentRtcStatusText = safeDiagnosticText(report.status);
  }
  if ([
    "capture_error", "ice_candidate_add_error", "ice_candidate_send_error",
    "ice_configuration_error", "connection_timeout", "video_play_error",
    "signaling_error", "webrtc_error", "selected_candidate_pair_error"
  ].includes(report.rtcEvent)) {
    const message = report.message || report.status;
    if (typeof message === "string" && message) {
      agentLastError = {
        code: safeDiagnosticCode(report.errorName || report.rtcEvent),
        message: safeDiagnosticText(message)
      };
    }
  }
  logAgentDiagnostic(report.rtcEvent, details);
  publishAgentDiagnostics();
}

function copyAgentDiagnostics() {
  clipboard.writeText(JSON.stringify({
    version: HOST_AGENT_VERSION,
    backendUrl: HOST_URL,
    phase: agentPhase,
    socketStatus: backendSocketStatus,
    healthStatus: backendStatus,
    rtcStatus: agentRtcStatusText,
    lastError: agentLastError,
    logPath: diagnosticsLogPath(),
    recentEvents: recentAgentDiagnostics
  }, null, 2));
}

function logAgentDiagnostic(event, details = {}) {
  logDiagnostic(event, {
    ...details,
    backendUrl: HOST_URL,
    elapsedMs: agentAttachReceivedAt === null
      ? null : Math.max(0, Date.now() - agentAttachReceivedAt)
  });
}

function safeSessionLookupUrl() {
  return `${HOST_URL}/api/sessions/:code`;
}

function errorCauseDetails(error) {
  const cause = error && error.cause;
  if (!cause) {
    return "";
  }
  if (typeof cause === "string") {
    return safeDiagnosticText(cause, "");
  }
  const parts = [
    typeof cause.code === "string" ? cause.code : "",
    typeof cause.name === "string" ? cause.name : "",
    typeof cause.message === "string" ? cause.message : ""
  ].filter(Boolean);
  return safeDiagnosticText(parts.join(": "), "");
}

function setAgentError(code, message) {
  agentPhase = "error";
  agentLastError = {
    code: safeDiagnosticCode(code),
    message: safeDiagnosticText(message)
  };
  publishAgentDiagnostics();
}

function clearAgentSessionTimeout() {
  if (agentSessionTimeoutTimer) {
    clearTimeout(agentSessionTimeoutTimer);
    agentSessionTimeoutTimer = null;
  }
}

function handleAgentAttachError(error) {
  const code = error && typeof error.code === "string"
    ? safeDiagnosticCode(error.code) : "agent_attach_rejected";
  const message = code === "agent_session_busy"
    ? "The Host Agent is already attached to another session."
    : error && typeof error.message === "string"
      ? safeDiagnosticText(error.message)
      : "The Host Agent could not accept this session handoff.";
  if (code === "agent_session_busy" && agentSessionCode) {
    logAgentDiagnostic("session_failed", { stage: "attach", code, message });
    return;
  }
  clearAgentSessionTimeout();
  setAgentError(code, message);
  logAgentDiagnostic("session_failed", {
    ...(error && error.diagnosticDetails || {}),
    stage: error && error.stage || "attach",
    code,
    message
  });
}

function loadLocalState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(historyFilePath(), "utf8"));
    appHistory = Array.isArray(parsed.history) ? parsed.history.slice(0, MAX_SESSION_HISTORY) : [];
    soundEnabled = parsed.soundEnabled === true;
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.error("Could not load local Host Agent settings:", error);
    }
    appHistory = [];
    soundEnabled = false;
  }
}

function saveLocalState() {
  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    fs.writeFileSync(historyFilePath(), JSON.stringify({
      history: appHistory.slice(0, MAX_SESSION_HISTORY),
      soundEnabled
    }), "utf8");
  } catch (error) {
    console.error("Could not save local Host Agent settings:", error);
  }
}

function showNotification(title, body) {
  if (!Notification.isSupported()) {
    console.warn("System notifications are not supported on this platform.");
    return;
  }
  new Notification({ title, body }).show();
}

function playSessionSound() {
  if (soundEnabled) {
    shell.beep();
  }
}

function trayIcon(color) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6" fill="${color}"/></svg>`;
  return nativeImage.createFromDataURL(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
}

function updateTray() {
  if (!tray) {
    return;
  }
  const state = controlApproved && controlConnected ? "connected"
    : controlPending ? "pending" : "idle";
  if (state !== trayIconState) {
    trayIconState = state;
    tray.setImage(trayIcon(state === "connected" ? "#d83232"
      : state === "pending" ? "#e58a16" : "#858b95"));
  }
  tray.setToolTip(state === "connected" ? "BridgeX: guest connected"
    : state === "pending" ? "BridgeX: access request waiting"
      : `BridgeX: Host Agent idle · backend ${backendStatus}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: "Open BridgeX website",
      click: () => {
        shell.openExternal(HOST_AGENT_ALLOWED_ORIGINS[0] || HOST_URL).catch(error => {
          console.error("[Host Agent] Could not open the BridgeX website:", error);
        });
      }
    },
    {
      label: `Open diagnostics log (${diagnosticsLogPath()})`,
      click: () => {
        shell.openPath(diagnosticsLogPath()).then(error => {
          if (error) {
            console.error("[Host Agent diagnostics] Could not open the diagnostic log.", {
              reason: error
            });
          }
        }).catch(error => {
          console.error("[Host Agent diagnostics] Could not open the diagnostic log.", {
            reason: error.name || "unknown"
          });
        });
      }
    },
    { label: "Show Agent introduction", click: showAgentIntroWindow },
    {
      label: "Play connect/disconnect sound",
      type: "checkbox",
      checked: soundEnabled,
      click: item => {
        soundEnabled = item.checked;
        saveLocalState();
      }
    },
    ...(process.platform === "win32" ? [{
      label: "Start BridgeX with Windows",
      type: "checkbox",
      checked: app.getLoginItemSettings().openAtLogin,
      click: item => {
        app.setLoginItemSettings({
          openAtLogin: item.checked,
          args: ["--background"]
        });
      }
    }] : []),
    { type: "separator" },
    { label: "Quit BridgeX Host Agent", click: () => app.quit() }
  ]));
}

function recordSessionEnd(endedBy) {
  if (!sessionStartedAt) {
    return;
  }
  const endedAt = Date.now();
  appHistory.unshift({
    startedAt: sessionStartedAt,
    durationMs: Math.max(0, endedAt - sessionStartedAt),
    endedBy: endedBy || "unknown",
    endedAt
  });
  appHistory = appHistory.slice(0, MAX_SESSION_HISTORY);
  sessionStartedAt = null;
  saveLocalState();
  playSessionSound();
  updateTray();
}

function setViewOnly(value) {
  viewOnly = value === true;
  if (viewOnly) {
    enqueueInput(releasePressedKeys);
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("bridgex:view-only", viewOnly);
  }
  updateTray();
}

function requestSessionEnd(reason) {
  forcedEndReason = reason;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("bridgex:force-end", { reason, endedBy: "host" });
  }
}

function getAnnotationOverlay(displayId) {
  const display = screen.getAllDisplays().find(item => String(item.id) === displayId);
  if (!display) {
    return null;
  }
  const existing = annotationWindows.get(displayId);
  if (existing && !existing.window.isDestroyed()) {
    existing.window.setBounds(display.bounds);
    return existing;
  }
  const overlay = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, "annotation-overlay-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: false
    }
  });
  const record = { window: overlay, ready: false, pending: [] };
  annotationWindows.set(displayId, record);
  overlay.setIgnoreMouseEvents(true);
  overlay.setAlwaysOnTop(true, "screen-saver");
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlay.webContents.once("did-finish-load", () => {
    record.ready = true;
    for (const annotation of record.pending.splice(0)) {
      overlay.webContents.send("annotation:draw", annotation);
    }
  });
  overlay.on("closed", () => {
    if (annotationWindows.get(displayId) === record) {
      annotationWindows.delete(displayId);
    }
  });
  overlay.loadFile(path.join(__dirname, "annotation-overlay.html")).catch(error => {
    console.error("Could not load the annotation overlay:", error);
    overlay.close();
  });
  overlay.showInactive();
  return record;
}

function sendAnnotationToOverlay(displayId, annotation) {
  const record = getAnnotationOverlay(displayId);
  if (!record) {
    return false;
  }
  if (record.ready && !record.window.webContents.isDestroyed()) {
    record.window.webContents.send("annotation:draw", annotation);
  } else {
    record.pending.push(annotation);
  }
  return true;
}

function clearParticipantAnnotation(displayId, participantId) {
  const record = annotationWindows.get(displayId);
  if (record && typeof participantId === "string") {
    const annotation = { participantId, action: "clear" };
    if (record.ready && !record.window.webContents.isDestroyed()) {
      record.window.webContents.send("annotation:draw", annotation);
    } else {
      record.pending.push(annotation);
    }
  }
}

function clearAllAnnotations() {
  for (const [displayId, record] of annotationWindows) {
    const annotation = { participantId: "*", action: "clearAll" };
    if (record.ready && !record.window.webContents.isDestroyed()) {
      record.window.webContents.send("annotation:draw", annotation);
    } else {
      record.pending.push(annotation);
    }
  }
}

function checkSessionWarning() {
  if (controlApproved && Number.isFinite(sessionExpiresAt) &&
      sessionExpiresAt - Date.now() <= 5 * 60 * 1000 && !sessionWarningShown) {
    sessionWarningShown = true;
    showNotification("BridgeX session ending soon", "The session will end in about 5 minutes.");
  }
}

function createTray() {
  tray = new Tray(trayIcon("#858b95"));
  tray.on("click", () => {
    showAgentIntroWindow();
  });
  updateTray();
}

function isTrustedSender(event) {
  const frame = event.senderFrame;
  if (!mainWindow || event.sender !== mainWindow.webContents ||
      frame !== mainWindow.webContents.mainFrame || !frame) {
    return false;
  }

  try {
    return new URL(frame.url).origin === HOST_ORIGIN;
  } catch {
    return false;
  }
}

function isTrustedIntroSender(event) {
  const frame = event.senderFrame;
  if (!introWindow || event.sender !== introWindow.webContents ||
      frame !== introWindow.webContents.mainFrame || !frame) {
    return false;
  }
  try {
    const frameUrl = new URL(frame.url);
    frameUrl.search = "";
    frameUrl.hash = "";
    return path.resolve(fileURLToPath(frameUrl)).toLowerCase() ===
      path.resolve(__dirname, "agent-intro.html").toLowerCase();
  } catch {
    return false;
  }
}

function openFallbackSessionWindow() {
  if (agentSessionCode || pendingAgentAttach) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    createAgentRenderer();
  }
  const startSession = () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send("bridgex:create-fallback-session");
  };
  if (mainWindow.webContents.isLoading()) {
    mainWindow.webContents.once("did-finish-load", startSession);
  } else {
    startSession();
  }
}

ipcMain.on("bridgex:create-agent-session", event => {
  if (!isTrustedIntroSender(event)) {
    return;
  }
  agentAttachReceivedAt = Date.now();
  logAgentDiagnostic("fallback_session_requested");
  openFallbackSessionWindow();
});

ipcMain.on("bridgex:agent-open-devtools", event => {
  if (!isTrustedIntroSender(event)) {
    return;
  }
  if (mainWindow && !mainWindow.isDestroyed() &&
      !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.openDevTools({ mode: "detach" });
  }
});

ipcMain.on("bridgex:copy-agent-diagnostics", event => {
  if (!isTrustedIntroSender(event)) {
    return;
  }
  copyAgentDiagnostics();
});

function sendAgentDiagnosticTestResult(result) {
  if (introWindow && !introWindow.isDestroyed() &&
      !introWindow.webContents.isDestroyed()) {
    introWindow.webContents.send("bridgex:agent-diagnostics-test-result", result);
  }
}

function normalizeAgentDiagnosticTestResult(report) {
  const testNames = new Set(["capture", "loopback", "network"]);
  const states = new Set(["starting", "running", "passed", "failed", "stopped"]);
  if (!report || !testNames.has(report.testName) || !states.has(report.state)) {
    return null;
  }
  const result = {
    testName: report.testName,
    state: report.state,
    status: safeDiagnosticText(report.status)
  };
  for (const key of ["displayName", "trackReadyState", "localIceState",
    "remoteIceState", "localConnectionState", "remoteConnectionState"]) {
    if (typeof report[key] === "string") {
      result[key] = safeDiagnosticText(report[key]);
    }
  }
  if (report.state === "failed") {
    result.errorName = safeDiagnosticCode(report.errorName);
    result.errorMessage = safeDiagnosticText(report.errorMessage);
    agentLastError = {
      code: result.errorName,
      message: result.errorMessage
    };
  }
  for (const key of ["displayCount", "width", "height", "frameCount"]) {
    if (Number.isInteger(report[key]) && report[key] >= 0 && report[key] <= 100000) {
      result[key] = report[key];
    }
  }
  if (typeof report.turnConfigured === "boolean") {
    result.turnConfigured = report.turnConfigured;
  }
  if (Array.isArray(report.serverTypes)) {
    result.serverTypes = report.serverTypes.filter(value =>
      ["stun", "stuns", "turn", "turns"].includes(value)
    ).slice(0, 8);
  }
  if (report.candidateCounts && typeof report.candidateCounts === "object") {
    result.candidateCounts = {};
    for (const type of ["host", "srflx", "relay"]) {
      const count = report.candidateCounts[type];
      if (Number.isInteger(count) && count >= 0 && count <= 10000) {
        result.candidateCounts[type] = count;
      }
    }
  }
  if (typeof report.preview === "string" &&
      report.preview.length <= 200000 &&
      /^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(report.preview)) {
    result.preview = report.preview;
  }
  return result;
}

function runAgentDiagnosticTest(testName) {
  if (testName !== "stop" &&
      !["capture", "loopback", "network"].includes(testName)) {
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    createAgentRenderer();
  }
  const invoke = () => {
    if (!mainWindow || mainWindow.isDestroyed() ||
        mainWindow.webContents.isDestroyed()) {
      return;
    }
    let origin = "";
    try {
      origin = new URL(mainWindow.webContents.getURL()).origin;
    } catch {
      origin = "";
    }
    if (origin !== HOST_ORIGIN) {
      sendAgentDiagnosticTestResult({
        testName: testName === "stop" ? "capture" : testName,
        state: "failed",
        status: "The trusted Host Agent window is unavailable.",
        errorName: "UntrustedWindow",
        errorMessage: "The trusted Host Agent window is unavailable."
      });
      return;
    }
    mainWindow.show();
    mainWindow.focus();
    const script = `typeof window.bridgeXRunAgentDiagnosticTest === "function"
      ? window.bridgeXRunAgentDiagnosticTest(${JSON.stringify(testName)}, ${JSON.stringify(selectedDisplayId)})
      : false`;
    mainWindow.webContents.executeJavaScript(script, testName === "capture")
      .then(started => {
        if (started !== true) {
          sendAgentDiagnosticTestResult({
            testName: testName === "stop" ? "capture" : testName,
            state: "failed",
            status: "The Host Agent diagnostics are not ready. Reconnect the Agent and retry.",
            errorName: "DiagnosticsUnavailable",
            errorMessage: "The Host Agent diagnostics are not ready."
          });
        }
      })
      .catch(error => {
        sendAgentDiagnosticTestResult({
          testName: testName === "stop" ? "capture" : testName,
          state: "failed",
          status: "The Host Agent diagnostics could not start.",
          errorName: error.name,
          errorMessage: error.message
        });
      });
  };
  if (mainWindow.webContents.isLoading()) {
    mainWindow.webContents.once("did-finish-load", invoke);
  } else {
    invoke();
  }
}

ipcMain.on("bridgex:agent-diagnostics-test", (event, testName) => {
  if (!isTrustedIntroSender(event) ||
      typeof testName !== "string" ||
      !["capture", "loopback", "network", "stop"].includes(testName)) {
    return;
  }
  runAgentDiagnosticTest(testName);
});

ipcMain.on("bridgex:agent-diagnostics-test-result", (event, report) => {
  if (!isTrustedSender(event)) {
    return;
  }
  const result = normalizeAgentDiagnosticTestResult(report);
  if (!result) {
    return;
  }
  if (result.state === "failed") {
    logAgentDiagnostic(`diagnostic_${result.testName}_failed`, {
      errorName: result.errorName,
      message: result.errorMessage
    });
  } else if (["passed", "stopped"].includes(result.state)) {
    logAgentDiagnostic(`diagnostic_${result.testName}_${result.state}`, {
      status: result.status,
      trackReadyState: result.trackReadyState,
      width: result.width,
      height: result.height,
      displayCount: result.displayCount,
      serverTypes: result.serverTypes,
      turnConfigured: result.turnConfigured,
      candidateCounts: result.candidateCounts,
      localIceState: result.localIceState,
      remoteIceState: result.remoteIceState,
      localConnectionState: result.localConnectionState,
      remoteConnectionState: result.remoteConnectionState,
      frameCount: result.frameCount
    });
  }
  sendAgentDiagnosticTestResult(result);
  publishAgentDiagnostics();
});

ipcMain.on("bridgex:agent-diagnostic", (event, report) => {
  if (!isTrustedSender(event) || !report || typeof report.event !== "string") {
    return;
  }
  const allowedEvents = new Set([
    "session_create_requested", "socket_connect_attempt", "socket_connected",
    "socket_connect_error", "session_created", "session_failed",
    "socket_disconnected", "webrtc_diagnostic"
  ]);
  if (!allowedEvents.has(report.event)) {
    return;
  }
  if (report.event === "webrtc_diagnostic") {
    recordAgentRtcDiagnostic(report);
    return;
  }

  const code = safeDiagnosticCode(report.code);
  const message = safeDiagnosticText(report.message);
  const description = safeDiagnosticText(report.description, "");
  const context = safeDiagnosticText(report.context, "");
  const stage = safeDiagnosticCode(report.stage);
  const errorName = safeDiagnosticCode(report.errorName);
  const errorMessage = safeDiagnosticText(report.errorMessage, "");
  const errorCause = safeDiagnosticText(report.errorCause, "");
  const url = report.url === `${HOST_URL}/api/sessions/:code`
    ? report.url : "";
  const httpStatus = Number.isInteger(report.httpStatus) &&
    report.httpStatus >= 100 && report.httpStatus <= 599
    ? report.httpStatus : null;
  const durationMs = Number.isInteger(report.durationMs) &&
    report.durationMs >= 0 && report.durationMs <= 30000
    ? report.durationMs : null;
  const transport = typeof report.transport === "string" &&
    /^[a-z-]{1,24}$/i.test(report.transport) ? report.transport : "unknown";

  if (report.event === "session_create_requested") {
    agentPhase = "creating_session";
    agentLastError = null;
    logAgentDiagnostic("session_create_requested");
  } else if (report.event === "socket_connect_attempt") {
    agentPhase = "connecting_socket";
    backendSocketStatus = "disconnected";
    logAgentDiagnostic("socket_connect_attempt", { transport });
  } else if (report.event === "socket_connected") {
    backendSocketStatus = "connected";
    logAgentDiagnostic("socket_connected", { transport });
  } else if (report.event === "socket_connect_error") {
    clearAgentSessionTimeout();
    backendSocketStatus = "disconnected";
    setAgentError("socket_error", message);
    logAgentDiagnostic("socket_connect_error", {
      code: "socket_error",
      message,
      description,
      context,
      errorName,
      errorMessage,
      errorCause,
      httpStatus
    });
  } else if (report.event === "session_created") {
    clearAgentSessionTimeout();
    backendSocketStatus = "connected";
    agentSessionConnected = true;
    agentPhase = "ready";
    agentLastError = null;
    logAgentDiagnostic("session_created");
  } else if (report.event === "session_failed") {
    clearAgentSessionTimeout();
    setAgentError(code, message);
    logAgentDiagnostic("session_failed", {
      code,
      message,
      stage,
      url,
      errorName,
      errorMessage,
      errorCause,
      httpStatus,
      durationMs
    });
  } else if (report.event === "socket_disconnected") {
    clearAgentSessionTimeout();
    backendSocketStatus = "disconnected";
    if (agentSessionCode) {
      setAgentError("socket_disconnected", "The realtime session connection was lost.");
    }
    logAgentDiagnostic("socket_disconnected", { reason: message });
  }
  updateTray();
  publishAgentDiagnostics();
});

function controlIsActive() {
  return controlApproved && controlConnected && !viewOnly;
}

function deactivateControl() {
  controlApproved = false;
  controlConnected = false;
  controlPending = false;
  lastInputSequences.clear();
  for (const [participantId, participant] of remoteParticipants) {
    if (participant.displayId) {
      clearParticipantAnnotation(participant.displayId, participantId);
    }
  }
  remoteParticipants.clear();
  enqueueInput(releasePressedKeys);
  updateTray();
}

function enqueueInput(action) {
  const result = inputQueue.then(action);
  inputQueue = result.catch(error => {
    console.error("Could not apply remote input:", error);
  });
  return result;
}

async function releasePressedKeys() {
  const participants = [...pressedKeysByParticipant.keys()];
  for (const participantId of participants) {
    await releaseParticipantKeys(participantId);
  }
}

async function releaseParticipantKeys(participantId) {
  const keys = pressedKeysByParticipant.get(participantId);
  if (!keys) {
    return;
  }
  pressedKeysByParticipant.delete(participantId);
  for (const key of keys) {
    const count = keyPressCounts.get(key) || 0;
    if (count > 1) {
      keyPressCounts.set(key, count - 1);
      continue;
    }
    keyPressCounts.delete(key);
    try {
      await keyboard.releaseKey(Key[key]);
    } catch (error) {
      console.error(`Could not release remote key ${key}:`, error);
    }
  }
}

function validPosition(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

async function moveToPosition(x, y, participantId, isAuthorized = controlIsActive) {
  if (!validPosition(x) || !validPosition(y) || !isAuthorized()) {
    return false;
  }

  const participant = remoteParticipants.get(participantId);
  const assignedSource = participant && monitorInventory.find(source =>
    source.displayId === participant.displayId && source.available
  );
  if (!assignedSource || assignedSource.type !== "screen" || !assignedSource.bounds) {
    return false;
  }
  const { bounds } = assignedSource;
  const width = Math.round(bounds.width);
  const height = Math.round(bounds.height);
  if (width < 1 || height < 1) {
    throw new Error("The assigned monitor dimensions are unavailable.");
  }
  if (!isAuthorized()) {
    return false;
  }
  const physicalPosition = screen.dipToScreenPoint({
    x: bounds.x + Math.round(x * (width - 1)),
    y: bounds.y + Math.round(y * (height - 1))
  });
  if (!Number.isFinite(physicalPosition.x) || !Number.isFinite(physicalPosition.y)) {
    throw new Error("The assigned monitor coordinates could not be converted.");
  }
  await mouse.setPosition(new Point(physicalPosition.x, physicalPosition.y));
  return true;
}

function keyNameFromCode(code) {
  if (typeof code !== "string") {
    return null;
  }
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3);
  }
  if (/^Digit[0-9]$/.test(code)) {
    return `Num${code.slice(-1)}`;
  }
  if (/^Numpad[0-9]$/.test(code)) {
    return `NumPad${code.slice(-1)}`;
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) {
    return code;
  }
  return ({
    Escape: "Escape",
    Backspace: "Backspace",
    Tab: "Tab",
    Enter: "Return",
    NumpadEnter: "Enter",
    Delete: "Delete",
    Insert: "Insert",
    Home: "Home",
    End: "End",
    PageUp: "PageUp",
    PageDown: "PageDown",
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    Space: "Space",
    ShiftLeft: "LeftShift",
    ShiftRight: "RightShift",
    ControlLeft: "LeftControl",
    ControlRight: "RightControl",
    AltLeft: "LeftAlt",
    AltRight: "RightAlt",
    MetaLeft: "LeftWin",
    MetaRight: "RightWin",
    Minus: "Minus",
    Equal: "Equal",
    BracketLeft: "LeftBracket",
    BracketRight: "RightBracket",
    Backslash: "Backslash",
    Semicolon: "Semicolon",
    Quote: "Quote",
    Comma: "Comma",
    Period: "Period",
    Slash: "Slash",
    Backquote: "Grave",
    CapsLock: "CapsLock",
    PrintScreen: "Print",
    ScrollLock: "ScrollLock",
    Pause: "Pause",
    NumLock: "NumLock",
    NumpadEqual: "NumPadEqual",
    NumpadAdd: "Add",
    NumpadSubtract: "Subtract",
    NumpadMultiply: "Multiply",
    NumpadDivide: "Divide",
    NumpadDecimal: "Decimal"
  })[code] || null;
}

function isAllowedKeyCode(code) {
  const key = keyNameFromCode(code);
  return Boolean(key && Number.isFinite(Key[key]) &&
    (/^[A-Z]$/.test(key) || /^Num(?:Pad)?[0-9]$/.test(key) ||
      /^F([1-9]|1[0-9]|2[0-4])$/.test(key) || NAMED_KEYS.has(key) ||
      ["Add", "Subtract", "Multiply", "Divide", "Decimal"].includes(key)));
}

function participantAllowsInput(participantId, input) {
  const participant = remoteParticipants.get(participantId);
  return controlIsActive() && isParticipantInputAllowed(participant, input, viewOnly);
}

async function performInput(input, participantId) {
  if (!participantAllowsInput(participantId, input)) {
    return false;
  }

  switch (input.type) {
    case "move":
      return moveToPosition(input.x, input.y, participantId, () =>
        participantAllowsInput(participantId, input));
    case "click":
    case "doubleClick":
      if (!validPosition(input.x) || !validPosition(input.y)) {
        return false;
      }
      if (!await moveToPosition(input.x, input.y, participantId, () =>
        participantAllowsInput(participantId, input)) ||
        !participantAllowsInput(participantId, input)) {
        return false;
      }
      if (input.type === "doubleClick") {
        await mouse.doubleClick(Button.LEFT);
      } else {
        await mouse.click(input.button === "right" ? Button.RIGHT : Button.LEFT);
      }
      return true;
    case "scroll": {
      if (!Number.isFinite(input.delta) || Math.abs(input.delta) > 1000 ||
          !validPosition(input.x) || !validPosition(input.y)) {
        return false;
      }
      if (!await moveToPosition(input.x, input.y, participantId, () =>
        participantAllowsInput(participantId, input)) ||
        !participantAllowsInput(participantId, input)) {
        return false;
      }
      const steps = Math.min(10, Math.max(1, Math.round(Math.abs(input.delta) / 100)));
      if (input.delta < 0) {
        await mouse.scrollUp(steps);
      } else if (input.delta > 0) {
        await mouse.scrollDown(steps);
      }
      return true;
    }
    case "key":
      if (!isAllowedKeyCode(input.code) ||
          !["down", "up"].includes(input.action)) {
        return false;
      }
      {
        const keyName = keyNameFromCode(input.code);
        let participantKeys = pressedKeysByParticipant.get(participantId);
        if (input.action === "down" && !participantKeys) {
          participantKeys = new Set();
          pressedKeysByParticipant.set(participantId, participantKeys);
        }
        if (input.action === "down" && !participantKeys.has(keyName)) {
          const count = keyPressCounts.get(keyName) || 0;
          if (count === 0) {
            await keyboard.pressKey(Key[keyName]);
            if (!participantAllowsInput(participantId, input)) {
              await keyboard.releaseKey(Key[keyName]);
              if (participantKeys.size === 0) {
                pressedKeysByParticipant.delete(participantId);
              }
              return false;
            }
          }
          participantKeys.add(keyName);
          keyPressCounts.set(keyName, count + 1);
        } else if (input.action === "up" && participantKeys &&
            participantKeys.has(keyName)) {
          await releaseParticipantKey(participantId, keyName);
        }
      }
      return true;
    case "releaseAll":
      await releaseParticipantKeys(participantId);
      return true;
    default:
      return false;
  }
}

async function releaseParticipantKey(participantId, key) {
  const keys = pressedKeysByParticipant.get(participantId);
  if (!keys || !keys.has(key)) {
    return;
  }
  keys.delete(key);
  if (keys.size === 0) {
    pressedKeysByParticipant.delete(participantId);
  }
  const count = keyPressCounts.get(key) || 0;
  if (count > 1) {
    keyPressCounts.set(key, count - 1);
  } else {
    keyPressCounts.delete(key);
    await keyboard.releaseKey(Key[key]);
  }
}

function queueMove(input, participantId) {
  return enqueueInput(() => performInput(input, participantId));
}

function logInputTiming(input) {
  if (!Number.isFinite(input.sentAt) || Date.now() - lastInputTimingLog < 1000) {
    return;
  }
  lastInputTimingLog = Date.now();
  console.log("[input-timing] approximate sender-to-host delay:", `${Date.now() - input.sentAt}ms`);
}

ipcMain.on("bridgex:session-state", (event, state) => {
  if (!isTrustedSender(event) || !state ||
      typeof state.approved !== "boolean" || typeof state.connected !== "boolean") {
    return;
  }

  if (state.agentBridge === true && typeof state.code === "string" &&
      /^[A-Z0-9]{6}$/.test(state.code)) {
    const sessionEnded = state.status === "ended" || state.status === "expired";
    agentSessionCode = sessionEnded ? null : state.code;
    agentSessionConnected = agentSessionCode !== null &&
      state.agentBridgeConnected === true;
    if (agentSessionConnected) {
      clearAgentSessionTimeout();
      backendSocketStatus = "connected";
      agentPhase = "ready";
      agentLastError = null;
    } else if (sessionEnded) {
      clearAgentSessionTimeout();
      backendSocketStatus = "disconnected";
      if (agentPhase !== "error") {
        agentPhase = "idle";
        agentLastError = null;
        agentAttachReceivedAt = null;
      }
    } else if (agentPhase !== "error") {
      agentPhase = "connecting_socket";
    }
  } else if (state.agentBridge === true) {
    agentSessionCode = null;
    agentSessionConnected = false;
    backendSocketStatus = "disconnected";
    setAgentError("invalid_session_state", "The Host Agent received invalid session state.");
  }
  publishAgentDiagnostics();

  const nextParticipants = new Map();
  if (Array.isArray(state.participants)) {
    for (const participant of state.participants.slice(0, 10)) {
      if (!participant || typeof participant.participantId !== "string" ||
          !participant.participantId || participant.status !== "approved" ||
          !["view-only", "full-control", "mouse-only", "keyboard-only", "annotation-only"]
            .includes(participant.permission) ||
          typeof participant.connected !== "boolean" ||
          typeof participant.assignedDisplayId !== "string" ||
          !participant.assignedDisplayId) {
        continue;
      }
      const assignedSource = monitorInventory.find(source =>
        source.displayId === participant.assignedDisplayId && source.available
      );
      nextParticipants.set(participant.participantId, {
        status: participant.status,
        permission: participant.permission,
        accessPaused: participant.accessPaused === true,
        viewingEnabled: participant.viewingEnabled !== false,
        isController: participant.isController === true,
        displayId: participant.assignedDisplayId,
        controlSupported: Boolean(assignedSource && assignedSource.type === "screen" &&
          assignedSource.controlSupported === true),
        connected: participant.connected
      });
    }
  }
  for (const [participantId, previous] of remoteParticipants) {
    const next = nextParticipants.get(participantId);
    if (!next) {
      lastInputSequences.delete(participantId);
    }
    const keyboardStillAllowed = next && next.connected &&
      ["keyboard-only", "full-control"].includes(next.permission);
    if (!keyboardStillAllowed) {
      if (previous.permission === "keyboard-only" || previous.permission === "full-control") {
        enqueueInput(() => releaseParticipantKeys(participantId));
      }
    }
    if (previous.displayId &&
        (!next || next.displayId !== previous.displayId ||
          !["annotation-only", "full-control"].includes(next.permission) || !next.connected)) {
      clearParticipantAnnotation(previous.displayId, participantId);
    }
  }
  remoteParticipants.clear();
  for (const [participantId, participant] of nextParticipants) {
    remoteParticipants.set(participantId, participant);
  }

  const wasPending = controlPending;
  const wasApproved = controlApproved;
  const wasConnected = controlConnected;
  controlApproved = state.approved;
  controlPending = state.pending === true;
  controlConnected = state.connected;
  if (typeof state.globalViewOnly === "boolean" && state.globalViewOnly !== viewOnly) {
    setViewOnly(state.globalViewOnly);
  }
  sessionExpiresAt = Number.isFinite(state.expiresAt) ? state.expiresAt : null;
  if (!wasPending && controlPending) {
    showNotification("BridgeX access request", "A guest is waiting for your approval.");
  }
  if (!wasConnected && controlConnected && controlApproved && sessionStartedAt === null) {
    sessionStartedAt = Date.now();
    sessionWarningShown = false;
    forcedEndReason = null;
    showNotification("BridgeX session started", "The guest is now connected to your screen.");
    playSessionSound();
  }
  if (wasApproved && !controlApproved) {
    recordSessionEnd(forcedEndReason || state.endedBy || "participant");
    showNotification("BridgeX session ended", "The remote session has ended.");
    forcedEndReason = null;
    sessionExpiresAt = null;
    setViewOnly(false);
  }
  if (state.status !== "pending" && !controlPending) {
    controlPending = false;
  }
  if (!controlIsActive()) {
    enqueueInput(releasePressedKeys);
  }
  checkSessionWarning();
  updateTray();
});

ipcMain.handle("bridgex:input", async (event, packet) => {
  if (!isTrustedSender(event)) {
    return { ok: false, status: "untrusted_sender" };
  }
  if (!packet || typeof packet !== "object" || Array.isArray(packet) ||
      typeof packet.participantId !== "string" ||
      !Number.isSafeInteger(packet.sequence) || packet.sequence < 1 ||
      !packet.input || typeof packet.input !== "object" || Array.isArray(packet.input)) {
    return { ok: false, status: "invalid_input" };
  }

  const { participantId, sequence, input } = packet;
  const participant = remoteParticipants.get(participantId);
  if (!participant) {
    return { ok: false, status: "participant_unavailable" };
  }
  if (packet.displayId !== participant.displayId) {
    return { ok: false, status: "display_mismatch" };
  }
  if (!participantAllowsInput(participantId, input)) {
    return { ok: false, status: "not_authorized" };
  }
  if (sequence <= (lastInputSequences.get(participantId) || 0)) {
    return { ok: false, status: "replayed_input" };
  }

  const validInput = input.type === "move"
    ? validPosition(input.x) && validPosition(input.y)
    : input.type === "click"
      ? ["left", "right"].includes(input.button) &&
        validPosition(input.x) && validPosition(input.y)
      : input.type === "doubleClick"
        ? validPosition(input.x) && validPosition(input.y)
        : input.type === "scroll"
          ? Number.isFinite(input.delta) && Math.abs(input.delta) <= 1000 &&
            validPosition(input.x) && validPosition(input.y)
          : input.type === "key"
            ? isAllowedKeyCode(input.code) && ["down", "up"].includes(input.action)
            : input.type === "releaseAll";
  if (!validInput) {
    return { ok: false, status: "invalid_input" };
  }

  lastInputSequences.set(participantId, sequence);
  logInputTiming(input);
  try {
    const executed = await (input.type === "move"
      ? queueMove(input, participantId)
      : enqueueInput(() => performInput(input, participantId)));
    return executed
      ? { ok: true, status: "executed" }
      : { ok: false, status: "not_authorized" };
  } catch (error) {
    console.error("[input] native Windows input execution failed:", error);
    return { ok: false, status: "execution_failed" };
  }
});

ipcMain.on("bridgex:annotation", (event, message) => {
  if (!isTrustedSender(event) || !message ||
      typeof message.participantId !== "string" ||
      typeof message.displayId !== "string" || !message.input ||
      typeof message.input !== "object" || Array.isArray(message.input)) {
    return;
  }
  const participant = remoteParticipants.get(message.participantId);
  const isHostAnnotation = message.participantId === "host";
  const input = message.input;
  const validAnnotation = input.type === "annotation" &&
    input.displayId === message.displayId &&
    (input.action === "clear" ||
      ["start", "move", "end"].includes(input.action) &&
      validPosition(input.x) && validPosition(input.y) &&
      ["#ff3b30", "#ffd60a", "#00c7be", "#0a84ff", "#30d158", "#ffffff"].includes(input.color) &&
      Number.isFinite(input.width) && input.width >= 1 && input.width <= 48 &&
      ["draw", "highlight", "pointer"].includes(input.style || "draw"));
  const authorized = isHostAnnotation
    ? controlApproved && controlConnected
    : participant && participant.displayId === message.displayId &&
      participantAllowsInput(message.participantId, input);
  if (!authorized || !validAnnotation ||
      !monitorInventory.some(display => display.displayId === message.displayId && display.available)) {
    return;
  }
  sendAnnotationToOverlay(message.displayId, {
    ...input,
    participantId: message.participantId
  });
});

ipcMain.on("bridgex:clear-annotations", event => {
  if (!isTrustedSender(event)) {
    return;
  }
  clearAllAnnotations();
});

ipcMain.on("bridgex:notify", (event, type) => {
  if (!isTrustedSender(event) || type !== "session-warning") {
    return;
  }
  checkSessionWarning();
});

ipcMain.on("bridgex:capture-settings", (event, settings) => {
  if (!isTrustedSender(event) || !settings || settings.contentHint !== "motion" ||
      !["never", "always", "motion", "not reported"].includes(settings.cursor) ||
      typeof settings.cursorExcluded !== "boolean") {
    return;
  }
  console.log("[WebRTC] host video capture settings", {
    contentHint: settings.contentHint,
    cursor: settings.cursor,
    cursorExcluded: settings.cursorExcluded
  });
});

ipcMain.handle("bridgex:credential-protection-status", event => {
  if (!isTrustedSender(event)) {
    throw new Error("Credential protection status is only available to the BridgeX host window.");
  }
  return credentialProtection ? credentialProtection.status : "starting";
});

function getDisplayInventory(sources) {
  const displays = screen.getAllDisplays();
  const screens = displays.map((display, index) => {
    const source = sources.find(item => String(item.display_id) === String(display.id));
    const scaleFactor = Number.isFinite(display.scaleFactor) ? display.scaleFactor : 1;
    return {
      displayId: String(display.id),
      sourceId: source ? source.id : null,
      name: display.label || (source && source.name) || `Display ${index + 1}`,
      type: "screen",
      controlSupported: true,
      width: Math.round(display.bounds.width * scaleFactor),
      height: Math.round(display.bounds.height * scaleFactor),
      bounds: display.bounds,
      scaleFactor,
      primary: String(display.id) === String(screen.getPrimaryDisplay().id),
      available: Boolean(source)
    };
  });
  const ownWindowSourceId = mainWindow && !mainWindow.isDestroyed() &&
    typeof mainWindow.getMediaSourceId === "function"
    ? mainWindow.getMediaSourceId() : null;
  const windows = sources.filter(source =>
    source.id.startsWith("window:") && source.id !== ownWindowSourceId
  ).map(source => ({
    displayId: `window:${source.id}`,
    sourceId: source.id,
    name: source.name || "Application window",
    type: "window",
    controlSupported: false,
    width: 0,
    height: 0,
    scaleFactor: 1,
    primary: false,
    available: true
  }));
  return [...screens, ...windows];
}

function updateAnnotationOverlayBounds() {
  const displays = new Map(screen.getAllDisplays().map(display =>
    [String(display.id), display]
  ));
  const availableDisplayIds = new Set(monitorInventory.filter(display =>
    display.available && display.type === "screen"
  )
    .map(display => display.displayId));
  for (const [displayId, record] of annotationWindows) {
    const display = displays.get(displayId);
    if (!display || !availableDisplayIds.has(displayId)) {
      record.window.close();
      annotationWindows.delete(displayId);
    } else if (!record.window.isDestroyed()) {
      record.window.setBounds(display.bounds);
    }
  }
}

async function refreshMonitorInventory() {
  if (monitorRefreshPromise) {
    return monitorRefreshPromise;
  }
  monitorRefreshPromise = (async () => {
    const sources = await desktopCapturer.getSources({
      types: ["screen", "window"],
      thumbnailSize: { width: 160, height: 90 }
    });
    monitorInventory = getDisplayInventory(sources);
    updateAnnotationOverlayBounds();
    if (!monitorInventory.some(display =>
      display.displayId === selectedDisplayId && display.available)) {
      const fallback = monitorInventory.find(display =>
        display.primary && display.available
      ) || monitorInventory.find(display => display.type === "screen" && display.available) ||
        monitorInventory.find(display => display.available);
      selectedDisplayId = fallback ? fallback.displayId : null;
    }
    console.log("[display-media] available capture sources", monitorInventory.map(source => ({
      sourceId: source.sourceId,
      displayId: source.displayId,
      type: source.type,
      name: source.name,
      width: source.width,
      height: source.height,
      available: source.available
    })));
    const result = {
      displays: monitorInventory,
      selectedDisplayId
    };
    if (mainWindow && !mainWindow.isDestroyed() &&
        !mainWindow.webContents.isDestroyed() &&
        isBridgeXOrigin(mainWindow.webContents.getURL())) {
      mainWindow.webContents.send("bridgex:displays-changed", result);
    }
    return result;
  })();
  try {
    return await monitorRefreshPromise;
  } finally {
    monitorRefreshPromise = null;
  }
}

function scheduleMonitorRefresh() {
  clearTimeout(displayRefreshTimer);
  displayRefreshTimer = setTimeout(() => {
    refreshMonitorInventory().catch(error => {
      console.error("Could not refresh monitor inventory:", error);
    });
  }, 150);
}

ipcMain.handle("bridgex:get-displays", event => {
  if (!isTrustedSender(event)) {
    throw new Error("Monitor discovery is only available to the BridgeX host window.");
  }
  return refreshMonitorInventory();
});

ipcMain.handle("bridgex:select-display", async (event, displayId) => {
  if (!isTrustedSender(event)) {
    throw new Error("Monitor selection is only available to the BridgeX host window.");
  }
  if (typeof displayId !== "string" || !displayId) {
    throw new Error("Select a valid monitor.");
  }
  const inventory = await refreshMonitorInventory();
  const display = inventory.displays.find(item =>
    item.displayId === displayId && item.available && item.sourceId
  );
  if (!display) {
    throw new Error("That capture source is no longer available. Refresh the source list and select another.");
  }
  selectedDisplayId = display.displayId;
  const result = { displays: monitorInventory, selectedDisplayId };
  if (mainWindow && !mainWindow.isDestroyed() &&
      !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send("bridgex:displays-changed", result);
  }
  console.log("[display-media] selected capture source", {
    displayId: display.displayId,
    sourceId: display.sourceId,
    type: display.type,
    name: display.name,
    width: display.width,
    height: display.height
  });
  return result;
});

function isBridgeXOrigin(value) {
  if (!value) {
    return false;
  }
  try {
    return new URL(value).origin === HOST_ORIGIN;
  } catch {
    return false;
  }
}

function sendCredentialProtectionEvent(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed() ||
      mainWindow.webContents.isDestroyed() ||
      !isBridgeXOrigin(mainWindow.webContents.getURL())) {
    return false;
  }
  mainWindow.webContents.send(channel, payload);
  return true;
}

function isAllowedDisplayCaptureOrigin(webContents) {
  if (!webContents || typeof webContents.getURL !== "function") {
    return false;
  }
  try {
    return new URL(webContents.getURL()).origin === HOST_ORIGIN;
  } catch {
    return false;
  }
}

async function chooseSelectedSource(request, callback) {
  console.log("[display-media] handler invoked", {
    securityOrigin: request && request.securityOrigin,
    videoRequested: request && request.videoRequested,
    audioRequested: request && request.audioRequested,
    userGesture: request && request.userGesture
  });

  try {
    const sources = await desktopCapturer.getSources({
      types: ["screen", "window"],
      thumbnailSize: { width: 160, height: 90 }
    });
    monitorInventory = getDisplayInventory(sources);
    updateAnnotationOverlayBounds();
    if (!monitorInventory.some(display =>
      display.displayId === selectedDisplayId && display.available)) {
      const fallback = monitorInventory.find(display =>
        display.primary && display.available
      ) || monitorInventory.find(display =>
        display.type === "screen" && display.available
      ) || monitorInventory.find(display => display.available);
      selectedDisplayId = fallback ? fallback.displayId : null;
    }
    const selectedDisplay = monitorInventory.find(display =>
      display.displayId === selectedDisplayId && display.available
    );
    const source = selectedDisplay &&
      sources.find(item => item.id === selectedDisplay.sourceId);
    if (!source) {
      throw new Error("No available capture source matches the selected assignment.");
    }
    console.log("[display-media] returning source", {
      sourceId: source.id,
      displayId: selectedDisplay.displayId,
      type: selectedDisplay.type,
      name: source.name
    });
    callback({ video: source });
  } catch (error) {
    console.error("[display-media] error", error);
    callback({ video: null });
  } finally {
    scheduleMonitorRefresh();
  }
}

async function queueAgentSession(session) {
  if (!session || !/^[A-Z0-9]{6}$/.test(session.code) ||
      typeof session.token !== "string" || !/^[a-f0-9]{64}$/i.test(session.token)) {
    const error = new Error("The requested Agent session handoff was invalid.");
    error.code = "invalid_session_handoff";
    throw error;
  }
  if ((agentSessionCode && agentSessionCode !== session.code) ||
      (pendingAgentAttach && pendingAgentAttach.code !== session.code)) {
    const error = new Error("The Host Agent is already attached to another session.");
    error.code = "agent_session_busy";
    throw error;
  }

  agentAttachReceivedAt = Date.now();
  clearAgentSessionTimeout();
  agentPhase = "attach_received";
  agentLastError = null;
  backendSocketStatus = "disconnected";
  logAgentDiagnostic("attach_received");
  agentSessionTimeoutTimer = setTimeout(() => {
    agentSessionTimeoutTimer = null;
    if (agentPhase === "ready" || agentPhase === "error") {
      return;
    }
    const code = "timeout";
    const message = "The Host Agent did not complete session startup within 30 seconds.";
    setAgentError(code, message);
    logAgentDiagnostic("session_failed", {
      stage: "startup_timeout",
      code,
      message
    });
  }, AGENT_SESSION_START_TIMEOUT_MS);
  publishAgentDiagnostics();

  const lookupStartedAt = Date.now();
  const sessionUrl = new URL(
    `/api/sessions/${encodeURIComponent(session.code)}`,
    HOST_URL
  ).href;
  logAgentDiagnostic("session_lookup_started", {
    method: "GET",
    url: safeSessionLookupUrl(),
    credentials: "omit"
  });
  agentPhase = "creating_session";
  publishAgentDiagnostics();

  let sessionInfo;
  try {
    const response = await fetch(sessionUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      const error = new Error(
        `Session lookup failed with HTTP ${response.status}.`
      );
      error.name = "BackendResponseError";
      error.statusCode = response.status;
      error.code = response.status === 403 ? "origin_rejected" : "backend_error";
      if (response.status === 404 || response.status === 410) {
        error.message += " The session may have expired or is unavailable on this backend instance.";
      }
      throw error;
    }
    sessionInfo = await response.json();
    if (!sessionInfo || !["valid", "approved"].includes(sessionInfo.status) ||
        !Number.isFinite(sessionInfo.expiresAt)) {
      const error = new Error("The backend returned invalid session details.");
      error.name = "BackendResponseError";
      error.statusCode = response.status;
      error.code = "backend_error";
      throw error;
    }
    logAgentDiagnostic("session_lookup_completed", {
      httpStatus: response.status,
      durationMs: Date.now() - lookupStartedAt
    });
  } catch (cause) {
    const durationMs = Date.now() - lookupStartedAt;
    const timedOut = cause && ["TimeoutError", "AbortError"].includes(cause.name);
    const code = cause && cause.code === "origin_rejected"
      ? "origin_rejected" : timedOut ? "timeout" : "backend_error";
    const httpStatus = Number.isInteger(cause && cause.statusCode)
      ? cause.statusCode : null;
    const errorMessage = safeDiagnosticText(cause && cause.message);
    const errorCause = errorCauseDetails(cause);
    const message = timedOut
      ? "Backend session lookup timed out after 10 seconds."
      : errorMessage;
    const error = new Error(message, { cause });
    error.code = code;
    error.statusCode = httpStatus || (timedOut ? 504 : 502);
    error.stage = "session_lookup";
    error.diagnosticDetails = {
      url: safeSessionLookupUrl(),
      errorName: safeDiagnosticCode(cause && cause.name),
      errorMessage,
      errorCause,
      httpStatus,
      durationMs
    };
    throw error;
  }

  pendingAgentAttach = {
    code: session.code,
    token: session.token,
    agentVersion: HOST_AGENT_VERSION,
    sessionInfo
  };
  logAgentDiagnostic("session_lookup_ready", {
    durationMs: Date.now() - lookupStartedAt
  });
  if (!mainWindow || mainWindow.isDestroyed()) {
    createAgentRenderer();
  }
  const deliver = () => {
    if (!pendingAgentAttach || !mainWindow || mainWindow.isDestroyed()) {
      setAgentError("agent_window_unavailable", "The Host Agent window is unavailable.");
      logAgentDiagnostic("session_failed", {
        stage: "handoff_delivery",
        code: "agent_window_unavailable"
      });
      return;
    }
    mainWindow.webContents.send("bridgex:attach-session", pendingAgentAttach);
    logAgentDiagnostic("agent_handoff_delivered");
    pendingAgentAttach = null;
  };
  if (mainWindow.webContents.isLoading()) {
    mainWindow.webContents.once("did-finish-load", deliver);
  } else {
    deliver();
  }
}

function createAgentRenderer() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    icon: path.join(__dirname, "assets", "bridgex.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    try {
      if (new URL(url).origin !== HOST_ORIGIN) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });
  mainWindow.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      deactivateControl();
    }
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    deactivateControl();
    if (pendingAgentAttach || agentSessionCode) {
      const message = "The Host Agent renderer stopped unexpectedly.";
      setAgentError("renderer_gone", message);
      logAgentDiagnostic("session_failed", {
        stage: "renderer",
        code: "renderer_gone",
        reason: safeDiagnosticText(details && details.reason)
      });
    }
  });
  mainWindow.webContents.on("did-fail-load", (
    _event, errorCode, errorDescription, _validatedURL, isMainFrame
  ) => {
    if (!isMainFrame || !pendingAgentAttach && !agentSessionCode) {
      return;
    }
    const message = `The Host Agent website could not load (${errorDescription || errorCode}).`;
    setAgentError("renderer_load_failed", message);
    logAgentDiagnostic("session_failed", {
      stage: "renderer_load",
      code: "renderer_load_failed",
      errorCode
    });
  });
  mainWindow.on("blur", () => {
    enqueueInput(releasePressedKeys);
  });
  mainWindow.on("close", event => {
    if (!app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on("closed", () => {
    deactivateControl();
    mainWindow = null;
  });
  mainWindow.webContents.on("did-finish-load", () => {
    mainWindow.webContents.send("bridgex:view-only", viewOnly);
    mainWindow.webContents.send("bridgex:credential-protection-status",
      credentialProtection ? credentialProtection.status : "starting");
    if (credentialProtection) {
      credentialProtection.publishRegions();
    }
  });
  mainWindow.loadURL(HOST_URL).catch(error => {
    setAgentError("website_load_failed", "The Host Agent website could not be loaded.");
    logDiagnostic("website_load_failed", {
      backendUrl: HOST_URL,
      reason: error.name || "load_error",
      message: String(error.message || "unknown error").slice(0, 200)
    });
  });
}

function showAgentIntroWindow() {
  if (!introWindow || introWindow.isDestroyed()) {
    introWindow = new BrowserWindow({
      width: 620,
      height: 820,
      resizable: true,
      autoHideMenuBar: true,
      title: "BridgeX Host Agent",
      icon: path.join(__dirname, "assets", "bridgex.ico"),
      webPreferences: {
        preload: path.join(__dirname, "agent-intro-preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });
    introWindow.setMenu(null);
    introWindow.on("close", event => {
      if (!app.isQuitting) {
        event.preventDefault();
        introWindow.hide();
      }
    });
    introWindow.on("closed", () => {
      introWindow = null;
    });
    introWindow.webContents.on("did-finish-load", publishAgentDiagnostics);
    introWindow.loadFile(path.join(__dirname, "agent-intro.html"), {
      query: {
        backendUrl: HOST_URL,
        logPath: diagnosticsLogPath()
      }
    }).catch(error => {
      console.error("Could not load the Host Agent introduction:", error);
    });
  }
  if (introWindow.isMinimized()) {
    introWindow.restore();
  }
  introWindow.show();
  introWindow.focus();
}

function nextBackendRetryDelay() {
  const delay = BACKEND_RETRY_DELAYS_MS[
    Math.min(backendRetryIndex, BACKEND_RETRY_DELAYS_MS.length - 1)
  ];
  backendRetryIndex += 1;
  return delay;
}

function scheduleBackendReachabilityCheck(delay, reason) {
  clearTimeout(backendCheckTimer);
  logDiagnostic("backend_retry_scheduled", {
    retryInMs: delay,
    reason,
    backendUrl: HOST_URL
  });
  backendCheckTimer = setTimeout(() => {
    backendCheckTimer = null;
    checkBackendReachability();
  }, delay);
}

async function checkBackendReachability() {
  if (backendCheckInProgress || app.isQuitting) {
    return;
  }
  backendCheckInProgress = true;
  const attempt = ++backendConnectionAttempt;
  let nextStatus = "disconnected";
  let retryDelay = BACKEND_HEALTH_CHECK_INTERVAL_MS;
  let retryReason = "healthy_check";
  logDiagnostic("backend_connection_attempt", {
    attempt,
    backendUrl: HOST_URL
  });
  try {
    const response = await fetch(new URL("/api/health", HOST_URL), {
      cache: "no-store",
      signal: AbortSignal.timeout(2500)
    });
    if (!response.ok) {
      retryDelay = nextBackendRetryDelay();
      retryReason = `http_${response.status}`;
      logDiagnostic("backend_connection_failed", {
        attempt,
        reason: retryReason,
        httpStatus: response.status,
        backendUrl: HOST_URL
      });
    } else {
      const body = await response.json();
      if (body && body.status === "ok") {
        nextStatus = "connected";
        backendRetryIndex = 0;
        logDiagnostic("backend_connection_succeeded", {
          attempt,
          httpStatus: response.status,
          backendUrl: HOST_URL
        });
      } else {
        retryDelay = nextBackendRetryDelay();
        retryReason = "unexpected_health_response";
        logDiagnostic("backend_connection_failed", {
          attempt,
          reason: retryReason,
          httpStatus: response.status,
          backendUrl: HOST_URL
        });
      }
    }
  } catch (error) {
    retryDelay = nextBackendRetryDelay();
    retryReason = error.name || "request_error";
    logDiagnostic("backend_connection_failed", {
      attempt,
      reason: retryReason,
      backendUrl: HOST_URL,
      errorCode: error.code || null,
      message: String(error.message || "unknown error").slice(0, 200)
    });
  } finally {
    backendStatus = nextStatus;
    updateTray();
    publishAgentDiagnostics();
    backendCheckInProgress = false;
    scheduleBackendReachabilityCheck(retryDelay, retryReason);
  }
}

function handleAgentProtocolUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== `${HOST_AGENT_PROTOCOL}:` ||
        !["open", "background"].includes(url.hostname) ||
        !["", "/"].includes(url.pathname) ||
        [...url.searchParams.keys()].length > 0) {
      console.warn("[Host Agent launch] Rejected unsupported protocol request.");
      return;
    }
    console.info(`[Host Agent launch] Accepted ${url.hostname} launch request.`);
    if (url.hostname === "open") {
      showAgentIntroWindow();
    }
  } catch {
    return;
  }
}

if (hasSingleInstanceLock) {
  app.on("second-instance", (_event, commandLine) => {
    const protocolUrl = commandLine.find(argument =>
      argument.startsWith(`${HOST_AGENT_PROTOCOL}:`)
    );
    if (protocolUrl) {
      handleAgentProtocolUrl(protocolUrl);
    } else {
      showAgentIntroWindow();
    }
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    handleAgentProtocolUrl(url);
  });
}

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) {
    return;
  }
  app.setName("BridgeX Host Agent");
  app.setAppUserModelId("com.bridgex.hostagent");
  logDiagnostic("agent_started", {
    version: HOST_AGENT_VERSION,
    backendUrl: HOST_URL,
    websiteOrigins: HOST_AGENT_ALLOWED_ORIGINS,
    diagnosticsLogPath: diagnosticsLogPath()
  });
  agentStatusServer.on("error", error => {
    logDiagnostic("local_status_server_failed", {
      address: "127.0.0.1",
      port: HOST_AGENT_STATUS_PORT,
      reason: error.code || error.name || "listen_error"
    });
    console.error("[Host Agent status] Could not start local status service.", {
      address: "127.0.0.1",
      port: HOST_AGENT_STATUS_PORT,
      code: error.code || error.name
    });
  });
  agentStatusServer.listen(HOST_AGENT_STATUS_PORT, "127.0.0.1", () => {
    logDiagnostic("local_status_server_started", {
      address: "127.0.0.1",
      port: HOST_AGENT_STATUS_PORT
    });
    console.info(`[Host Agent status] Listening on http://127.0.0.1:${HOST_AGENT_STATUS_PORT}/health`);
  });
  checkBackendReachability();
  loadLocalState();
  const cdpPort = process.env.BRIDGEX_CDP_PORT === undefined
    ? 9222 : Number(process.env.BRIDGEX_CDP_PORT);
  credentialProtection = new CredentialProtection({
    port: cdpPort,
    getDisplays: () => screen.getAllDisplays(),
    onStatus: status =>
      sendCredentialProtectionEvent("bridgex:credential-protection-status", status),
    onRegions: (displayId, regions) =>
      sendCredentialProtectionEvent("bridgex:credential-regions", { displayId, regions })
  });
  credentialProtection.start();
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    const origin = webContents && typeof webContents.getURL === "function" ? webContents.getURL() : "";
    const isBridgeXPermission = (permission === "display-capture" || permission === "media") &&
      isBridgeXOrigin(requestingOrigin) &&
      isBridgeXOrigin(origin);
    console.log("[permission-check]", { permission, requestingOrigin, origin, allowed: isBridgeXPermission });
    return isBridgeXPermission;
  });
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const origin = webContents && typeof webContents.getURL === "function" ? webContents.getURL() : "";
    const isAllowed = (permission === "display-capture" || permission === "media") &&
      isBridgeXOrigin(origin);
    console.log("[permission-request]", { permission, origin, allowed: isAllowed });
    callback(isAllowed);
  });
  session.defaultSession.setDisplayMediaRequestHandler(chooseSelectedSource);
  screen.on("display-added", scheduleMonitorRefresh);
  screen.on("display-removed", scheduleMonitorRefresh);
  screen.on("display-metrics-changed", scheduleMonitorRefresh);
  setInterval(() => {
    refreshMonitorInventory().catch(error => {
      console.error("Could not refresh capture-source inventory:", error);
    });
  }, 5000);
  refreshMonitorInventory().catch(error => {
    console.error("Could not discover available monitors:", error);
  });
  createTray();
  const backgroundProtocolLaunch = process.argv.some(argument =>
    argument.startsWith(`${HOST_AGENT_PROTOCOL}://background/`)
  );
  const startedByUser = process.platform === "win32" &&
    app.getLoginItemSettings().wasOpenedAtLogin;
  const backgroundLaunch = app.commandLine.hasSwitch("background") ||
    process.argv.includes("--background") || backgroundProtocolLaunch || startedByUser;
  createAgentRenderer();
  if (!backgroundLaunch) {
    showAgentIntroWindow();
  }
  const shortcutRegistered = globalShortcut.register(STOP_SHORTCUT, () => {
    requestSessionEnd("global shortcut");
  });
  if (!shortcutRegistered) {
    console.error(`Could not register the stop shortcut: ${STOP_SHORTCUT}`);
  }
  powerMonitor.on("lock-screen", () => requestSessionEnd("computer locked"));
  powerMonitor.on("suspend", () => requestSessionEnd("computer asleep"));
  setInterval(checkSessionWarning, 1000);
  app.on("activate", () => {
    showAgentIntroWindow();
  });
  const protocolUrl = process.argv.find(argument =>
    argument.startsWith(`${HOST_AGENT_PROTOCOL}:`)
  );
  if (protocolUrl) {
    handleAgentProtocolUrl(protocolUrl);
  }
});

app.on("before-quit", () => {
  app.isQuitting = true;
  clearTimeout(backendCheckTimer);
  clearAgentSessionTimeout();
  logDiagnostic("agent_stopping");
  if (credentialProtection) {
    credentialProtection.stop();
  }
  globalShortcut.unregisterAll();
  if (agentStatusServer.listening) {
    agentStatusServer.close(error => {
      if (error) {
        console.error("[Host Agent status] Could not stop local status service:", error);
      }
    });
  }
  if (introWindow && !introWindow.isDestroyed()) {
    introWindow.close();
  }
  deactivateControl();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && !tray) {
    app.quit();
  }
});
