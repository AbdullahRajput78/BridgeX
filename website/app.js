const SESSION_KEY = "bridgex-session";
const AI_CHAT_KEY = "bridgex-ai-chat";
const BACKEND_URL = (window.BRIDGEX_CONFIG && window.BRIDGEX_CONFIG.backendUrl || "")
  .replace(/\/+$/, "");
function backendUrl(path) {
  return new URL(path, BACKEND_URL || window.location.origin).href;
}
const HOST_AGENT_HEALTH_URL = "http://127.0.0.1:43187/health";
const HOST_AGENT_STATUS_URL = "http://127.0.0.1:43187/status";
const HOST_AGENT_ATTACH_URL = "http://127.0.0.1:43187/attach";
const HOST_AGENT_STATUS_API_VERSION = 2;
const HOST_AGENT_APPLICATION_ID = "com.bridgex.hostagent";
const HOST_AGENT_REQUIRED_CAPABILITIES = [
  "screen-capture",
  "remote-input",
  "multi-display",
  "session-handoff"
];
const HOST_AGENT_MINIMUM_VERSION = "1.2.5";
const HOST_AGENT_POLL_INTERVAL_MS = 2500;
const HOST_SESSION_START_TIMEOUT_MS = 30000;
const GUEST_PERMISSION_MODES = [
  { value: "view-only", label: "View Only" },
  { value: "full-control", label: "Full Control" },
  { value: "mouse-only", label: "Mouse Only" },
  { value: "keyboard-only", label: "Keyboard Only" },
  { value: "annotation-only", label: "Annotation Only" }
];
const app = document.querySelector("#app");
const year = document.querySelector("#year");
const themeToggle = document.querySelector("#theme-toggle");
const themeColorMeta = document.querySelector('meta[name="theme-color"]');
const homeNavLink = document.querySelector("#home-nav-link");
let sessionSocket = null;
let sessionSocketRole = null;
let sessionSocketCode = null;
let sessionSocketExpiresAt = null;
let socketClientConnectPending = false;
let peerConnection = null;
const hostPeerConnections = new Map();
const hostAgentPeerStates = new Map();
const hostDisplayStreams = new Map();
const hostCapturePipelines = new Map();
const credentialRegionsByDisplay = new Map();
const pendingDisplayCaptures = new Map();
const pendingScreenAssignments = new Map();
const pendingDisplaySelections = new Map();
const pendingDisplaySelectionRequests = new Set();
const pendingPermissionSelections = new Map();
let displayCaptureQueue = Promise.resolve();
let displayCaptureGeneration = 0;
let remoteScreenStream = null;
let pendingIceCandidates = [];
let pendingRemoteOffer = null;
let rtcDisconnectTimer = null;
let rtcIceServers = null;
let rtcIceTransportPolicy = null;
let rtcConnectionStatus = "Waiting for guest";
let rtcDiagnosticStartedAt = null;
const rtcCandidateTypesSeen = new Set();
const rtcCandidateTypesByConnection = new WeakMap();
const rtcConnectionTimeouts = new Map();
const loggedSelectedCandidatePairs = new WeakSet();
let agentDiagnosticCapture = null;
let agentDiagnosticLoopback = null;
let agentDiagnosticNetworkConnection = null;
let agentDiagnosticNetworkResolve = null;
let agentDiagnosticNetworkTimer = null;
let screenSharingAvailable = false;
let pendingRemoteMove = null;
let remoteMoveFrame = null;
let lastMoveTimingLog = 0;
let nextGuestInputSequence = 1;
let hostViewOnly = false;
let hostSessionPaused = false;
let credentialProtectionStatus = window.bridgeXHost ? "starting" : "unavailable";
let annotationMode = false;
let annotationDrawing = false;
let annotationTool = "draw";
let annotationColor = "#ff3b30";
let remotePointerTimeout = null;
let serverClockOffsetMs = 0;
let quickChatOpen = false;
let quickChatUnread = 0;
let aiChatOpen = false;
let aiChatMinimized = false;
let aiResponsePending = false;
let aiChatGeneration = 0;
const rtcStatsHistory = new Map();
const rtcQualityByConnection = new Map();
let sessionSummaryRequestPending = false;
let fullscreenEscapeTimer = null;
let fullscreenControlsHideTimer = null;
let monitorInventory = null;
let defaultDisplayId = null;
let monitorError = "";
let monitorNotice = "";
let monitorRequestPending = false;
let hostAgentStatus = { state: "checking" };
let hostAgentRelease = null;
let hostAgentReleasePending = false;
let hostAgentCheckPending = false;
let hostAgentPollTimer = null;
let hostAgentInstallConfirmed = false;
let hostAgentPreviouslyConnected = false;
let hostSessionRequested = false;
let hostSessionStarting = false;
let hostSessionStartTimedOut = false;
let hostSessionStartTimer = null;
let hostSessionStartError = "";
let hostAgentLaunchRequested = false;
let hostAgentLaunchTimer = null;
let hostOnboardingVisible = false;
let hostAgentExternalAttached = false;
let hostAgentExternalSession = false;
let hostAgentBridgeMode = false;
let hostAgentBridgeConnected = false;
let hostAgentBridgeToken = null;
let hostAgentBridgeVersion = null;
if (window.bridgeXHost) {
  hostAgentBridgeToken = sessionStorage.getItem("bridgex-agent-token");
  const savedAgentVersion = sessionStorage.getItem("bridgex-agent-version");
  hostAgentBridgeVersion = savedAgentVersion &&
    /^\d+\.\d+\.\d+$/.test(savedAgentVersion) ? savedAgentVersion : null;
  hostAgentBridgeMode = typeof hostAgentBridgeToken === "string" &&
    /^[a-f0-9]{64}$/i.test(hostAgentBridgeToken);
}
const AI_SUGGESTED_QUESTIONS = [
  "How do I keep a remote session secure?",
  "How can I reconnect to a session?",
  "What does each permission allow?"
];

year.textContent = new Date().getFullYear();

function applyTheme(theme) {
  const isDark = theme === "dark";
  document.documentElement.dataset.theme = isDark ? "dark" : "light";
  themeToggle.setAttribute("aria-label", `Switch to ${isDark ? "light" : "dark"} theme`);
  themeToggle.setAttribute("title", `Switch to ${isDark ? "light" : "dark"} theme`);
  themeToggle.setAttribute("aria-pressed", String(isDark));
  if (themeColorMeta) {
    themeColorMeta.content = isDark ? "#000000" : "#F6F8FA";
  }
}

if (themeToggle) {
  applyTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
  themeToggle.addEventListener("click", () => {
    const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    localStorage.setItem("bridgex-theme", nextTheme);
    applyTheme(nextTheme);
  });
}

function readSession() {
  const savedSession = sessionStorage.getItem(SESSION_KEY);
  return savedSession ? JSON.parse(savedSession) : null;
}

function saveSession(session) {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function rtcStatusClass(status) {
  return status === "Connected" || status.startsWith("Sharing ")
    ? "is-connected"
    : status === "Disconnected" || status.startsWith("Could not establish")
      ? "is-ended" : "";
}

function updateRtcStatus(status) {
  if (rtcConnectionStatus !== status) {
    logRtcDiagnostic("status_updated", { status });
  }
  rtcConnectionStatus = status;
  document.querySelectorAll(".rtc-status").forEach(element => {
    element.textContent = status;
    element.classList.remove("is-connected", "is-ended");
    const statusClass = rtcStatusClass(status);
    if (statusClass) {
      element.classList.add(statusClass);
    }
  });
  updateHostAgentState();
}

function updateHostAgentState() {
  if (window.bridgeXHost) {
    const session = readSession();
    const participants = session && Array.isArray(session.participants) ? session.participants : [];
    const connected = [...hostPeerConnections.values()].some(record =>
      record.connection.connectionState === "connected"
    );
    window.bridgeXHost.setSessionState({
      approved: Boolean(session && session.role === "host" &&
        participants.some(participant => participant.status === "approved")),
      pending: Boolean(session && session.role === "host" &&
        participants.some(participant => participant.status === "pending")),
      connected: connected,
      expiresAt: session && session.status === "approved" ? session.expiresAt : null,
      status: session ? session.status : "idle",
      globalViewOnly: hostViewOnly || hostSessionPaused,
      endedBy: session && session.endedBy ? session.endedBy : null,
      code: session && session.role === "host" ? session.code : null,
      agentBridge: hostAgentBridgeMode,
      agentBridgeConnected: hostAgentBridgeMode && hostAgentBridgeConnected &&
        Boolean(sessionSocket && sessionSocket.connected),
      participants: session && session.role === "host"
        ? participants.filter(participant => participant.status === "approved").map(participant => ({
          participantId: participant.participantId,
          status: participant.status,
          permission: participant.permission || "view-only",
          accessPaused: participant.accessPaused === true,
          viewingEnabled: participant.viewingEnabled !== false,
          isController: participant.isController === true,
          sourceControlSupported: participant.sourceControlSupported === true,
          assignedDisplayId: participant.assignedDisplayId || null,
          connected: Boolean(hostPeerConnections.get(participant.participantId) &&
            hostPeerConnections.get(participant.participantId).connection.connectionState === "connected")
        }))
        : []
    });
  }
}

function reportHostAgentDiagnostic(event, details) {
  if (window.bridgeXHost &&
      typeof window.bridgeXHost.reportAgentDiagnostic === "function") {
    window.bridgeXHost.reportAgentDiagnostic(event, details);
  }
}

function logRtcDiagnostic(event, details = {}) {
  const record = {
    elapsedMs: rtcDiagnosticStartedAt === null
      ? null : Math.max(0, Math.round(performance.now() - rtcDiagnosticStartedAt)),
    ...details
  };
  console.info("[WebRTC diagnostics]", event, record);
  reportHostAgentDiagnostic("webrtc_diagnostic", { rtcEvent: event, ...record });
}

function rtcCandidateDetails(candidate, connection = null) {
  const text = typeof candidate === "string" ? candidate : "";
  const candidateType = text.match(/\btyp\s+([a-z0-9]+)/i)?.[1]?.toLowerCase() || "unknown";
  const protocol = text.match(/^candidate:\S+\s+\d+\s+([a-z0-9]+)/i)?.[1]?.toLowerCase() || "unknown";
  if (["host", "srflx", "relay", "prflx"].includes(candidateType)) {
    if (connection) {
      if (!rtcCandidateTypesByConnection.has(connection)) {
        rtcCandidateTypesByConnection.set(connection, new Set());
      }
      rtcCandidateTypesByConnection.get(connection).add(candidateType);
    } else {
      rtcCandidateTypesSeen.add(candidateType);
    }
  }
  return { candidateType, protocol };
}

function safeRtcServerUrls(servers) {
  return servers.flatMap(server => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return urls.filter(url => typeof url === "string").map(url => {
      const match = /^(stuns?|turns?):(?:\/\/)?([^/?#]+)/i.exec(url);
      if (!match) {
        return "invalid";
      }
      const endpoint = match[2].split("@").pop();
      return `${match[1].toLowerCase()}:${endpoint}`;
    });
  }).slice(0, 8);
}

function rtcTimeoutMessage(connection = null) {
  const types = [...(connection
    ? rtcCandidateTypesByConnection.get(connection) || []
    : rtcCandidateTypesSeen)].sort();
  return `Could not establish a direct connection. A TURN relay is probably required. Candidate types seen: ${types.length ? types.join(", ") : "none"}.`;
}

function clearRtcConnectionTimeout(connection) {
  const timer = rtcConnectionTimeouts.get(connection);
  if (timer) {
    clearTimeout(timer);
    rtcConnectionTimeouts.delete(connection);
  }
}

function startRtcConnectionTimeout(connection, role, displayName = "") {
  clearRtcConnectionTimeout(connection);
  const timer = setTimeout(() => {
    rtcConnectionTimeouts.delete(connection);
    if (connection.connectionState === "connected" ||
        connection.iceConnectionState === "connected" ||
        connection.iceConnectionState === "completed") {
      return;
    }
    const message = rtcTimeoutMessage(connection);
    logRtcDiagnostic("connection_timeout", {
      role,
      connectionState: connection.connectionState,
      iceConnectionState: connection.iceConnectionState,
      candidateTypes: [...(rtcCandidateTypesByConnection.get(connection) || [])].sort()
    });
    updateRtcStatus(message);
    if (role === "remote") {
      showScreenMessage(message, true);
    } else {
      reportHostAgentDiagnostic("webrtc_diagnostic", {
        rtcEvent: "connection_timeout",
        status: message,
        displayName
      });
    }
  }, 25000);
  rtcConnectionTimeouts.set(connection, timer);
}

function waitForAgentVisibility(signal) {
  if (!document.hidden || signal.aborted) {
    return Promise.resolve();
  }
  return new Promise(resolve => {
    const check = () => {
      if (!document.hidden || signal.aborted) {
        document.removeEventListener("visibilitychange", check);
        signal.removeEventListener("abort", check);
        resolve();
      }
    };
    document.addEventListener("visibilitychange", check);
    signal.addEventListener("abort", check, { once: true });
    check();
  });
}

function waitForAgentPollDelay(delayMs, signal) {
  return new Promise(resolve => {
    let timer;
    const finish = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    timer = window.setTimeout(finish, delayMs);
    signal.addEventListener("abort", finish, { once: true });
  });
}

function hasMonitorSelectionApi() {
  return Boolean(window.bridgeXHost &&
    typeof window.bridgeXHost.getDisplays === "function" &&
    typeof window.bridgeXHost.selectDisplay === "function");
}

function getHostDisplayInventory() {
  if (hasMonitorSelectionApi() || hostAgentExternalSession) {
    return monitorInventory;
  }
  return {
    selectedDisplayId: "browser-default",
    displays: [{
      displayId: "browser-default",
      name: "Browser capture picker (source chosen when sharing)",
      type: "browser-picker",
      controlSupported: false,
      width: 0,
      height: 0,
      primary: true,
      available: Boolean(navigator.mediaDevices &&
        typeof navigator.mediaDevices.getDisplayMedia === "function")
    }]
  };
}

function getDefaultMonitorId(inventory) {
  const displays = inventory && Array.isArray(inventory.displays)
    ? inventory.displays : [];
  const isAvailableMonitor = display =>
    Boolean(display && (!display.type || display.type === "screen") && display.available);
  return (displays.find(display =>
    isAvailableMonitor(display) && display.primary
  ) || displays.find(display =>
    isAvailableMonitor(display)
  ) || {}).displayId || null;
}

function publishHostDisplayInventory(socket = sessionSocket) {
  const session = readSession();
  const inventory = getHostDisplayInventory();
  if (!session || session.role !== "host" || !socket || !socket.connected ||
      !inventory || !Array.isArray(inventory.displays)) {
    return Promise.resolve(false);
  }
  const displays = inventory.displays.map(display => ({
    displayId: display.displayId,
    name: typeof display.name === "string" && display.name
      ? display.name.slice(0, 100) : "Display",
    type: display.type || "screen",
    controlSupported: display.controlSupported !== false,
    width: Number.isInteger(display.width) ? display.width : 0,
    height: Number.isInteger(display.height) ? display.height : 0,
    available: display.available === true
  }));
  return new Promise((resolve, reject) => {
    socket.timeout(5000).emit("host:display-inventory", {
      displays,
      selectedDisplayId: inventory.selectedDisplayId || defaultDisplayId || null
    }, (error, result) => {
      if (error) {
        reject(new Error("The signaling service did not accept the monitor inventory."));
      } else if (!result || !result.ok) {
        reject(new Error(result && result.status === "invalid_inventory"
          ? "The Host Agent returned an invalid monitor inventory."
          : "The signaling service rejected the monitor inventory."));
      } else {
        resolve(true);
      }
    });
  });
}

function selectHostDisplay(displayId) {
  const selection = displayCaptureQueue.then(() =>
    window.bridgeXHost.selectDisplay(displayId)
  );
  displayCaptureQueue = selection.then(() => undefined, () => undefined);
  return selection;
}

function getHostDisplayOptions(selectedDisplayId) {
  const inventory = getHostDisplayInventory();
  const displays = inventory && Array.isArray(inventory.displays) ? inventory.displays : [];
  return displays.map((display, index) => {
    const name = display.name || `Display ${index + 1}`;
    const dimensions = display.width && display.height
      ? ` — ${display.width} × ${display.height}` : "";
    const typeLabel = display.type === "window" ? "Application window"
      : display.type === "browser-picker" ? "Browser capture picker" : "Monitor";
    const resolution = display.width && display.height ? dimensions : " — resolution unavailable";
    return `<option value="${escapeHtml(display.displayId)}"
      ${display.displayId === selectedDisplayId ? "selected" : ""}
      ${display.available ? "" : "disabled"}>
      ${typeLabel}: ${escapeHtml(name)}${resolution} — ID ${escapeHtml(display.displayId)}
      ${display.available ? "" : " (Unavailable)"}
    </option>`;
  }).join("");
}

function pendingScreenSelection(participant) {
  const participantId = escapeHtml(participant.participantId);
  const selectedDisplayId = pendingDisplaySelections.get(participant.participantId) ||
    defaultDisplayId || "";
  const options = getHostDisplayOptions(selectedDisplayId);
  return `<label class="screen-assignment" for="request-monitor-${participantId}">
      <span>Capture source to share with this guest</span>
      <select class="input" id="request-monitor-${participantId}"
        data-action="select-request-monitor" data-participant-id="${participantId}">
        <option value="" ${selectedDisplayId ? "" : "selected"} disabled>Choose an available source</option>
        ${options}
      </select>
    </label>`;
}

function pendingPermissionSelection(participant) {
  const participantId = escapeHtml(participant.participantId);
  const selectedSourceId = pendingDisplaySelections.get(participant.participantId) ||
    defaultDisplayId;
  const selectedSource = getHostDisplayInventory()?.displays.find(display =>
    display.displayId === selectedSourceId && display.available
  );
  const controlSupported = hasHostInputBridge() && selectedSource?.controlSupported !== false;
  const modes = controlSupported ? GUEST_PERMISSION_MODES : GUEST_PERMISSION_MODES.slice(0, 1);
  const requestedSelection = pendingPermissionSelections.get(participant.participantId) ||
    participant.requestedPermission || "view-only";
  const selectedPermission = modes.some(mode => mode.value === requestedSelection)
    ? requestedSelection : "view-only";
  const options = modes.map(mode =>
    `<option value="${mode.value}" ${selectedPermission === mode.value ? "selected" : ""}>${mode.label}</option>`
  ).join("");
  return `<label class="screen-assignment" for="request-permission-${participantId}">
      <span>Guest requested: ${escapeHtml(permissionLabel(participant.requestedPermission || "view-only"))}</span>
      <select class="input" id="request-permission-${participantId}"
        data-action="select-request-permission" data-participant-id="${participantId}">
        ${options}
      </select>
      ${selectedSource && selectedSource.type === "window"
        ? `<span class="assignment-status">Application-window capture is view-only; native input targeting is not supported.</span>` : ""}
    </label>`;
}

function hasHostInputBridge() {
  if (hostAgentExternalSession) {
    return hostAgentExternalAttached;
  }
  return Boolean(window.bridgeXHost &&
    typeof window.bridgeXHost.setSessionState === "function" &&
    typeof window.bridgeXHost.sendInput === "function");
}

function participantScreenAssignment(participant) {
  if (participant.status !== "approved") {
    return "";
  }
  const inventory = getHostDisplayInventory();
  const displays = inventory && Array.isArray(inventory.displays) ? inventory.displays : [];
  const hasAssignedDisplay = displays.some(display =>
    display.displayId === participant.assignedDisplayId
  );
  const unavailableOption = participant.assignedDisplayId && !hasAssignedDisplay
    ? `<option value="${escapeHtml(participant.assignedDisplayId)}" selected disabled>Unavailable monitor</option>`
    : "";
  const peer = hostPeerConnections.get(participant.participantId);
  const assignmentEnabled = peer && peer.connection.connectionState === "connected";
  const sourceKind = participant.assignedSourceType === "window"
    ? "application window" : participant.assignedSourceType === "browser-picker"
      ? "browser-selected source" : "monitor";
  const assignedSourceName = participant.assignedSourceName ||
    (displays.find(display => display.displayId === participant.assignedDisplayId) || {}).name;
  const status = participant.screenUnavailable
    ? "Assigned capture source disconnected; choose an available source."
    : participant.assignedDisplayId
      ? `Watching ${escapeHtml(assignedSourceName || "assigned source")} (${sourceKind}).`
      : "No capture source is assigned.";
  return `<label class="screen-assignment" for="guest-monitor-${escapeHtml(participant.participantId)}">
      <span>Capture source for this guest</span>
      <select class="input" id="guest-monitor-${escapeHtml(participant.participantId)}"
        data-action="assign-monitor" data-participant-id="${escapeHtml(participant.participantId)}"
        ${assignmentEnabled ? "" : "disabled"}>
        <option value="" ${participant.assignedDisplayId ? "" : "selected"} disabled>Choose a source</option>
        ${unavailableOption}${getHostDisplayOptions(participant.assignedDisplayId)}
      </select>
      <span class="assignment-status" data-assignment-status="${escapeHtml(participant.participantId)}" role="status">${status}</span>
    </label>`;
}

function participantPermissionControl(participant) {
  if (participant.status !== "approved") {
    return "";
  }
  if (!hasHostInputBridge() || participant.sourceControlSupported === false) {
    return `<label class="screen-assignment">
        <span>Guest permission</span>
        <span class="assignment-status" role="status">${participant.sourceControlSupported === false
          ? "This application-window source is view-only; native input targeting is unavailable."
          : "Remote input is unavailable; run the BridgeX Host Agent to enable control."}</span>
      </label>`;
  }
  const selectedPermission = participant.permission || "view-only";
  const options = GUEST_PERMISSION_MODES.map(mode =>
    `<option value="${mode.value}" ${selectedPermission === mode.value ? "selected" : ""}>${mode.label}</option>`
  ).join("");
  return `<label class="screen-assignment" for="guest-permission-${escapeHtml(participant.participantId)}">
      <span>Guest permission</span>
      <select class="input" id="guest-permission-${escapeHtml(participant.participantId)}"
        data-action="set-permission" data-participant-id="${escapeHtml(participant.participantId)}">
        ${options}
      </select>
      <span class="assignment-status" data-permission-status="${escapeHtml(participant.participantId)}" role="status">${escapeHtml(selectedPermission.replace("-", " "))}</span>
    </label>`;
}

function participantControlActions(participant) {
  if (participant.status !== "approved") {
    return "";
  }
  const request = participant.controlRequest
    ? `<p class="form-error" role="status">Control request pending</p>
      <button class="button button-primary button-small" type="button"
        data-action="approve-control-request" data-participant-id="${escapeHtml(participant.participantId)}">Approve control</button>
      <button class="button button-secondary button-small" type="button"
        data-action="reject-control-request" data-participant-id="${escapeHtml(participant.participantId)}">Reject</button>`
    : "";
  const canControlSource = participant.sourceControlSupported !== false;
  return `<div class="screen-assignment">
      <span>${participant.isController ? "Controller for this screen"
        : participant.accessPaused ? "Access paused"
          : "Viewer"}</span>
      ${canControlSource ? request : ""}
      ${participant.accessPaused
        ? `<button class="button button-primary button-small" type="button"
            data-action="resume-access" data-participant-id="${escapeHtml(participant.participantId)}">Resume access</button>`
        : `<button class="button button-secondary button-small" type="button"
            data-action="pause-access" data-participant-id="${escapeHtml(participant.participantId)}">Pause access</button>`}
      <button class="button button-secondary button-small" type="button"
        data-action="toggle-viewing" data-enabled="${participant.viewingEnabled === false ? "true" : "false"}"
        data-participant-id="${escapeHtml(participant.participantId)}">
        ${participant.viewingEnabled === false ? "Enable viewing" : "Stop viewing"}
      </button>
      ${participant.isController
        ? `<button class="button button-danger button-small" type="button"
            data-action="revoke-control" data-participant-id="${escapeHtml(participant.participantId)}">Revoke control</button>`
        : canControlSource ? `<button class="button button-primary button-small" type="button"
            data-action="transfer-control" data-participant-id="${escapeHtml(participant.participantId)}">Transfer control</button>` : ""}
      <button class="button button-danger button-small" type="button"
        data-action="terminate-access" data-participant-id="${escapeHtml(participant.participantId)}">Terminate access</button>
    </div>`;
}

function monitorStatus() {
  if (!hasMonitorSelectionApi() || (!monitorError && !monitorNotice)) {
    return "";
  }
  return `<section class="monitor-picker" aria-label="Monitor status">
      <h3>Monitor status</h3>
      ${monitorNotice ? `<p class="panel-copy" role="status">${escapeHtml(monitorNotice)}</p>` : ""}
      ${monitorError ? `<p class="form-error" role="alert">${escapeHtml(monitorError)}</p>
        <button class="button button-quiet button-small" type="button" data-action="refresh-monitors">Refresh monitors</button>` : ""}
    </section>`;
}

function updateMonitorInventory(inventory) {
  if (!inventory || !Array.isArray(inventory.displays)) {
    monitorError = "The Host Agent returned an invalid monitor inventory.";
  } else {
    const previousInventory = monitorInventory;
    const previousIds = new Set((previousInventory && previousInventory.displays || [])
      .map(display => display.displayId));
    const currentIds = new Set(inventory.displays.map(display => display.displayId));
    const removed = previousInventory && previousInventory.displays.filter(display =>
      !currentIds.has(display.displayId)
    );
    const added = previousInventory && inventory.displays.filter(display =>
      !previousIds.has(display.displayId) && display.available
    );
    const becameUnavailable = previousInventory && previousInventory.displays.filter(display =>
      display.available && inventory.displays.some(next =>
        next.displayId === display.displayId && !next.available
      )
    );
    const disconnectedDisplays = [
      ...(removed || []),
      ...(becameUnavailable || [])
    ].filter(display => display.available);
    const defaultWasDisconnected = disconnectedDisplays.some(display =>
      display.displayId === defaultDisplayId
    );
    if (defaultWasDisconnected) {
      const fallback = getDefaultMonitorId(inventory);
      monitorNotice = `Default monitor disconnected; switched to ${fallback
        ? inventory.displays.find(display => display.displayId === fallback).name
        : "no available monitor was found"}.`;
    } else if (added && added.length) {
      monitorNotice = `${added[0].name} connected and is available to share.`;
    } else if (removed && removed.length) {
      monitorNotice = `${removed[0].name} disconnected.`;
    }
    monitorInventory = inventory;
    for (const display of disconnectedDisplays) {
      for (const record of hostPeerConnections.values()) {
        if (record.displayId === display.displayId && record.videoSender) {
          record.videoSender.replaceTrack(null).catch(error => {
            console.error("[WebRTC] could not pause unavailable monitor:", error);
          });
        }
      }
      stopCredentialCapture(display.displayId);
    }
    if (!defaultDisplayId || !inventory.displays.some(display =>
      display.displayId === defaultDisplayId && display.available &&
      (!display.type || display.type === "screen"))) {
      defaultDisplayId = getDefaultMonitorId(inventory);
    }
    monitorError = "";
    publishHostDisplayInventory().catch(error => {
      setFormError("session", error.message);
    });
  }
  const session = readSession();
  if (session && session.role === "host" && currentRoute().page === "/create") {
    render();
  }
}

function loadMonitorInventory(forceRefresh = false) {
  if (forceRefresh) {
    monitorInventory = null;
    monitorError = "";
    monitorNotice = "";
  }
  if (!hasMonitorSelectionApi() || monitorRequestPending || monitorInventory) {
    return;
  }
  monitorRequestPending = true;
  window.bridgeXHost.getDisplays().then(updateMonitorInventory).catch(error => {
    monitorError = `Could not detect monitors: ${error.message}`;
    const session = readSession();
    if (session && session.role === "host" && currentRoute().page === "/create") {
      render();
    }
  }).finally(() => {
    monitorRequestPending = false;
  });
}

function cleanupPeerConnection() {
  displayCaptureGeneration += 1;
  annotationMode = false;
  annotationDrawing = false;
  clearTimeout(rtcDisconnectTimer);
  rtcDisconnectTimer = null;
  if (peerConnection) {
    const connection = peerConnection;
    peerConnection = null;
    clearRtcConnectionTimeout(connection);
    updateHostAgentState();
    connection.onicecandidate = null;
    connection.ontrack = null;
    connection.onconnectionstatechange = null;
    connection.close();
  }

  for (const participantId of hostPeerConnections.keys()) {
    closeHostPeerConnection(participantId);
  }

  const activeDisplayIds = new Set([
    ...hostDisplayStreams.keys(),
    ...hostCapturePipelines.keys()
  ]);
  for (const displayId of activeDisplayIds) {
    stopCredentialCapture(displayId);
  }
  hostDisplayStreams.clear();
  hostCapturePipelines.clear();
  credentialRegionsByDisplay.clear();
  pendingDisplayCaptures.clear();
  pendingScreenAssignments.clear();

  if (remoteScreenStream) {
    remoteScreenStream.getTracks().forEach(track => track.stop());
  }
  remoteScreenStream = null;
  pendingIceCandidates = [];
  pendingRemoteOffer = null;
  rtcIceServers = null;
  rtcIceTransportPolicy = null;
  const video = document.querySelector("#remote-screen");
  if (video) {
    video.srcObject = null;
  }
}

function attachRemoteVideo() {
  const video = document.querySelector("#remote-screen");
  if (video && remoteScreenStream) {
    bindRemoteInput(video);
    bindFullscreenHandle();
    video.onloadedmetadata = () => {
      console.log("[WebRTC] remote video dimensions", video.videoWidth, video.videoHeight);
      resizeAnnotationCanvas(video);
      video.play().catch(error => {
        console.log("[WebRTC] remote video playback failed", error);
        showScreenMessage("Click the video to start the shared screen.");
      });
    };
    video.onresize = () => {
      console.log("[WebRTC] remote video dimensions", video.videoWidth, video.videoHeight);
      resizeAnnotationCanvas(video);
    };
    video.onplaying = () => {
      logRtcDiagnostic("video_playing", {
        muted: video.muted,
        readyState: video.readyState,
        width: video.videoWidth,
        height: video.videoHeight
      });
      const message = document.querySelector("#screen-message");
      if (message) {
        message.hidden = true;
      }
    };
    video.onclick = () => {
      video.play().catch(error => {
        console.log("[WebRTC] remote video playback failed", error);
        showScreenMessage("The shared screen could not be played.");
      });
    };
    if (video.srcObject !== remoteScreenStream) {
      video.srcObject = remoteScreenStream;
      logRtcDiagnostic("video_src_object_set", {
        trackCount: remoteScreenStream.getTracks().length,
        muted: video.muted,
        autoplay: video.autoplay
      });
    }
    console.log("[WebRTC] remote video dimensions", video.videoWidth, video.videoHeight);
    video.play().catch(error => {
      console.log("[WebRTC] remote video playback failed", error);
      logRtcDiagnostic("video_play_error", {
        errorName: error.name,
        message: error.message
      });
      showScreenMessage("Click the video to start the shared screen.");
    });
  }
}

function permissionAllowsInput(permission, inputType) {
  if (inputType === "releaseAll") {
    return GUEST_PERMISSION_MODES.some(mode => mode.value === permission);
  }
  if (permission === "full-control") {
    return ["mouse", "keyboard", "annotation"].includes(inputType);
  }
  return (permission === "mouse-only" && inputType === "mouse") ||
    (permission === "keyboard-only" && inputType === "keyboard") ||
    (permission === "annotation-only" && inputType === "annotation");
}

function inputPermissionCategory(inputType) {
  if (["move", "click", "doubleClick", "scroll"].includes(inputType)) {
    return "mouse";
  }
  if (inputType === "key") {
    return "keyboard";
  }
  return inputType;
}

function isRemoteInputAvailable(inputType) {
  const session = readSession();
  return Boolean(session && session.role === "remote" && session.status === "approved" &&
    session.viewingEnabled !== false && !session.globalViewOnly && !session.sessionPaused &&
    !session.accessPaused &&
    session.isController === true &&
    session.assignedDisplayId &&
    sessionSocket && sessionSocket.connected &&
    peerConnection && peerConnection.connectionState === "connected" &&
    permissionAllowsInput(session.permission || "view-only", inputType));
}

function sendRemoteInput(input) {
  const session = readSession();
  const capability = inputPermissionCategory(input.type);
  if (!session || !session.participantId || !sessionSocket ||
      !isRemoteInputAvailable(capability)) {
    return false;
  }
  try {
    const sequence = Math.max(nextGuestInputSequence, session.nextInputSequence || 1);
    nextGuestInputSequence = sequence + 1;
    saveSession({ ...session, nextInputSequence: nextGuestInputSequence });
    const packet = { ...input, sentAt: Date.now() };
    if (input.type === "annotation") {
      packet.displayId = session.assignedDisplayId;
      renderLocalAnnotation(packet);
    }
    sessionSocket.emit("guest:input", {
      participantId: session.participantId,
      participantToken: session.participantToken,
      sequence,
      input: packet
    }, result => {
      if (!result || !result.ok) {
        console.warn("[input] the service rejected a guest input event",
          result && result.status);
        const status = document.querySelector("#remote-control-status");
        if (status) {
          status.textContent = `Input delivery failed: ${result && result.status || "no_ack"}`;
        }
      }
    });
    if (input.type === "move" && Date.now() - lastMoveTimingLog >= 1000) {
      lastMoveTimingLog = Date.now();
      console.log("[input-timing] guest queued latest mouse position");
    }
    return true;
  } catch (error) {
    console.error("[input] could not send remote input", error);
    return false;
  }
}

function sendRemoteAnnotation(input) {
  const session = readSession();
  if (!session || session.role !== "remote" ||
      session.annotationsEnabled === false ||
      !sessionSocket || !isRemoteInputAvailable("annotation")) {
    return false;
  }
  const packet = {
    ...input,
    displayId: session.assignedDisplayId,
    style: input.style || annotationTool
  };
  if (packet.action !== "clear") {
    packet.color = packet.color || annotationColor;
    packet.width = packet.width || (packet.style === "highlight" ? 24 : 4);
  }
  renderLocalAnnotation(packet);
  sessionSocket.emit("session:annotation", {
    participantToken: session.participantToken,
    input: packet
  }, result => {
    if (!result || !result.ok) {
      console.warn("[annotation] the service rejected an annotation", result && result.status);
      setFormError("session", "Annotation delivery failed. Check the host's annotation permission.");
    }
  });
  return true;
}

function queueRemoteMove(position) {
  pendingRemoteMove = position;
  if (remoteMoveFrame !== null) {
    return;
  }
  remoteMoveFrame = requestAnimationFrame(() => {
    remoteMoveFrame = null;
    const latestPosition = pendingRemoteMove;
    pendingRemoteMove = null;
    if (latestPosition) {
      sendRemoteInput({ type: "move", ...latestPosition });
    }
  });
}

function positionOnSharedScreen(video, clientX, clientY) {
  if (!video.videoWidth || !video.videoHeight) {
    return null;
  }
  const rect = video.getBoundingClientRect();
  if (!rect.width || !rect.height) {
    return null;
  }
  const sourceRatio = video.videoWidth / video.videoHeight;
  const areaRatio = rect.width / rect.height;
  const imageWidth = sourceRatio > areaRatio ? rect.width : rect.height * sourceRatio;
  const imageHeight = sourceRatio > areaRatio ? rect.width / sourceRatio : rect.height;
  const left = rect.left + (rect.width - imageWidth) / 2;
  const top = rect.top + (rect.height - imageHeight) / 2;
  const x = (clientX - left) / imageWidth;
  const y = (clientY - top) / imageHeight;
  if (x < 0 || x > 1 || y < 0 || y > 1) {
    return null;
  }
  return { x, y };
}

function remoteKeyName(event) {
  return event.code || null;
}

function updateFullscreenHandle() {
  const target = document.querySelector("#fullscreen-screen");
  if (!target) {
    return;
  }
  const isFullscreen = document.fullscreenElement === target;
  target.classList.toggle("is-fullscreen", isFullscreen);
  const bar = document.querySelector("#fullscreen-controls");
  if (!isFullscreen) {
    target.classList.remove("fullscreen-controls-open");
    if (bar) {
      bar.setAttribute("aria-hidden", "true");
    }
    if (navigator.keyboard && navigator.keyboard.unlock) {
      navigator.keyboard.unlock();
    }
    return;
  }
  if (navigator.keyboard && navigator.keyboard.lock) {
    navigator.keyboard.lock().catch(error => {
      console.warn("[WebRTC] keyboard lock is unavailable:", error);
    });
  }
  if (bar) {
    bar.setAttribute("aria-hidden", "false");
  }
}

function bindFullscreenHandle() {
  const target = document.querySelector("#fullscreen-screen");
  if (!target || target.dataset.fullscreenBound === "true") {
    return;
  }
  target.dataset.fullscreenBound = "true";
  target.addEventListener("pointermove", event => {
    if (document.fullscreenElement !== target) {
      return;
    }
    clearTimeout(fullscreenControlsHideTimer);
    if (event.clientY <= 54) {
      target.classList.add("fullscreen-controls-open");
      fullscreenControlsHideTimer = setTimeout(() => {
        target.classList.remove("fullscreen-controls-open");
      }, 1200);
    } else {
      target.classList.remove("fullscreen-controls-open");
    }
  });
}

function bindRemoteInput(video) {
  if (video.dataset.inputBound === "true") {
    return;
  }
  video.dataset.inputBound = "true";
  video.tabIndex = 0;
  const fullscreenTarget = document.querySelector("#fullscreen-screen");
  if (fullscreenTarget) {
    fullscreenTarget.addEventListener("contextmenu", event => event.preventDefault());
    fullscreenTarget.addEventListener("dragstart", event => event.preventDefault());
  }

  video.addEventListener("pointermove", event => {
    const position = positionOnSharedScreen(video, event.clientX, event.clientY);
    if (!position) {
      return;
    }
    if (annotationDrawing && isRemoteInputAvailable("annotation")) {
      sendRemoteAnnotation({
        type: "annotation",
        action: "move",
        ...position
      });
    } else if (annotationMode && annotationTool === "pointer" &&
        isRemoteInputAvailable("annotation")) {
      sendRemoteAnnotation({
        type: "annotation",
        action: "move",
        style: "pointer",
        ...position
      });
    } else if (!annotationMode && isRemoteInputAvailable("mouse")) {
      queueRemoteMove(position);
    }
  });
  video.addEventListener("pointerdown", event => {
    const session = readSession();
    const canAnnotate = session &&
      session.annotationsEnabled !== false &&
      permissionAllowsInput(session.permission || "view-only", "annotation") &&
      (session.permission === "annotation-only" || annotationMode);
    if (canAnnotate) {
      const position = positionOnSharedScreen(video, event.clientX, event.clientY);
      if (position) {
        event.preventDefault();
        annotationDrawing = true;
        video.setPointerCapture(event.pointerId);
        sendRemoteAnnotation({
          type: "annotation",
          action: "start",
          ...position
        });
      }
    } else {
      const canControlMouse = isRemoteInputAvailable("mouse");
      if (canControlMouse || isRemoteInputAvailable("keyboard")) {
        video.focus();
      }
      if (canControlMouse && event.button === 0) {
        const position = positionOnSharedScreen(video, event.clientX, event.clientY);
        if (position) {
          sendRemoteInput({ type: "click", button: "left", ...position });
        }
      }
    }
  });
  const endAnnotation = event => {
    if (!annotationDrawing) {
      return;
    }
    annotationDrawing = false;
    const position = positionOnSharedScreen(video, event.clientX, event.clientY);
    if (position && isRemoteInputAvailable("annotation")) {
      sendRemoteAnnotation({
        type: "annotation",
        action: "end",
        ...position
      });
    }
  };
  video.addEventListener("pointerup", endAnnotation);
  video.addEventListener("pointercancel", endAnnotation);

  video.addEventListener("contextmenu", event => {
    event.preventDefault();
    const position = positionOnSharedScreen(video, event.clientX, event.clientY);
    if (position && isRemoteInputAvailable("mouse") && !annotationMode) {
      sendRemoteInput({ type: "click", button: "right", ...position });
    }
  });

  video.addEventListener("wheel", event => {
    const position = positionOnSharedScreen(video, event.clientX, event.clientY);
    if (position && isRemoteInputAvailable("mouse") && !annotationMode) {
      event.preventDefault();
      sendRemoteInput({ type: "scroll", delta: event.deltaY, ...position });
    }
  }, { passive: false });

  video.addEventListener("keydown", event => {
    if (event.code === "Escape" && document.fullscreenElement === fullscreenTarget) {
      event.preventDefault();
      clearTimeout(fullscreenEscapeTimer);
      fullscreenEscapeTimer = setTimeout(() => {
        if (document.fullscreenElement === fullscreenTarget) {
          document.exitFullscreen().catch(error =>
            console.warn("[WebRTC] could not exit fullscreen:", error)
          );
        }
      }, 1800);
      return;
    }
    if (!isRemoteInputAvailable("keyboard")) {
      return;
    }
    const position = remoteKeyName(event);
    if (position) {
      event.preventDefault();
      if (!event.repeat) {
        sendRemoteInput({ type: "key", code: position, action: "down" });
      }
    }
  });

  video.addEventListener("keyup", event => {
    if (event.code === "Escape") {
      clearTimeout(fullscreenEscapeTimer);
      fullscreenEscapeTimer = null;
      return;
    }
    const key = remoteKeyName(event);
    if (key && isRemoteInputAvailable("keyboard")) {
      event.preventDefault();
      sendRemoteInput({ type: "key", code: key, action: "up" });
    }
  });
}

function renderLocalAnnotation(input) {
  const video = document.querySelector("#remote-screen");
  const canvas = document.querySelector("#remote-annotations");
  if (!video || !canvas || !video.videoWidth || !video.videoHeight) {
    return;
  }
  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    resizeAnnotationCanvas(video);
  }
  const context = canvas.getContext("2d");
  if (input.action === "clear") {
    context.clearRect(0, 0, canvas.width, canvas.height);
    clearTimeout(remotePointerTimeout);
    const pointerCanvas = document.querySelector("#remote-pointer");
    if (pointerCanvas) {
      pointerCanvas.getContext("2d").clearRect(0, 0, pointerCanvas.width, pointerCanvas.height);
    }
    return;
  }
  if (input.style === "pointer") {
    const pointerCanvas = document.querySelector("#remote-pointer");
    if (!pointerCanvas) {
      return;
    }
    if (pointerCanvas.width !== video.videoWidth || pointerCanvas.height !== video.videoHeight) {
      pointerCanvas.width = video.videoWidth;
      pointerCanvas.height = video.videoHeight;
    }
    const pointerContext = pointerCanvas.getContext("2d");
    pointerContext.clearRect(0, 0, pointerCanvas.width, pointerCanvas.height);
    pointerContext.beginPath();
    pointerContext.arc(input.x * pointerCanvas.width, input.y * pointerCanvas.height,
      Math.max(6, input.width || 8), 0, Math.PI * 2);
    pointerContext.fillStyle = input.color || annotationColor;
    pointerContext.globalAlpha = 0.8;
    pointerContext.fill();
    pointerContext.globalAlpha = 1;
    clearTimeout(remotePointerTimeout);
    remotePointerTimeout = setTimeout(() => {
      pointerContext.clearRect(0, 0, pointerCanvas.width, pointerCanvas.height);
    }, 900);
    return;
  }
  const x = input.x * canvas.width;
  const y = input.y * canvas.height;
  context.strokeStyle = input.color || annotationColor;
  context.lineWidth = input.style === "highlight" ? Math.max(input.width || 24, 24) : input.width || 4;
  context.globalAlpha = input.style === "highlight" ? 0.32 : 1;
  context.lineCap = "round";
  context.lineJoin = "round";
  if (input.action === "start") {
    context.beginPath();
    context.moveTo(x, y);
  } else if (input.action === "move") {
    context.lineTo(x, y);
    context.stroke();
  } else if (input.action === "end") {
    context.lineTo(x, y);
    context.stroke();
  }
  context.globalAlpha = 1;
}

function clearLocalAnnotations() {
  for (const canvas of [
    document.querySelector("#remote-annotations"),
    document.querySelector("#remote-pointer")
  ]) {
    if (canvas) {
      canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    }
  }
  clearTimeout(remotePointerTimeout);
}

function resizeAnnotationCanvas(video) {
  const canvases = [
    document.querySelector("#remote-annotations"),
    document.querySelector("#remote-pointer")
  ].filter(Boolean);
  if (!canvases.length || !video.videoWidth || !video.videoHeight) {
    return;
  }
  const rect = video.getBoundingClientRect();
  const sourceRatio = video.videoWidth / video.videoHeight;
  const areaRatio = rect.width / rect.height;
  const imageWidth = sourceRatio > areaRatio ? rect.width : rect.height * sourceRatio;
  const imageHeight = sourceRatio > areaRatio ? rect.width / sourceRatio : rect.height;
  for (const canvas of canvases) {
    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
    }
    const parentRect = canvas.parentElement.getBoundingClientRect();
    if (imageWidth && imageHeight) {
      canvas.style.left = `${rect.left - parentRect.left + (rect.width - imageWidth) / 2}px`;
      canvas.style.top = `${rect.top - parentRect.top + (rect.height - imageHeight) / 2}px`;
      canvas.style.width = `${imageWidth}px`;
      canvas.style.height = `${imageHeight}px`;
    }
  }
}

function showScreenMessage(message, canRetry = false) {
  const element = document.querySelector("#screen-message");
  if (element) {
    element.textContent = message;
    element.hidden = false;
  }
  const retryButton = document.querySelector('[data-action="retry-webrtc"]');
  if (retryButton) {
    retryButton.hidden = !canRetry;
  }
}

function handleRemoteTrack(track, role) {
  if (role !== "remote" || track.kind !== "video") {
    return;
  }

  bindFullscreenHandle();
  if (!remoteScreenStream) {
    remoteScreenStream = new MediaStream();
  }
  if (!remoteScreenStream.getTracks().some(existingTrack => existingTrack.id === track.id)) {
    remoteScreenStream.addTrack(track);
  }
  logRtcDiagnostic("remote_track_received", {
    role,
    kind: track.kind,
    readyState: track.readyState
  });
  track.addEventListener("unmute", attachRemoteVideo, { once: true });
  attachRemoteVideo();
}

function sendSocketSignal(socket, eventName, payload) {
  console.log("[WebRTC]", sessionSocketRole, "signaling sent", eventName);
  const session = readSession();
  const signalPayload = eventName.startsWith("rtc:") && sessionSocketRole === "remote" &&
      session && session.participantId
    ? {
      ...payload,
      participantId: payload.participantId || session.participantId,
      displayId: payload.displayId || session.assignedDisplayId
    }
    : payload;
  return new Promise((resolve, reject) => {
    socket.timeout(5000).emit(eventName, signalPayload, (error, result) => {
      if (error) {
        reject(new Error("The signaling service did not respond."));
      } else if (!result || !result.ok) {
        reject(new Error(result && result.status === "not_authorized"
          ? "This session is not authorized to exchange screen-sharing signals."
          : "The signaling service rejected the screen-sharing message."));
      } else {
        resolve(result);
      }
    });
  });
}

async function logSelectedCandidatePair(connection, role) {
  if (loggedSelectedCandidatePairs.has(connection)) {
    return;
  }
  try {
    const stats = await connection.getStats();
    const pair = [...stats.values()].find(stat =>
      stat.type === "candidate-pair" &&
      (stat.selected === true || stat.nominated === true && stat.state === "succeeded")
    );
    if (!pair) {
      logRtcDiagnostic("selected_candidate_pair_unavailable", { role });
      return;
    }
    loggedSelectedCandidatePairs.add(connection);
    const local = stats.get(pair.localCandidateId);
    const remote = stats.get(pair.remoteCandidateId);
    logRtcDiagnostic("selected_candidate_pair", {
      role,
      localType: local && local.candidateType || "unknown",
      localProtocol: local && local.protocol || "unknown",
      remoteType: remote && remote.candidateType || "unknown",
      remoteProtocol: remote && remote.protocol || "unknown"
    });
  } catch (error) {
    logRtcDiagnostic("selected_candidate_pair_error", {
      role,
      errorName: error.name,
      message: error.message
    });
  }
}

function createPeerConnection(role) {
  if (peerConnection) {
    return peerConnection;
  }
  if (!Array.isArray(rtcIceServers) || rtcIceServers.length === 0 ||
      !["all", "relay"].includes(rtcIceTransportPolicy)) {
    throw new Error("The backend did not provide a valid WebRTC configuration.");
  }

  const connection = new RTCPeerConnection({
    iceServers: rtcIceServers,
    iceTransportPolicy: rtcIceTransportPolicy
  });
  peerConnection = connection;
  pendingIceCandidates = [];
  logRtcDiagnostic("peer_connection_created", {
    role,
    serverTypes: [...new Set(rtcIceServers.flatMap(server => {
      const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
      return urls.filter(url => typeof url === "string")
        .map(url => url.split(":")[0].toLowerCase());
    }))],
    serverUrls: safeRtcServerUrls(rtcIceServers),
    iceTransportPolicy: rtcIceTransportPolicy
  });
  updateRtcStatus("Negotiating");

  connection.onicecandidate = event => {
    if (sessionSocketRole !== role || !sessionSocket) {
      return;
    }
    const candidate = event.candidate ? event.candidate.toJSON() : { candidate: null };
    const details = rtcCandidateDetails(candidate.candidate, connection);
    logRtcDiagnostic("ice_candidate_local", {
      role,
      ...details,
      complete: candidate.candidate === null
    });
    sendSocketSignal(sessionSocket, "rtc:ice-candidate", candidate)
      .catch(error => {
        logRtcDiagnostic("ice_candidate_send_error", {
          role,
          message: error.message
        });
        setFormError("session", error.message);
      });
  };

  connection.ontrack = event => {
    if (role === "remote" && event.track.kind === "video") {
      if ("playoutDelayHint" in event.receiver) {
        event.receiver.playoutDelayHint = 0;
      }
      if ("jitterBufferTarget" in event.receiver) {
        event.receiver.jitterBufferTarget = 0;
      }
      console.log("[WebRTC] receiver latency hints", {
        playoutDelayHint: event.receiver.playoutDelayHint,
        jitterBufferTarget: event.receiver.jitterBufferTarget
      });
    }
    console.log("[WebRTC]", role, "ontrack fired", {
      kind: event.track.kind,
      streams: event.streams.length
    });
    handleRemoteTrack(event.track, role);
  };

  connection.oniceconnectionstatechange = () => {
    logRtcDiagnostic("ice_connection_state", {
      role,
      state: connection.iceConnectionState
    });
    if (connection.iceConnectionState === "checking") {
      updateRtcStatus("Connecting (ICE: checking)");
    } else if (connection.iceConnectionState === "connected" ||
        connection.iceConnectionState === "completed") {
      clearRtcConnectionTimeout(connection);
      updateRtcStatus("Connected");
      logSelectedCandidatePair(connection, role);
    } else if (connection.iceConnectionState === "failed") {
      clearRtcConnectionTimeout(connection);
      const message = rtcTimeoutMessage(connection);
      updateRtcStatus(message);
      if (role === "remote") {
        showScreenMessage(message, true);
      }
    }
  };

  connection.onicegatheringstatechange = () => {
    logRtcDiagnostic("ice_gathering_state", {
      role,
      state: connection.iceGatheringState
    });
  };

  connection.onconnectionstatechange = () => {
    logRtcDiagnostic("connection_state", {
      role,
      state: connection.connectionState
    });
    if (peerConnection !== connection) {
      return;
    }
    clearTimeout(rtcDisconnectTimer);
    if (connection.connectionState === "connected") {
      clearRtcConnectionTimeout(connection);
      updateRtcStatus("Connected");
    } else if (connection.connectionState === "failed" || connection.connectionState === "closed") {
      clearRtcConnectionTimeout(connection);
      const message = connection.connectionState === "failed"
        ? rtcTimeoutMessage(connection) : "Disconnected";
      updateRtcStatus(message);
      if (role === "remote") {
        showScreenMessage(message, connection.connectionState === "failed");
      }
    } else if (connection.connectionState === "disconnected") {
      rtcDisconnectTimer = setTimeout(() => {
        if (peerConnection === connection && connection.connectionState === "disconnected") {
          updateRtcStatus("Disconnected");
        }
      }, 5000);
    } else {
      updateRtcStatus("Connecting");
    }
    updateHostAgentState();
    updateQualityDisplay();
  };

  return connection;
}

function replaceRemotePeerConnection() {
  if (peerConnection) {
    const previous = peerConnection;
    clearRtcConnectionTimeout(previous);
    previous.onicecandidate = null;
    previous.ontrack = null;
    previous.onconnectionstatechange = null;
    previous.oniceconnectionstatechange = null;
    previous.onicegatheringstatechange = null;
    previous.close();
    peerConnection = null;
  }
  pendingIceCandidates = [];
  if (remoteScreenStream) {
    remoteScreenStream.getTracks().forEach(track => track.stop());
  }
  remoteScreenStream = new MediaStream();
  const video = document.querySelector("#remote-screen");
  if (video) {
    video.srcObject = remoteScreenStream;
  }
  return createPeerConnection("remote");
}

function updateHostConnectionStatus() {
  const session = readSession();
  const states = [...hostPeerConnections.values()].map(record =>
    record.connection.connectionState
  );
  const externalStates = [...hostAgentPeerStates.values()];
  const peerStates = hostAgentExternalSession ? externalStates : states;
  const connectedParticipant = session && (session.participants || []).find(participant =>
    participant.status === "approved" &&
    (hostAgentExternalSession
      ? hostAgentPeerStates.get(participant.participantId) === "connected"
      : hostPeerConnections.get(participant.participantId)?.connection.connectionState === "connected")
  );
  const connectedDisplay = connectedParticipant && getHostDisplayInventory()?.displays.find(display =>
    display.displayId === connectedParticipant.assignedDisplayId
  );
  const status = connectedParticipant
    ? `Sharing ${connectedDisplay && connectedDisplay.name || "selected display"}`
    : peerStates.includes("connected") ? "Connected"
    : peerStates.some(state => ["new", "connecting"].includes(state))
      ? "Connecting"
      : session && Array.isArray(session.participants) &&
          session.participants.some(participant => participant.status === "pending")
        ? "Waiting for guest"
      : session && Array.isArray(session.participants) &&
          session.participants.some(participant => participant.status === "approved")
        ? "Disconnected"
        : "Waiting for guest";
  updateRtcStatus(status);
  if (session && Array.isArray(session.participants)) {
    for (const participant of session.participants) {
      if (participant.status !== "approved") {
        continue;
      }
      const stateElement = document.querySelector(
        `[data-peer-status="${participant.participantId}"]`
      );
      if (!stateElement) {
        continue;
      }
      const record = hostPeerConnections.get(participant.participantId);
      const connectionState = hostAgentExternalSession
        ? hostAgentPeerStates.get(participant.participantId)
        : record && record.connection.connectionState;
      const peerStatus = connectionState === "connected" ? "connected"
        : ["failed", "closed"].includes(connectionState) ? "disconnected" : "connecting";
      stateElement.textContent = `approved - ${peerStatus}`;
      stateElement.classList.toggle("is-connected", peerStatus === "connected");
      stateElement.classList.toggle("is-ended", peerStatus === "disconnected");
    }
  }
}

function closeHostPeerConnection(participantId, preserveDisplayStream = false) {
  const record = hostPeerConnections.get(participantId);
  if (!record) {
    return;
  }
  clearRtcConnectionTimeout(record.connection);
  if (hostAgentBridgeMode && sessionSocket && sessionSocket.connected) {
    sessionSocket.emit("agent:peer-state", {
      participantId,
      displayId: record.displayId,
      state: "disconnected"
    });
  }
  hostPeerConnections.delete(participantId);
  record.connection.onicecandidate = null;
  record.connection.onconnectionstatechange = null;
  record.connection.close();
  if (!preserveDisplayStream) {
    releaseUnusedHostDisplayStream(record.displayId);
  }
  updateHostAgentState();
  updateHostConnectionStatus();
}

function stopCredentialCapture(displayId) {
  const capture = hostCapturePipelines.get(displayId);
  const stream = hostDisplayStreams.get(displayId);
  hostCapturePipelines.delete(displayId);
  hostDisplayStreams.delete(displayId);
  if (!capture) {
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
    }
    return;
  }
  if (capture.frameRequestId !== null) {
    if (capture.frameRequestType === "video") {
      capture.sourceVideo.cancelVideoFrameCallback(capture.frameRequestId);
    } else {
      cancelAnimationFrame(capture.frameRequestId);
    }
  }
  if (capture.outputStream) {
    capture.outputStream.getTracks().forEach(track => track.stop());
  }
  capture.sourceStream.getTracks().forEach(track => track.stop());
  capture.sourceVideo.pause();
  capture.sourceVideo.srcObject = null;
}

function scheduleCredentialFrame(capture) {
  if (typeof capture.sourceVideo.requestVideoFrameCallback === "function") {
    capture.frameRequestType = "video";
    capture.frameRequestId = capture.sourceVideo.requestVideoFrameCallback(() =>
      drawCredentialFrame(capture));
  } else {
    capture.frameRequestType = "animation";
    capture.frameRequestId = requestAnimationFrame(() => drawCredentialFrame(capture));
  }
}

function drawCredentialFrame(capture) {
  if (hostCapturePipelines.get(capture.displayId) !== capture) {
    return;
  }
  capture.frameRequestId = null;
  const width = capture.sourceVideo.videoWidth;
  const height = capture.sourceVideo.videoHeight;
  if (width > 0 && height > 0) {
    if (capture.canvas.width !== width || capture.canvas.height !== height) {
      capture.canvas.width = width;
      capture.canvas.height = height;
    }
    const { context } = capture;
    if (credentialProtectionStatus !== "ready") {
      context.fillStyle = "#000";
      context.fillRect(0, 0, width, height);
    } else {
      context.drawImage(capture.sourceVideo, 0, 0, width, height);
      context.fillStyle = "#111318";
      for (const region of credentialRegionsByDisplay.get(capture.displayId) || []) {
        const padX = Math.max(2, width * 0.002);
        const padY = Math.max(2, height * 0.002);
        const left = Math.max(0, Math.floor(region.x * width - padX));
        const top = Math.max(0, Math.floor(region.y * height - padY));
        const right = Math.min(width, Math.ceil((region.x + region.width) * width + padX));
        const bottom = Math.min(height, Math.ceil((region.y + region.height) * height + padY));
        context.fillRect(left, top, right - left, bottom - top);
      }
    }
  }
  scheduleCredentialFrame(capture);
}

function redrawCredentialCapture(capture) {
  if (capture.frameRequestId !== null) {
    if (capture.frameRequestType === "video") {
      capture.sourceVideo.cancelVideoFrameCallback(capture.frameRequestId);
    } else {
      cancelAnimationFrame(capture.frameRequestId);
    }
    capture.frameRequestId = null;
  }
  drawCredentialFrame(capture);
}

async function createCredentialCapture(sourceStream, displayId) {
  const sourceVideo = document.createElement("video");
  sourceVideo.muted = true;
  sourceVideo.playsInline = true;
  sourceVideo.srcObject = sourceStream;
  const metadataReady = new Promise((resolve, reject) => {
    if (sourceVideo.videoWidth > 0 && sourceVideo.videoHeight > 0) {
      resolve();
      return;
    }
    sourceVideo.addEventListener("loadedmetadata", resolve, { once: true });
    sourceVideo.addEventListener("error", () =>
      reject(new Error("The captured display could not be decoded.")), { once: true });
  });
  try {
    await sourceVideo.play();
    await metadataReady;
    if (typeof HTMLCanvasElement.prototype.captureStream !== "function") {
      throw new Error("This browser cannot create a protected screen stream.");
    }
    const canvas = document.createElement("canvas");
    canvas.width = sourceVideo.videoWidth;
    canvas.height = sourceVideo.videoHeight;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("The credential-protection canvas is unavailable.");
    }
    const capture = {
      displayId,
      sourceStream,
      sourceVideo,
      canvas,
      context,
      outputStream: null,
      frameRequestId: null,
      frameRequestType: null
    };
    hostCapturePipelines.set(displayId, capture);
    drawCredentialFrame(capture);
    capture.outputStream = canvas.captureStream(30);
    if (!capture.outputStream.getVideoTracks().length) {
      throw new Error("The protected screen stream did not provide a video track.");
    }
    return capture;
  } catch (error) {
    const capture = hostCapturePipelines.get(displayId);
    if (capture && capture.sourceStream === sourceStream) {
      stopCredentialCapture(displayId);
    } else {
      sourceStream.getTracks().forEach(track => track.stop());
      sourceVideo.pause();
      sourceVideo.srcObject = null;
    }
    throw error;
  }
}

function releaseUnusedHostDisplayStream(displayId) {
  const stillAssigned = [...hostPeerConnections.values()].some(record =>
    record.displayId === displayId && record.videoSender &&
    record.videoSender.track && record.videoSender.track.readyState === "live"
  );
  if (stillAssigned) {
    return;
  }
  if (!hostDisplayStreams.has(displayId)) {
    return;
  }
  stopCredentialCapture(displayId);
}

async function assignHostParticipantDisplay(select) {
  const participantId = select.dataset.participantId;
  const participant = (readSession()?.participants || []).find(item =>
    item.participantId === participantId && item.status === "approved"
  );
  const record = hostPeerConnections.get(participantId);
  const displayId = select.value;
  if (!participant || !record || !record.videoSender || !displayId ||
      pendingScreenAssignments.has(participantId)) {
    return;
  }
  const previousDisplayId = participant.assignedDisplayId || record.displayId;
  if (displayId === previousDisplayId) {
    return;
  }

  pendingScreenAssignments.set(participantId, true);
  select.disabled = true;
  setFormError("session", "");
  let assignedOnServer = false;
  const previousTrack = record.videoSender.track;
  const wasViewingEnabled = participant.viewingEnabled !== false;
  try {
    const stream = await captureHostDisplay(displayId);
    const nextTrack = stream.getVideoTracks()[0];
    if (!nextTrack) {
      throw new Error("The selected monitor did not provide a video track.");
    }

    await record.videoSender.replaceTrack(null);
    record.activeVideoTrack = null;
    await sendSocketSignal(sessionSocket, "host:assign-screen", {
      participantId,
      displayId
    });
    assignedOnServer = true;
    record.displayId = displayId;
    const assignedTrack = !hostSessionPaused && wasViewingEnabled ? nextTrack : null;
    await record.videoSender.replaceTrack(assignedTrack);
    record.activeVideoTrack = assignedTrack;
    releaseUnusedHostDisplayStream(previousDisplayId);
  } catch (error) {
    record.displayId = previousDisplayId;
    if (assignedOnServer && sessionSocket && sessionSocket.connected) {
      try {
        await sendSocketSignal(sessionSocket, "host:assign-screen", {
          participantId,
          displayId: previousDisplayId
        });
      } catch (rollbackError) {
        console.error("[WebRTC] could not restore the previous screen permission:", rollbackError);
      }
    }
    if (record.videoSender && wasViewingEnabled && previousTrack &&
        previousTrack.readyState === "live") {
      try {
        await record.videoSender.replaceTrack(previousTrack);
        record.activeVideoTrack = previousTrack;
      } catch (restoreError) {
        console.error("[WebRTC] could not restore the previous screen track:", restoreError);
      }
    }
    setFormError("session", `Could not change this guest's monitor: ${formatError(error)}`);
  } finally {
    pendingScreenAssignments.delete(participantId);
    if (select.isConnected) {
      select.disabled = false;
      const current = (readSession()?.participants || []).find(item =>
        item.participantId === participantId
      );
      select.value = current && current.assignedDisplayId || previousDisplayId || "";
    }
  }
}

function createHostPeerConnection(participantId, displayId, stream) {
  const existing = hostPeerConnections.get(participantId);
  if (existing) {
    return existing;
  }
  if (!Array.isArray(rtcIceServers) || rtcIceServers.length === 0 ||
      !["all", "relay"].includes(rtcIceTransportPolicy)) {
    throw new Error("The backend did not provide a valid WebRTC configuration.");
  }
  const connection = new RTCPeerConnection({
    iceServers: rtcIceServers,
    iceTransportPolicy: rtcIceTransportPolicy
  });
  const record = {
    connection,
    displayId,
    videoSender: null,
    activeVideoTrack: null,
    pendingIceCandidates: [],
  };
  hostPeerConnections.set(participantId, record);
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    hostPeerConnections.delete(participantId);
    connection.close();
    throw new Error("The selected monitor did not provide a video track.");
  }
  videoTrack.contentHint = "motion";
  record.videoSender = connection.addTrack(videoTrack, stream);
  record.activeVideoTrack = videoTrack;
  connection.onicecandidate = event => {
    if (sessionSocketRole !== "host" || !sessionSocket ||
        hostPeerConnections.get(participantId) !== record) {
      return;
    }
    const candidate = event.candidate ? event.candidate.toJSON() : { candidate: null };
    const candidateDetails = rtcCandidateDetails(candidate.candidate, connection);
    logRtcDiagnostic("ice_candidate_local", {
      role: "host",
      ...candidateDetails,
      complete: candidate.candidate === null
    });
    sendSocketSignal(sessionSocket, "rtc:ice-candidate", {
      ...candidate,
      participantId,
      displayId: record.displayId
    }).catch(error => {
      logRtcDiagnostic("ice_candidate_send_error", {
        role: "host",
        message: error.message
      });
      setFormError("session", error.message);
    });
  };
  connection.oniceconnectionstatechange = () => {
    logRtcDiagnostic("ice_connection_state", {
      role: "host",
      state: connection.iceConnectionState
    });
    if (connection.iceConnectionState === "checking") {
      updateRtcStatus("Connecting (ICE: checking)");
    } else if (connection.iceConnectionState === "connected" ||
        connection.iceConnectionState === "completed") {
      clearRtcConnectionTimeout(connection);
      const displayName = getHostDisplayInventory()?.displays.find(display =>
        display.displayId === record.displayId
      )?.name || "selected display";
      updateRtcStatus(`Sharing ${displayName}`);
      logSelectedCandidatePair(connection, "host");
    } else if (connection.iceConnectionState === "failed") {
      clearRtcConnectionTimeout(connection);
      updateRtcStatus(rtcTimeoutMessage(connection));
    }
  };
  connection.onicegatheringstatechange = () => {
    logRtcDiagnostic("ice_gathering_state", {
      role: "host",
      state: connection.iceGatheringState
    });
  };
  connection.onconnectionstatechange = () => {
    if (hostPeerConnections.get(participantId) === record) {
      logRtcDiagnostic("connection_state", {
        role: "host",
        state: connection.connectionState
      });
      if (connection.connectionState === "connected") {
        clearRtcConnectionTimeout(connection);
      } else if (["failed", "closed"].includes(connection.connectionState)) {
        clearRtcConnectionTimeout(connection);
      }
      if (hostAgentBridgeMode && sessionSocket && sessionSocket.connected) {
        sessionSocket.emit("agent:peer-state", {
          participantId,
          displayId: record.displayId,
          state: connection.connectionState
        });
      }
      updateHostAgentState();
      updateHostConnectionStatus();
      if (currentRoute().page === "/create") {
        render();
      }
    }
  };
  logRtcDiagnostic("peer_connection_created", {
    role: "host",
    serverTypes: [...new Set(rtcIceServers.flatMap(server => {
      const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
      return urls.filter(url => typeof url === "string")
        .map(url => url.split(":")[0].toLowerCase());
    }))],
    serverUrls: safeRtcServerUrls(rtcIceServers),
    iceTransportPolicy: rtcIceTransportPolicy
  });
  updateHostConnectionStatus();
  render();
  return record;
}

function handleHostScreenEnded() {
  const session = readSession();
  if (!session || session.role !== "host" ||
      !["waiting", "approved"].includes(session.status)) {
    return;
  }

  const socket = sessionSocket;
  if (socket && socket.connected) {
    socket.emit("session:end", { endedBy: "host" }, result => {
      if (!result || !result.ok) {
        setFormError("session", "The screen stopped, but the session could not be ended cleanly.");
      }
    });
  }
  updateSocketSession(socket, "ended", session.expiresAt, undefined, "host");
}

function handleHostDisplayEnded(displayId, stream) {
  const capture = hostCapturePipelines.get(displayId);
  const currentStream = capture ? capture.sourceStream : hostDisplayStreams.get(displayId);
  if (!currentStream || currentStream !== stream) {
    return;
  }
  stopCredentialCapture(displayId);
  for (const [participantId, record] of hostPeerConnections) {
    if (record.displayId === displayId && record.videoSender) {
      record.videoSender.replaceTrack(null).catch(error => {
        console.error("[WebRTC] could not pause disconnected monitor:", error);
      });
    }
  }
  if (!hasMonitorSelectionApi()) {
    handleHostScreenEnded();
    return;
  }

  if (monitorInventory && Array.isArray(monitorInventory.displays)) {
    monitorInventory = {
      ...monitorInventory,
      displays: monitorInventory.displays.map(display =>
        display.displayId === displayId ? { ...display, available: false } : display
      )
    };
    if (monitorInventory.selectedDisplayId === displayId) {
      monitorInventory.selectedDisplayId = null;
    }
    if (defaultDisplayId === displayId) {
      defaultDisplayId = getDefaultMonitorId(monitorInventory);
    }
    publishHostDisplayInventory().catch(error => {
      setFormError("session", error.message);
    });
    render();
  }
}

function captureHostDisplay(displayId) {
  const current = hostDisplayStreams.get(displayId);
  if (current && current.getVideoTracks().some(track => track.readyState === "live")) {
    return Promise.resolve(current);
  }
  if (pendingDisplayCaptures.has(displayId)) {
    return pendingDisplayCaptures.get(displayId);
  }

  const generation = displayCaptureGeneration;
  const capture = displayCaptureQueue.then(async () => {
    const cached = hostDisplayStreams.get(displayId);
    if (cached && cached.getVideoTracks().some(track => track.readyState === "live")) {
      return cached;
    }
    if (hasMonitorSelectionApi()) {
      if (getHostDisplayInventory()?.selectedDisplayId !== displayId) {
        const inventory = await window.bridgeXHost.selectDisplay(displayId);
        updateMonitorInventory(inventory);
      }
    } else if (displayId !== "browser-default") {
      throw new Error("This browser host can share only its single selected screen.");
    }
    const assignedDisplay = getHostDisplayInventory()?.displays.find(display =>
      display.displayId === displayId && display.available
    );
    if (!assignedDisplay) {
      throw new Error("The selected monitor is no longer available.");
    }
    if (!["screen", "browser-picker"].includes(assignedDisplay.type)) {
      throw new Error("Choose a screen capture source.");
    }

    logRtcDiagnostic("capture_start_requested", {
      displayId,
      displayCount: getHostDisplayInventory()?.displays.length || 0
    });
    updateRtcStatus("Starting screen capture");
    const sourceStream = await navigator.mediaDevices.getDisplayMedia({
      video: { cursor: "never" },
      audio: false
    });
    const videoTrack = sourceStream && sourceStream.getVideoTracks()[0];
    if (!videoTrack) {
      if (sourceStream) {
        sourceStream.getTracks().forEach(track => track.stop());
      }
      throw new Error("The display capture request did not return a video track.");
    }
    const selectedDisplay = getHostDisplayInventory()?.displays.find(display =>
      display.displayId === displayId && display.available
    );
    if (!selectedDisplay) {
      sourceStream.getTracks().forEach(track => track.stop());
      throw new Error("The selected monitor became unavailable during capture.");
    }
    if (generation !== displayCaptureGeneration) {
      sourceStream.getTracks().forEach(track => track.stop());
      throw new Error("The session ended before monitor capture could start.");
    }
    hostDisplayStreams.set(displayId, sourceStream);
    sourceStream.getVideoTracks().forEach(track => {
      track.addEventListener("ended", () =>
        handleHostDisplayEnded(displayId, sourceStream), { once: true });
    });
    if (generation !== displayCaptureGeneration) {
      stopCredentialCapture(displayId);
      throw new Error("The session ended before monitor capture could start.");
    }
    logRtcDiagnostic("capture_started", {
      displayId,
      sourceId: assignedDisplay.sourceId || displayId,
      displayCount: getHostDisplayInventory()?.displays.length || 0,
      trackReadyState: sourceStream.getVideoTracks()[0]?.readyState || "missing"
    });
    return sourceStream;
  }).catch(error => {
    logRtcDiagnostic("capture_error", {
      displayId,
      errorName: error.name,
      message: error.message
    });
    updateRtcStatus(`Screen capture failed: ${formatError(error)}`);
    throw error;
  });
  displayCaptureQueue = capture.then(() => undefined, () => undefined);
  pendingDisplayCaptures.set(displayId, capture);
  const clearPending = () => {
    if (pendingDisplayCaptures.get(displayId) === capture) {
      pendingDisplayCaptures.delete(displayId);
    }
  };
  capture.then(clearPending, clearPending);
  return capture;
}

function reportAgentDiagnosticTest(result) {
  if (window.bridgeXHost &&
      typeof window.bridgeXHost.reportAgentTestResult === "function") {
    window.bridgeXHost.reportAgentTestResult(result);
  }
}

function stopAgentDiagnosticTests(reportStopped = true) {
  const stoppedLoopback = stopAgentDiagnosticLoopback();
  if (stoppedLoopback) {
    if (reportStopped) {
      reportAgentDiagnosticTest({
        testName: "loopback",
        state: "stopped",
        status: "Video loopback test stopped."
      });
    }
  }
  stopAgentDiagnosticNetworkTest(reportStopped);
  if (agentDiagnosticCapture) {
    const capture = agentDiagnosticCapture;
    clearInterval(capture.previewTimer);
    capture.video.pause();
    capture.video.srcObject = null;
    capture.video.remove();
    agentDiagnosticCapture = null;
    const session = readSession();
    if (!session || session.role !== "host" ||
        !["waiting", "approved"].includes(session.status)) {
      stopCredentialCapture(capture.displayId);
    }
    if (reportStopped) {
      reportAgentDiagnosticTest({
        testName: "capture",
        state: "stopped",
        status: "Screen capture diagnostic stopped."
      });
    }
  }
}

function stopAgentDiagnosticLoopback() {
  if (!agentDiagnosticLoopback) {
    return false;
  }
  const loopback = agentDiagnosticLoopback;
  agentDiagnosticLoopback = null;
  clearTimeout(loopback.timeout);
  if (loopback.frameTimer) {
    clearInterval(loopback.frameTimer);
  }
  if (loopback.video) {
    loopback.video.pause();
    loopback.video.srcObject = null;
    loopback.video.remove();
  }
  loopback.local.close();
  loopback.remote.close();
  return true;
}

function stopAgentDiagnosticNetworkTest(reportStopped = true) {
  if (!agentDiagnosticNetworkConnection) {
    return false;
  }
  const connection = agentDiagnosticNetworkConnection;
  agentDiagnosticNetworkConnection = null;
  clearTimeout(agentDiagnosticNetworkTimer);
  agentDiagnosticNetworkTimer = null;
  if (agentDiagnosticNetworkResolve) {
    const resolve = agentDiagnosticNetworkResolve;
    agentDiagnosticNetworkResolve = null;
    resolve(false);
  }
  connection.close();
  if (reportStopped) {
    reportAgentDiagnosticTest({
      testName: "network",
      state: "stopped",
      status: "Network and TURN test stopped."
    });
  }
  return true;
}

function diagnosticFailure(testName, error) {
  const errorName = error && typeof error.name === "string" ? error.name : "Error";
  const errorMessage = error && typeof error.message === "string"
    ? error.message : "The diagnostic failed.";
  reportAgentDiagnosticTest({
    testName,
    state: "failed",
    status: `${testName === "capture" ? "Screen capture" :
      testName === "loopback" ? "Video loopback" : "Network and TURN"} test failed.`,
    errorName,
    errorMessage
  });
}

async function startAgentDiagnosticCapture(requestedDisplayId) {
  const session = readSession();
  if (session && session.role === "host" &&
      ["waiting", "approved"].includes(session.status)) {
    throw new Error("End the active host session before testing capture.");
  }
  stopAgentDiagnosticTests(false);
  const inventory = getHostDisplayInventory();
  const displayId = requestedDisplayId || inventory?.selectedDisplayId || defaultDisplayId;
  const display = inventory?.displays.find(item =>
    item.displayId === displayId && item.available
  );
  if (!display || !["screen", "browser-picker"].includes(display.type)) {
    throw new Error("Choose an available screen before running the capture test.");
  }
  rtcDiagnosticStartedAt = performance.now();
  rtcCandidateTypesSeen.clear();
  reportAgentDiagnosticTest({
    testName: "capture",
    state: "starting",
    status: "Starting screen capture."
  });
  const stream = await captureHostDisplay(displayId);
  const track = stream.getVideoTracks()[0];
  if (!track || track.readyState !== "live") {
    throw new Error("Screen capture returned no live video track.");
  }
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  video.style.position = "fixed";
  video.style.left = "-10000px";
  document.body.appendChild(video);
  try {
    await video.play();
  } catch (error) {
    video.remove();
    stopCredentialCapture(displayId);
    throw error;
  }
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 180;
  const capture = {
    displayId,
    stream,
    track,
    video,
    canvas,
    previewTimer: null
  };
  agentDiagnosticCapture = capture;
  const settings = track.getSettings();
  const width = Number.isInteger(settings.width) ? settings.width : display.width || 0;
  const height = Number.isInteger(settings.height) ? settings.height : display.height || 0;
  const reportPreview = () => {
    if (!video.videoWidth || !video.videoHeight ||
        agentDiagnosticCapture !== capture) {
      return;
    }
    try {
      const context = canvas.getContext("2d");
      if (!context) {
        throw new Error("Could not create the screen preview.");
      }
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      reportAgentDiagnosticTest({
        testName: "capture",
        state: "passed",
        status: `Capture live: ${display.name} · ${inventory.displays.length} display(s) · ${track.readyState} · ${width} × ${height}.`,
        displayName: display.name,
        displayCount: inventory.displays.length,
        trackReadyState: track.readyState,
        width,
        height,
        preview: canvas.toDataURL("image/jpeg", 0.55)
      });
    } catch (error) {
      clearInterval(capture.previewTimer);
      diagnosticFailure("capture", error);
    }
  };
  capture.previewTimer = setInterval(reportPreview, 1000);
  track.addEventListener("ended", () => {
    if (agentDiagnosticCapture === capture) {
      diagnosticFailure("capture", new Error("The screen capture track ended."));
    }
  }, { once: true });
  reportPreview();
}

function reportAgentLoopbackState() {
  if (!agentDiagnosticLoopback) {
    return;
  }
  const { local, remote, frameCount } = agentDiagnosticLoopback;
  const localIceState = local.iceConnectionState;
  const remoteIceState = remote.iceConnectionState;
  const localConnectionState = local.connectionState;
  const remoteConnectionState = remote.connectionState;
  const connected = localConnectionState === "connected" &&
    remoteConnectionState === "connected";
  const failed = [localConnectionState, remoteConnectionState]
    .some(state => state === "failed" || state === "closed");
  const state = connected ? "passed" : failed ? "failed" : "running";
  const status = `Local ICE ${localIceState}; remote ICE ${remoteIceState}; ` +
    `local connection ${localConnectionState}; remote connection ${remoteConnectionState}; ` +
    `${frameCount} frame(s).`;
  reportAgentDiagnosticTest({
    testName: "loopback",
    state,
    status: connected ? `Loopback connected. ${status}` : status,
    localIceState,
    remoteIceState,
    localConnectionState,
    remoteConnectionState,
    frameCount
  });
  if (connected || failed) {
    clearTimeout(agentDiagnosticLoopback.timeout);
    agentDiagnosticLoopback.timeout = null;
  }
}

async function startAgentDiagnosticLoopback() {
  const capture = agentDiagnosticCapture;
  if (!capture || capture.track.readyState !== "live") {
    throw new Error("Run Test screen capture first and keep its track live.");
  }
  if (agentDiagnosticLoopback) {
    stopAgentDiagnosticLoopback();
  }
  const local = new RTCPeerConnection({ iceServers: [] });
  const remote = new RTCPeerConnection({ iceServers: [] });
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.style.position = "fixed";
  video.style.left = "-10000px";
  document.body.appendChild(video);
  const loopback = {
    local,
    remote,
    video,
    frameCount: 0,
    lastFrameReportAt: 0,
    frameTimer: null,
    timeout: null,
    remoteReady: false,
    localReady: false,
    queuedCandidatesForRemote: [],
    queuedCandidatesForLocal: []
  };
  agentDiagnosticLoopback = loopback;
  const forwardCandidate = async (target, candidate) => {
    if (!candidate) {
      return;
    }
    const targetReady = target === remote ? loopback.remoteReady : loopback.localReady;
    if (!targetReady) {
      const queuedCandidates = target === remote
        ? loopback.queuedCandidatesForRemote : loopback.queuedCandidatesForLocal;
      queuedCandidates.push(candidate);
      return;
    }
    await target.addIceCandidate(candidate);
  };
  local.onicecandidate = event => {
    forwardCandidate(remote, event.candidate).catch(error =>
      diagnosticFailure("loopback", error));
  };
  remote.onicecandidate = event => {
    forwardCandidate(local, event.candidate).catch(error =>
      diagnosticFailure("loopback", error));
  };
  remote.ontrack = event => {
    video.srcObject = event.streams[0] || new MediaStream([event.track]);
    video.play().catch(error => diagnosticFailure("loopback", error));
    if (typeof video.requestVideoFrameCallback === "function") {
      const countFrame = now => {
        if (agentDiagnosticLoopback !== loopback) {
          return;
        }
        loopback.frameCount += 1;
        if (now - loopback.lastFrameReportAt >= 1000) {
          loopback.lastFrameReportAt = now;
          reportAgentLoopbackState();
        }
        video.requestVideoFrameCallback(countFrame);
      };
      video.requestVideoFrameCallback(countFrame);
    } else {
      let lastTime = -1;
      loopback.frameTimer = setInterval(() => {
        if (video.currentTime > lastTime) {
          lastTime = video.currentTime;
          loopback.frameCount += 1;
          reportAgentLoopbackState();
        }
      }, 500);
    }
  };
  local.onconnectionstatechange = reportAgentLoopbackState;
  remote.onconnectionstatechange = reportAgentLoopbackState;
  local.oniceconnectionstatechange = reportAgentLoopbackState;
  remote.oniceconnectionstatechange = reportAgentLoopbackState;
  try {
    local.addTrack(capture.track, capture.stream);
    const offer = await local.createOffer();
    await local.setLocalDescription(offer);
    await remote.setRemoteDescription(offer);
    loopback.remoteReady = true;
    for (const candidate of loopback.queuedCandidatesForRemote.splice(0)) {
      await remote.addIceCandidate(candidate);
    }
    const answer = await remote.createAnswer();
    await remote.setLocalDescription(answer);
    await local.setRemoteDescription(answer);
    loopback.localReady = true;
    for (const candidate of loopback.queuedCandidatesForLocal.splice(0)) {
      await local.addIceCandidate(candidate);
    }
    if (local.connectionState !== "connected") {
      loopback.timeout = setTimeout(() => {
        if (agentDiagnosticLoopback === loopback &&
            local.connectionState !== "connected") {
          diagnosticFailure("loopback", new Error(
            `Loopback timed out. ICE states: local ${local.iceConnectionState}, remote ${remote.iceConnectionState}.`
          ));
        }
      }, 12000);
    }
    reportAgentLoopbackState();
  } catch (error) {
    if (agentDiagnosticLoopback === loopback) {
      stopAgentDiagnosticLoopback();
    }
    throw error;
  }
}

async function startAgentDiagnosticNetworkTest() {
  const configuredBackendUrl = window.BRIDGEX_CONFIG &&
    typeof window.BRIDGEX_CONFIG.backendUrl === "string"
    ? window.BRIDGEX_CONFIG.backendUrl.trim() : "";
  let backendUrl = window.location.origin;
  if (configuredBackendUrl) {
    try {
      backendUrl = new URL(configuredBackendUrl).origin;
    } catch {
      throw new Error("The configured backend URL is invalid.");
    }
  }
  const endpoint = new URL("/api/diagnostics/ice-servers", backendUrl);
  const response = await fetch(endpoint, {
    cache: "no-store",
    credentials: "omit",
    headers: { Accept: "application/json" }
  });
  if (!response.ok) {
    throw new Error(`Backend ICE diagnostics request failed (${response.status}).`);
  }
  const configuration = await response.json();
  if (!configuration || !Array.isArray(configuration.iceServers) ||
      !Array.isArray(configuration.serverTypes) ||
      typeof configuration.turnConfigured !== "boolean") {
    throw new Error("The backend returned an invalid ICE diagnostics response.");
  }
  const serverTypes = [...new Set(configuration.serverTypes.map(type =>
    type === "stuns" ? "stun" : type === "turns" ? "turn" : type
  ).filter(type => ["stun", "turn"].includes(type)))];
  const counts = { host: 0, srflx: 0, relay: 0 };
  stopAgentDiagnosticNetworkTest(false);
  const connection = new RTCPeerConnection({ iceServers: configuration.iceServers });
  agentDiagnosticNetworkConnection = connection;
  connection.createDataChannel("bridgex-diagnostics");
  const gatheringComplete = new Promise(resolve => {
    agentDiagnosticNetworkTimer = setTimeout(() => {
      if (agentDiagnosticNetworkResolve === resolve) {
        agentDiagnosticNetworkResolve = null;
      }
      resolve(false);
    }, 12000);
    agentDiagnosticNetworkResolve = resolve;
    connection.onicecandidate = event => {
      if (event.candidate) {
        const type = event.candidate.candidate.match(/\btyp\s+(host|srflx|relay)\b/i);
        if (type) {
          counts[type[1].toLowerCase()] += 1;
        }
      } else {
        clearTimeout(agentDiagnosticNetworkTimer);
        agentDiagnosticNetworkTimer = null;
        if (agentDiagnosticNetworkResolve === resolve) {
          agentDiagnosticNetworkResolve = null;
        }
        resolve(true);
      }
    };
  });
  let complete;
  try {
    const offer = await connection.createOffer();
    await connection.setLocalDescription(offer);
    complete = await gatheringComplete;
  } catch (error) {
    if (agentDiagnosticNetworkConnection === connection) {
      stopAgentDiagnosticNetworkTest(false);
    }
    throw error;
  }
  if (agentDiagnosticNetworkConnection !== connection) {
    return;
  }
  stopAgentDiagnosticNetworkTest(false);
  const relayStatus = counts.relay > 0
    ? `${counts.relay} relay candidate(s) gathered; TURN relay is available.`
    : configuration.turnConfigured
      ? "TURN is configured, but relay availability is unverified: this session-free test withholds TURN credentials."
      : "No TURN relay is configured by the backend.";
  reportAgentDiagnosticTest({
    testName: "network",
    state: "passed",
    status: `Backend connected. ICE servers: ${serverTypes.join(", ") || "none"}. ` +
      `Candidates — host: ${counts.host}, srflx: ${counts.srflx}, relay: ${counts.relay}. ` +
      `${relayStatus}${complete ? "" : " Candidate gathering timed out."}`,
    serverTypes,
    turnConfigured: configuration.turnConfigured,
    candidateCounts: counts
  });
}

function runAgentDiagnosticTest(testName, selectedDisplayId) {
  if (testName === "stop") {
    stopAgentDiagnosticTests();
    return true;
  }
  if (testName === "capture") {
    startAgentDiagnosticCapture(selectedDisplayId).catch(error =>
      diagnosticFailure("capture", error));
  } else if (testName === "loopback") {
    startAgentDiagnosticLoopback().catch(error =>
      diagnosticFailure("loopback", error));
  } else if (testName === "network") {
    reportAgentDiagnosticTest({
      testName: "network",
      state: "starting",
      status: "Connecting to backend and gathering ICE candidates."
    });
    startAgentDiagnosticNetworkTest().catch(error =>
      diagnosticFailure("network", error));
  } else {
    return false;
  }
  return true;
}

async function startHostScreenShare(button, stream, participantId, displayId, permission = "view-only") {
  let approved = false;
  try {
    if (!screenSharingAvailable) {
      throw new Error("The backend server is outdated. Restart it from the project folder using `npm --prefix backend start`.");
    }
    if (!sessionSocket || !sessionSocket.connected) {
      throw new Error("The real-time connection is unavailable. Refresh this page and try again.");
    }
    if (!stream || !stream.getVideoTracks().length) {
      throw new Error("The display capture request was accepted but no video track was returned.");
    }

    if (!sessionSocket || !sessionSocket.connected) {
      throw new Error("The real-time connection was lost while choosing a screen.");
    }

    const socket = sessionSocket;
    await sendSocketSignal(socket, "host:decision", {
      decision: "allow",
      participantId,
      displayId,
      permission
    });
    approved = true;
    rtcDiagnosticStartedAt = performance.now();
    rtcCandidateTypesSeen.clear();
    logRtcDiagnostic("approve_received", { role: "host" });
    updateRtcStatus("Approved");
    const record = createHostPeerConnection(participantId, displayId, stream);
    const connection = record.connection;
    const videoTrack = stream.getVideoTracks()[0];
    const approvedParticipant = (readSession()?.participants || []).find(participant =>
      participant.participantId === participantId && participant.status === "approved"
    );
    if (hostSessionPaused || approvedParticipant?.viewingEnabled === false) {
      await record.videoSender.replaceTrack(null);
      record.activeVideoTrack = null;
    }
    const sourceTrack = hostDisplayStreams.get(displayId)?.getVideoTracks()[0];
    const cursorSetting = sourceTrack ? sourceTrack.getSettings().cursor : undefined;
    const captureSettings = {
      contentHint: videoTrack.contentHint,
      cursor: cursorSetting || "not reported",
      cursorExcluded: cursorSetting === "never"
    };
    console.log("[WebRTC] host video capture settings", captureSettings);
    if (window.bridgeXHost &&
        typeof window.bridgeXHost.reportCaptureSettings === "function") {
      window.bridgeXHost.reportCaptureSettings(captureSettings);
    }
    const parameters = record.videoSender.getParameters();
    parameters.degradationPreference = "maintain-framerate";
    if (parameters.encodings && parameters.encodings.length) {
      parameters.encodings[0].maxFramerate = 30;
    }
    try {
      await record.videoSender.setParameters(parameters);
      console.log("[WebRTC] host sender parameters applied", {
        degradationPreference: parameters.degradationPreference,
        maxFramerate: parameters.encodings && parameters.encodings[0]
          ? parameters.encodings[0].maxFramerate : "unchanged"
      });
    } catch (error) {
      console.warn("[WebRTC] could not apply sender latency parameters:", error);
    }

    const cursorIncluded = sourceTrack && cursorSetting !== "never";
    if (typeof cursorIncluded === "boolean") {
      socket.emit("host:cursor-mode", { cursorIncluded });
    }
    const offer = await connection.createOffer();
    logRtcDiagnostic("webrtc_offer_created", { role: "host" });
    await connection.setLocalDescription(offer);
    await sendSocketSignal(socket, "rtc:offer", {
      ...connection.localDescription.toJSON(),
      participantId,
      displayId
    });
    logRtcDiagnostic("offer_sent", { role: "host" });
    startRtcConnectionTimeout(connection, "host");
  } catch (error) {
    closeHostPeerConnection(participantId);
    releaseUnusedHostDisplayStream(displayId);
    const errorMessage = formatError(error);
    logRtcDiagnostic("webrtc_error", {
      role: "host",
      errorName: error.name,
      message: errorMessage
    });
    updateRtcStatus(`Could not start screen sharing: ${errorMessage}`);
    console.error("[WebRTC] could not start screen sharing for this guest:", error);
    if (approved && sessionSocket && sessionSocket.connected) {
      const socket = sessionSocket;
      const session = readSession();
      if (session) {
        socket.emit("session:end", { participantId, endedBy: "host" });
      }
    }
    setFormError("session", `Could not start screen sharing for this guest: ${errorMessage}`);
    if (button.isConnected) {
      button.disabled = false;
    }
  }
}

let agentShareSyncPromise = Promise.resolve();

function syncAgentScreenSharing(participants) {
  const task = agentShareSyncPromise.then(async () => {
    if (!hostAgentBridgeMode || !sessionSocket || !sessionSocket.connected) {
      return;
    }

    const activeParticipants = (Array.isArray(participants) ? participants : [])
      .filter(participant => participant && participant.status === "approved" &&
        typeof participant.assignedDisplayId === "string");
    const activeIds = new Set(activeParticipants.map(participant => participant.participantId));
    for (const [participantId, record] of hostPeerConnections) {
      const participant = activeParticipants.find(item => item.participantId === participantId);
      if (!participant || participant.assignedDisplayId !== record.displayId) {
        closeHostPeerConnection(participantId);
      }
    }

    for (const participant of activeParticipants) {
      if (hostPeerConnections.has(participant.participantId)) {
        continue;
      }
      rtcDiagnosticStartedAt = performance.now();
      rtcCandidateTypesSeen.clear();
      logRtcDiagnostic("approve_received", {
        role: "host",
        displayId: participant.assignedDisplayId
      });
      updateRtcStatus("Approved");
      const source = getHostDisplayInventory()?.displays.find(display =>
        display.displayId === participant.assignedDisplayId && display.available
      );
      if (!source) {
        continue;
      }
      const stream = await captureHostDisplay(participant.assignedDisplayId);
      if (!hostAgentBridgeMode || !sessionSocket || !sessionSocket.connected ||
          !activeIds.has(participant.participantId)) {
        continue;
      }

      const record = createHostPeerConnection(
        participant.participantId,
        participant.assignedDisplayId,
        stream
      );
      const videoTrack = stream.getVideoTracks()[0];
      const approvedParticipant = (readSession()?.participants || []).find(item =>
        item.participantId === participant.participantId && item.status === "approved"
      );
      if (!videoTrack || !approvedParticipant) {
        closeHostPeerConnection(participant.participantId);
        continue;
      }
      if (hostSessionPaused || approvedParticipant.viewingEnabled === false) {
        await record.videoSender.replaceTrack(null);
        record.activeVideoTrack = null;
      }
      const parameters = record.videoSender.getParameters();
      parameters.degradationPreference = "maintain-framerate";
      if (parameters.encodings && parameters.encodings.length) {
        parameters.encodings[0].maxFramerate = 30;
      }
      try {
        await record.videoSender.setParameters(parameters);
      } catch (error) {
        console.warn("[Agent bridge] Could not apply low-latency video settings:", error);
      }
      const offer = await record.connection.createOffer();
      logRtcDiagnostic("webrtc_offer_created", { role: "host" });
      await record.connection.setLocalDescription(offer);
      await sendSocketSignal(sessionSocket, "rtc:offer", {
        ...record.connection.localDescription.toJSON(),
        participantId: participant.participantId,
        displayId: participant.assignedDisplayId
      });
      logRtcDiagnostic("offer_sent", { role: "host" });
      startRtcConnectionTimeout(record.connection, "host", source.name);
    }
  });
  agentShareSyncPromise = task.catch(error => {
    logRtcDiagnostic("webrtc_error", {
      role: "host",
      errorName: error.name,
      message: error.message
    });
    updateRtcStatus(`Could not start screen sharing: ${error.message}`);
    console.error("[Agent bridge] Could not share an approved display:", error);
  });
  return task;
}

async function restartHostPeerConnection(request) {
  const session = readSession();
  const participant = session && session.participants?.find(item =>
    item.participantId === request.participantId &&
    item.status === "approved" &&
    item.assignedDisplayId === request.displayId
  );
  if (!session || session.role !== "host" || !participant ||
      !sessionSocket || !sessionSocket.connected) {
    return;
  }
  try {
    logRtcDiagnostic("ice_restart_started", { role: "host" });
    updateRtcStatus("Negotiating");
    const stream = await captureHostDisplay(request.displayId);
    closeHostPeerConnection(request.participantId, true);
    const record = createHostPeerConnection(
      request.participantId,
      request.displayId,
      stream
    );
    const offer = await record.connection.createOffer();
    logRtcDiagnostic("webrtc_offer_created", {
      role: "host",
      iceRestart: true
    });
    await record.connection.setLocalDescription(offer);
    await sendSocketSignal(sessionSocket, "rtc:offer", {
      ...record.connection.localDescription.toJSON(),
      participantId: request.participantId,
      displayId: request.displayId
    });
    logRtcDiagnostic("offer_sent", {
      role: "host",
      iceRestart: true
    });
    startRtcConnectionTimeout(record.connection, "host");
  } catch (error) {
    logRtcDiagnostic("ice_restart_error", {
      role: "host",
      errorName: error.name,
      message: error.message
    });
    setFormError("session", `Could not restart the screen connection: ${error.message}`);
  }
}

async function applyPendingIceCandidates(connection, candidates = pendingIceCandidates) {
  const queuedCandidates = candidates.splice(0, candidates.length);
  for (const candidate of queuedCandidates) {
    const details = rtcCandidateDetails(candidate && candidate.candidate, connection);
    try {
      await connection.addIceCandidate(candidate === null || candidate.candidate === null
        ? null : new RTCIceCandidate(candidate));
      logRtcDiagnostic("ice_candidate_remote_added", {
        role: sessionSocketRole,
        ...details,
        queued: true,
        complete: !candidate || candidate.candidate === null
      });
    } catch (error) {
      logRtcDiagnostic("ice_candidate_add_error", {
        role: sessionSocketRole,
        ...details,
        errorName: error.name,
        message: error.message
      });
      throw error;
    }
  }
}

function receiveRemoteOffer(socket, offer) {
  logRtcDiagnostic("offer_received", { role: "remote" });
  const session = readSession();
  if (sessionSocket !== socket || sessionSocketRole !== "remote" ||
      !session || session.role !== "remote" ||
      session.status !== "approved" || !rtcIceServers) {
    pendingRemoteOffer = offer;
    logRtcDiagnostic("offer_deferred", {
      role: "remote",
      reason: !rtcIceServers ? "ice_configuration_pending" : "approval_pending"
    });
    return;
  }
  if (offer.participantId !== session.participantId ||
      offer.displayId !== session.assignedDisplayId) {
    logRtcDiagnostic("offer_ignored", {
      role: "remote",
      reason: "participant_or_display_mismatch"
    });
    return;
  }
  negotiateRemoteOffer(socket, offer).catch(error => {
    logRtcDiagnostic("signaling_error", {
      role: "remote",
      stage: "offer",
      errorName: error.name,
      message: error.message
    });
    updateRtcStatus("Disconnected");
    setFormError("session", `Could not connect to the host's screen: ${error.message}`);
    showScreenMessage(`Could not negotiate the screen connection: ${error.message}`, true);
  });
}

async function negotiateRemoteOffer(socket, offer) {
  const connection = createPeerConnection("remote");
  showScreenMessage("Negotiating the screen connection…");
  updateRtcStatus("Negotiating");
  startRtcConnectionTimeout(connection, "remote");
  await connection.setRemoteDescription({ type: offer.type, sdp: offer.sdp });
  logRtcDiagnostic("remote_description_set", { role: "remote", type: "offer" });
  await applyPendingIceCandidates(connection);
  const answer = await connection.createAnswer();
  logRtcDiagnostic("webrtc_answer_created", { role: "remote" });
  await connection.setLocalDescription(answer);
  await sendSocketSignal(socket, "rtc:answer", {
    ...connection.localDescription.toJSON(),
    participantId: offer.participantId,
    displayId: offer.displayId
  });
  logRtcDiagnostic("answer_sent", { role: "remote" });
}

function processPendingRemoteOffer(socket) {
  if (!pendingRemoteOffer || sessionSocket !== socket ||
      sessionSocketRole !== "remote" || !rtcIceServers ||
      readSession()?.status !== "approved") {
    return;
  }
  const offer = pendingRemoteOffer;
  pendingRemoteOffer = null;
  receiveRemoteOffer(socket, offer);
}

function currentRoute() {
  const route = window.location.hash.slice(1) || "/";
  const questionMark = route.indexOf("?");

  return {
    page: questionMark === -1 ? route : route.slice(0, questionMark),
    query: new URLSearchParams(questionMark === -1 ? "" : route.slice(questionMark + 1))
  };
}

function goTo(page, query = "") {
  window.location.hash = `/${page}${query}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
}

function compareHostAgentVersions(left, right) {
  const parse = value => {
    if (typeof value !== "string" || !/^\d+\.\d+\.\d+$/.test(value)) {
      return null;
    }
    return value.split(".").map(Number);
  };
  const leftParts = parse(left);
  const rightParts = parse(right);
  if (!leftParts || !rightParts) {
    return null;
  }
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) {
      return leftParts[index] > rightParts[index] ? 1 : -1;
    }
  }
  return 0;
}

function formatTime(milliseconds) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function formatElapsed(milliseconds) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function estimatedServerNow() {
  return Date.now() + serverClockOffsetMs;
}

function formatChatTimestamp(timestamp) {
  return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

async function startSession({ requireAgent = false } = {}) {
  const button = document.querySelector('[data-action="create-session"]');
  if (button) {
    button.disabled = true;
  }
  const abortController = new AbortController();
  hostSessionStarting = true;
  hostSessionStartTimedOut = false;
  hostSessionStartError = "";
  if (hostSessionStartTimer) {
    window.clearTimeout(hostSessionStartTimer);
  }
  hostSessionStartTimer = window.setTimeout(() => {
    hostSessionStartTimer = null;
    hostSessionStartTimedOut = true;
    hostSessionStartError =
      "Session creation timed out after 30 seconds. Check the Host Agent status and retry.";
    hostSessionStarting = false;
    hostSessionRequested = false;
    abortController.abort();
    render();
  }, HOST_SESSION_START_TIMEOUT_MS);
  setFormError("create", "");
  hostAgentExternalAttached = false;
  hostAgentExternalSession = false;
  hostAgentPeerStates.clear();
  let createdCode = null;

  try {
    const response = await fetch(backendUrl("/api/sessions"), {
      method: "POST",
      credentials: "include",
      signal: abortController.signal
    });
    if (!response.ok) {
      const errorBody = await response.json().catch(() => null);
      throw new Error(errorBody && typeof errorBody.error === "string"
        ? errorBody.error
        : `The session service could not create a session (HTTP ${response.status}).`);
    }

    const data = await response.json();
    if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(data.code) || !Number.isFinite(data.expiresAt)) {
      throw new Error("The session service returned invalid session details.");
    }

    createdCode = data.code;
    if (requireAgent && !window.bridgeXHost) {
      const tokenResponse = await fetch(
        backendUrl(`/api/sessions/${encodeURIComponent(data.code)}/agent-token`),
        {
          method: "POST",
          credentials: "include",
          signal: abortController.signal
        }
      );
      if (!tokenResponse.ok) {
        const errorBody = await tokenResponse.json().catch(() => null);
        throw new Error(errorBody && typeof errorBody.error === "string"
          ? errorBody.error
          : `BridgeX could not authorize the Host Agent for this session (HTTP ${tokenResponse.status}).`);
      }
      const agentCredential = await tokenResponse.json();
      if (typeof agentCredential.token !== "string" ||
          !/^[a-f0-9]{64}$/i.test(agentCredential.token)) {
        throw new Error("The session service returned an invalid Host Agent credential.");
      }
      let attachResponse;
      try {
        attachResponse = await fetch(HOST_AGENT_ATTACH_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: data.code, token: agentCredential.token }),
          cache: "no-store",
          targetAddressSpace: "local",
          signal: AbortSignal.timeout(5000)
        });
      } catch (error) {
        if (error.name === "TypeError") {
          throw new Error("The browser could not reach the local Host Agent. Allow local-network access for this site, then retry.");
        }
        throw error;
      }
      if (!attachResponse.ok) {
        const errorBody = await attachResponse.json().catch(() => null);
        const errorCode = errorBody && [
          "agent_session_busy",
          "agent_unavailable",
          "forbidden",
          "invalid_session_handoff",
          "origin_rejected",
          "backend_error",
          "timeout",
          "version_too_old",
          "socket_error"
        ].includes(errorBody.error) ? errorBody.error : "unknown";
        console.warn("[Host Agent attach] Rejected.", {
          url: HOST_AGENT_ATTACH_URL,
          httpStatus: attachResponse.status,
          errorCode
        });
        let message;
        if (errorCode === "agent_session_busy") {
          message = "The Host Agent is already connected to another session. End that session in its website tab, then retry.";
        } else if (errorCode === "forbidden") {
          message = "The Host Agent rejected this website origin. Reinstall it with the exact approved website origin.";
        } else if (errorCode === "origin_rejected") {
          message = "The backend rejected the Agent session lookup origin. Check the backend's exact HTTPS origin configuration.";
        } else if (["backend_error", "timeout"].includes(errorCode)) {
          message = errorBody && typeof errorBody.message === "string"
            ? `The Host Agent could not verify the session: ${errorBody.message}`
            : `The Host Agent could not verify the session (HTTP ${attachResponse.status}).`;
        } else if (errorCode === "invalid_session_handoff") {
          message = "The Host Agent rejected the session handoff. Refresh the page and retry.";
        } else {
          message = `The background Host Agent rejected the session handoff (HTTP ${attachResponse.status}). Restart it and retry.`;
        }
        throw new Error(message);
      }
      console.info("[Host Agent attach] Accepted.", {
        url: HOST_AGENT_ATTACH_URL,
        httpStatus: attachResponse.status
      });
      await waitForAgentSession(data.code, abortController.signal);
      hostAgentExternalAttached = true;
      hostAgentExternalSession = true;
    }

    saveSession({ code: data.code, status: "waiting", expiresAt: data.expiresAt, role: "host" });
    if (hostSessionStartTimer) {
      window.clearTimeout(hostSessionStartTimer);
      hostSessionStartTimer = null;
    }
    hostSessionStartTimedOut = false;
    hostSessionStartError = "";
    hostOnboardingVisible = false;
    hostSessionRequested = false;
    hostSessionStarting = false;
    goTo("create");
  } catch (error) {
    if (createdCode) {
      try {
        await fetch(backendUrl(`/api/sessions/${encodeURIComponent(createdCode)}/end`), {
          method: "POST",
          credentials: "include",
          signal: AbortSignal.timeout(5000)
        });
      } catch (cleanupError) {
        console.error("[session] Could not clean up a failed Agent session:", cleanupError);
      }
    }
    hostSessionStarting = false;
    hostSessionRequested = false;
    if (hostSessionStartTimer) {
      window.clearTimeout(hostSessionStartTimer);
      hostSessionStartTimer = null;
    }
    hostSessionStartError = hostSessionStartTimedOut
      ? "Session creation timed out after 30 seconds. Check the Host Agent status and retry."
      : `Could not create a session: ${error.message}`;
    setFormError("create", hostSessionStartError);
    render();
  } finally {
    if (button && button.isConnected) {
      button.disabled = false;
    }
  }
}

async function waitForAgentSession(code, signal) {
  const deadline = Date.now() + HOST_SESSION_START_TIMEOUT_MS;
  let pollDelay = 2000;
  while (!signal.aborted && Date.now() < deadline) {
    await waitForAgentVisibility(signal);
    if (signal.aborted) {
      throw signal.reason || new Error("Session creation was canceled.");
    }
    try {
      const response = await fetch(HOST_AGENT_STATUS_URL, {
        cache: "no-store",
        targetAddressSpace: "local",
        signal
      });
      if (response.ok) {
        const status = await response.json();
        if (status.phase === "error" && status.lastError) {
          throw new Error(
            `Host Agent ${status.lastError.code}: ${status.lastError.message}`
          );
        }
        if (status.sessionAttached === true && status.sessionCode === code &&
            status.backendStatus === "connected" && status.phase === "ready") {
          return;
        }
      } else {
        throw new Error(`Host Agent status returned HTTP ${response.status}.`);
      }
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      const localAccessHint = error.name === "NotAllowedError" ||
        error.name === "TypeError" ||
        error.name === "SecurityError" ||
        /local network|private network/i.test(error.message || "");
      throw new Error(localAccessHint
        ? "The browser blocked local-network access to the Host Agent. Allow local-network access for this site, then retry."
        : `Could not read Host Agent status: ${error.message || error.name || "network error"}`);
    }
    await waitForAgentPollDelay(pollDelay, signal);
    pollDelay = Math.min(pollDelay * 2, 8000);
  }
  throw new Error("The Host Agent did not reach the ready state within 30 seconds.");
}

function beginHostSessionFromLanding() {
  if (hostSessionStarting) {
    return;
  }
  if (window.bridgeXHost) {
    hostSessionStartError = "";
    startSession();
    return;
  }
  hostSessionRequested = true;
  hostSessionStartTimedOut = false;
  hostSessionStartError = "";
  hostOnboardingVisible = true;
  hostAgentInstallConfirmed = false;
  hostAgentStatus = { state: "checking" };
  render();
  startHostAgentMonitoring();
  refreshHostAgentStatus();
}

function renderHostAgentInline() {
  const release = hostAgentRelease;
  const downloadAvailable = Boolean(release && release.downloadAvailable && release.downloadUrl);
  const releaseVersion = release && typeof release.version === "string"
    ? release.version
    : HOST_AGENT_MINIMUM_VERSION;
  const downloadButton = downloadAvailable
    ? `<a class="button button-primary" data-action="download-host-agent" href="${escapeHtml(release.downloadUrl)}">Download BridgeX Agent ${escapeHtml(releaseVersion)}</a>`
    : "";
  let title = "Checking Host Agent...";
  let copy = "BridgeX is checking the local Agent and backend connection. This page will stay open.";

  if (hostAgentStatus.state === "connected") {
    title = hostSessionStartError
      ? "Session Could Not Be Created"
      : hostSessionStarting || hostSessionRequested
        ? "Starting Your Session"
        : "Ready to Create Session";
    copy = hostSessionStartError
      ? hostSessionStartError
      : hostSessionStarting || hostSessionRequested
        ? `BridgeX Host Agent ${hostAgentStatus.version} is running and the backend is reachable. Creating your session...`
        : `BridgeX Host Agent ${hostAgentStatus.version} is running and the backend is reachable.`;
  } else if (hostAgentStatus.state === "outdated") {
    title = "Agent Update Required";
    copy = `Agent ${hostAgentStatus.version} is older than supported version ${releaseVersion}. Install the current release to continue.`;
  } else if (hostAgentStatus.state === "backend-disconnected") {
    title = "Agent Disconnected";
    copy = "The Agent is running, but it cannot reach the BridgeX backend. Check your connection and retry.";
  } else if (hostAgentStatus.state === "local-access-blocked") {
    title = "Allow Local Network Access";
    copy = "Your browser blocked access to the local Host Agent. Allow local-network access for this site in the browser, then retry.";
  } else if (hostAgentStatus.state === "not-running" || hostAgentStatus.state === "disconnected") {
    title = "Agent Installed but Not Running";
    copy = "Start BridgeX Agent in the background. The website will keep checking and continue when it connects.";
  } else if (hostAgentStatus.state === "waiting-installation") {
    title = "Waiting for Agent Installation";
    copy = "Keep this page open while the installer runs. After setup, open BridgeX Host Agent once from the Windows Start menu; BridgeX will detect it automatically.";
  } else if (hostAgentStatus.state === "starting") {
    title = "Starting BridgeX Agent";
    copy = "Waiting for the local Agent service. This page will retry automatically.";
  } else if (hostAgentStatus.state === "foreign-service") {
    title = "Another Service Is Using the Agent Port";
    copy = "A local service answered, but it is not BridgeX Host Agent. Close the other service using port 43187, then retry.";
  } else if (hostAgentStatus.state === "incompatible") {
    title = "BridgeX Agent Is Incompatible";
    copy = "The local Agent response is legacy, incomplete, or reports an unsupported API, version, or capability set. It is not verified for sessions; install the current release.";
  } else if (hostAgentStatus.state === "unverified") {
    title = "Agent Could Not Be Verified";
    copy = "A local service responded, but it did not identify itself as a compatible BridgeX Agent.";
  } else if (hostAgentStatus.state === "not-detected") {
    title = "BridgeX Agent Not Detected";
    copy = "Download and install BridgeX Host Agent, then open it once from the Windows Start menu. Keep this page open and BridgeX will continue when the Agent is ready.";
  }

  const startButton = `<a class="button button-secondary" data-action="launch-host-agent" href="bridgex-agent://background/">Start Agent in Background</a>`;
  const retryButton = `<button class="button button-quiet" type="button" data-action="retry-host-agent">Retry detection</button>`;
  const confirmInstalledButton = `<button class="button button-quiet" type="button" data-action="confirm-agent-installed">I already installed it</button>`;
  const preInstallState = ["checking", "not-detected", "waiting-installation"]
    .includes(hostAgentStatus.state);
  const retryActions = preInstallState
    ? downloadButton
    : ["foreign-service", "incompatible", "outdated"].includes(hostAgentStatus.state)
      ? `${downloadButton}${retryButton}`
      : `${downloadButton}${startButton}${confirmInstalledButton}${retryButton}`;
  return `
    <section class="panel agent-inline-card" aria-live="polite">
      <span class="status-pill ${hostAgentStatus.state === "connected" ? "is-connected" :
        ["outdated", "incompatible", "foreign-service", "backend-disconnected", "local-access-blocked", "not-running", "disconnected"].includes(hostAgentStatus.state)
          ? "is-warning" : ""}">${escapeHtml(hostAgentStatus.state === "connected"
            ? "Agent connected" : hostAgentStatus.state.replaceAll("-", " "))}</span>
      <h3>${escapeHtml(title)}</h3>
      <p class="panel-copy">${escapeHtml(copy)}</p>
      <div class="agent-actions">
        ${hostAgentStatus.state === "connected" &&
          (hostSessionStarting || hostSessionRequested && !hostSessionStartError)
          ? `<span class="agent-waiting-message">Starting session…</span>`
          : hostAgentStatus.state === "connected" && hostSessionStartError && !hostSessionStarting
            ? `<button class="button button-primary" type="button" data-action="create-host-session">Retry session creation</button>`
          : hostAgentStatus.state === "connected"
            ? `<button class="button button-primary" type="button" data-action="create-host-session">Create Session</button>`
            : retryActions}
      </div>
      ${hostSessionStartError
        ? `<p class="form-error" role="alert">${escapeHtml(hostSessionStartError)}</p>`
        : ""}
      ${hostAgentStatus.state !== "connected" ? `
        <ol class="agent-install-steps">
          <li>Download BridgeX Host Agent and complete the Windows setup.</li>
          <li>After setup, open BridgeX Host Agent once from the Windows Start menu. It will keep running in the system tray.</li>
          <li>Leave this page open. BridgeX will detect the Agent and continue creating your session; screen sharing starts only after you approve a guest.</li>
        </ol>` : ""}
      <p class="agent-download-note">Remote access still requires you to approve each guest.</p>
    </section>`;
}

function landingPage() {
  return `
    <section class="landing">
      <div class="landing-split">
        <section class="landing-intro">
          <p class="eyebrow">A temporary bridge between computers</p>
          <h1>Borrow a helping hand, not your whole computer.</h1>
          <p class="hero-copy">
            Get trusted help on your screen. You decide who connects and when the session ends.
          </p>
          <ul class="landing-benefits">
            <li><span aria-hidden="true">✓</span> Passes expire after five minutes</li>
            <li><span aria-hidden="true">✓</span> Nobody joins until you approve</li>
            <li><span aria-hidden="true">✓</span> End access whenever you want</li>
          </ul>
        </section>

        <section class="landing-actions" aria-label="Start or join a session">
          <div class="home-card">
            <div class="home-tabs" role="group" aria-label="Choose what you need">
              <input type="radio" name="home-tab" id="home-tab-help" checked>
              <label for="home-tab-help">I need help</label>
              <input type="radio" name="home-tab" id="home-tab-join">
              <label for="home-tab-join">I'm helping</label>
            </div>

            <section class="home-choice home-choice-help" id="home-panel-help">
              <h2>Create a pass for your helper</h2>
              <p>Share a one-time code. Your computer stays private until you approve the request.</p>
              <div class="hero-actions">
                <button class="button button-primary" type="button" data-action="create-host-session"
                  ${hostSessionStarting ? "disabled" : ""}>
                  ${hostSessionStarting ? "Starting session…" : "Create Session"} <span aria-hidden="true">↗</span>
                </button>
              </div>
              <p class="form-error" data-error="create" role="alert"></p>
              ${hostOnboardingVisible ? renderHostAgentInline() : ""}
              <ol class="home-steps">
                <li><span>1</span>Create a pass and share the code</li>
                <li><span>2</span>Your helper asks to join</li>
                <li><span>3</span>Approve them, or end access anytime</li>
              </ol>
            </section>

            <section class="home-choice home-choice-join" id="home-panel-join">
              <h2>Enter the pass you received</h2>
              <p>The person you are helping will review your request before you connect.</p>
              <form class="join-form" data-form="join">
                <label class="visually-hidden" for="guest-access-code">Access code</label>
                <input class="input" id="guest-access-code" name="code" type="text" maxlength="6"
                  placeholder="Enter your 6-character code" aria-label="Access code" autocomplete="one-time-code">
                <button class="button button-primary" type="submit">Ask to join</button>
              </form>
              <p class="form-error" data-error="join" role="alert"></p>
            </section>
          </div>
        </section>
      </div>
    </section>`;
}

function renderHostAgentPage() {
  const release = hostAgentRelease;
  const version = release && !release.error && typeof release.version === "string"
    ? release.version : null;
  const downloadAvailable = Boolean(release && release.downloadAvailable && release.downloadUrl);
  const downloadStatus = !release
    ? "Checking availability"
    : release.error
      ? "Download information unavailable"
      : downloadAvailable ? "Download available" : "Installer unavailable";
  const downloadStatusClass = downloadAvailable ? "is-connected"
    : release && release.error ? "is-warning" : "";
  const downloadMessage = !release
    ? "Checking the BridgeX backend for the Windows installer."
    : release.error
      ? "Could not load download information. Check your connection and try again."
      : downloadAvailable
        ? "The latest Windows installer is available."
        : "The installer has not been built or published yet.";
  const downloadButton = downloadAvailable
    ? `<a class="button button-primary" href="${escapeHtml(release.downloadUrl)}">Download for Windows (64-bit)</a>`
    : `<button class="button button-primary" type="button" disabled>Download for Windows (64-bit)</button>`;
  const retryDownloadButton = release && release.error
    ? `<button class="button button-secondary" type="button" data-action="retry-host-agent">Retry</button>`
    : "";
  let statusClass = "";
  let statusLabel = "Checking for agent";
  let statusTitle = "Checking for BridgeX Host Agent";
  let statusCopy = "Checking the local BridgeX Agent service. This does not grant remote access.";

  if (hostAgentStatus.state === "connected") {
    statusClass = "is-connected";
    statusLabel = "Agent connected";
    statusTitle = "Ready to Create Session";
    statusCopy = `Agent version ${hostAgentStatus.version} is running and the backend is reachable.`;
  } else if (hostAgentStatus.state === "backend-disconnected") {
    statusClass = "is-warning";
    statusLabel = "Backend disconnected";
    statusTitle = "Agent Disconnected";
    statusCopy = "The Agent is running, but it cannot reach the BridgeX backend. Check the connection and retry.";
  } else if (hostAgentStatus.state === "local-access-blocked") {
    statusClass = "is-warning";
    statusLabel = "Local access blocked";
    statusTitle = "Allow browser access to the local Agent";
    statusCopy = "Your browser blocked local-network access. Allow local-network access for this site in the browser, then try again.";
  } else if (hostAgentStatus.state === "outdated") {
    statusClass = "is-warning";
    statusLabel = "Update required";
    statusTitle = "Update BridgeX Host Agent";
    statusCopy = `Version ${hostAgentStatus.version} is older than the supported version ${release && release.minimumCompatibleVersion || HOST_AGENT_MINIMUM_VERSION}. Download and install the latest release.`;
  } else if (hostAgentStatus.state === "not-running") {
    statusClass = "is-warning";
    statusLabel = "Not running";
    statusTitle = "BridgeX Agent is installed but not running";
    statusCopy = "You confirmed the Agent is installed, but its local status service is not responding. Launch it from the Start menu, then try again.";
  } else if (hostAgentStatus.state === "disconnected") {
    statusClass = "is-warning";
    statusLabel = "Disconnected";
    statusTitle = "BridgeX Agent disconnected";
    statusCopy = "The Agent was detected earlier but is no longer responding. Restart it and retry detection.";
  } else if (hostAgentStatus.state === "foreign-service") {
    statusClass = "is-ended";
    statusLabel = "Port conflict";
    statusTitle = "Another application is using the Agent port";
    statusCopy = "A service answered at 127.0.0.1:43187 but did not identify itself as BridgeX Host Agent. Close that application and retry.";
  } else if (hostAgentStatus.state === "incompatible") {
    statusClass = "is-warning";
    statusLabel = "Incompatible";
    statusTitle = "Update BridgeX Host Agent";
    statusCopy = "The local Agent response is legacy, incomplete, or reports an unsupported API or capabilities. It is not verified for sessions; install the current release.";
  } else if (hostAgentStatus.state === "unverified") {
    statusClass = "is-ended";
    statusLabel = "Could not verify";
    statusTitle = "BridgeX Agent could not be verified";
    statusCopy = "A service responded on the local status port, but it did not identify itself as a compatible BridgeX Host Agent.";
  } else if (hostAgentStatus.state === "not-detected") {
    statusClass = "is-ended";
    statusLabel = "Not detected";
    statusTitle = "BridgeX Agent not detected";
    statusCopy = "Download and install BridgeX Host Agent, then open it once from the Windows Start menu. Keep this page open and it will detect the Agent automatically.";
  }

  const actions = hostAgentStatus.state === "connected"
    ? `<button class="button button-primary" type="button" data-action="create-host-session">Create Session</button>`
    : ["checking", "not-detected", "waiting-installation"].includes(hostAgentStatus.state)
        ? ""
    : hostAgentStatus.state === "outdated"
        ? `<button class="button button-secondary" type="button" data-action="retry-host-agent">Try again</button>`
      : hostAgentStatus.state === "local-access-blocked"
        ? `<button class="button button-secondary" type="button" data-action="retry-host-agent">Try again</button>`
      : hostAgentStatus.state === "not-running" || hostAgentStatus.state === "disconnected" ||
          hostAgentStatus.state === "backend-disconnected"
        ? `<a class="button button-secondary" data-action="launch-host-agent" href="bridgex-agent://background/">Start Agent in Background</a>
           <button class="button button-primary" type="button" data-action="retry-host-agent">Try again</button>`
        : hostAgentStatus.state === "unverified"
            ? `<button class="button button-secondary" type="button" data-action="retry-host-agent">Try again</button>`
            : `<button class="button button-secondary" type="button" data-action="confirm-agent-installed">I installed it — try again</button>
             <a class="button button-quiet" data-action="launch-host-agent" href="bridgex-agent://background/">Start installed Agent</a>`;

  return `
    <section class="page-wrap info-page host-agent-page">
      <div class="page-heading">
        <p class="eyebrow">Host setup</p>
          <h1>Download BridgeX Host Agent</h1>
          <p class="page-description">Install the 64-bit Windows Host Agent for monitor selection, protected screen sharing, and host-approved remote input.</p>
        </div>
        <section class="panel agent-download-card" aria-live="polite">
          <span class="status-pill ${downloadStatusClass}" role="status">${downloadStatus}</span>
          <h2>Windows installer</h2>
          <p class="panel-copy">Current version: <strong>${version ? escapeHtml(version) : release && release.error ? "Unavailable" : "Loading…"}</strong></p>
          <div class="agent-actions">${downloadButton}${retryDownloadButton}</div>
          <p class="agent-download-note" role="status">${downloadMessage}</p>
      </section>
      <section class="panel agent-status-card" aria-live="polite">
        <span class="status-pill ${statusClass}">${escapeHtml(statusLabel)}</span>
        <h2>${escapeHtml(statusTitle)}</h2>
        <p class="panel-copy">${escapeHtml(statusCopy)}</p>
        ${hostAgentStatus.version ? `<p class="agent-version">Detected version: <strong>${escapeHtml(hostAgentStatus.version)}</strong></p>` : ""}
        <div class="agent-actions">${actions}</div>
        ${hostAgentStatus.state === "checking" ? `<p class="agent-poll-note">This page retries detection automatically.</p>` : ""}
        <p class="form-error" data-error="create" role="alert"></p>
      </section>
      <section class="panel">
        <h2>Install on Windows</h2>
        <p class="panel-copy">Supported: Windows 10 and Windows 11 (64-bit)</p>
        <ol class="agent-install-steps">
          <li>Download and run the BridgeX Host Agent installer.</li>
          <li>Complete setup, then open BridgeX Host Agent once from the Windows Start menu. It runs in the background and appears in the system tray.</li>
          <li>Keep the Agent running and return to this page. BridgeX checks the connection automatically; you can then create a session and approve a guest before sharing.</li>
        </ol>
        <div class="notice warning">
          <span class="notice-icon" aria-hidden="true">!</span>
          <span>Only install releases from a BridgeX source you trust. Screen capture starts only after you create a session and approve a guest.</span>
        </div>
      </section>
      <section class="panel">
        <h2>Troubleshooting</h2>
        <ul class="agent-troubleshooting">
          <li>If detection fails after installation, click <strong>Start installed Agent</strong> and retry.</li>
          <li>If the Agent is running but not detected, allow local browser access to <code>127.0.0.1:43187</code> and check that another program is not using that port.</li>
          <li>The <code>bridgex-agent://background/</code> link starts the Agent without opening its dashboard. The tray menu can opt in to starting the Agent with Windows.</li>
          <li>For a hosted BridgeX server, the Agent must be configured for the same backend origin as the website.</li>
        </ul>
      </section>
      <section class="agent-browser-fallback">
        <h2>Continue without the Host Agent</h2>
        <p>Browser-only sharing is unfiltered: guests can see passwords and anything else visible on the chosen screen. Close sensitive content before sharing. Remote control still requires the Host Agent.</p>
        <button class="button button-quiet" type="button" data-action="create-session">Continue in browser (unfiltered)</button>
      </section>
    </section>`;
}

function informationPage(page) {
  const content = {
    "/how-it-works": {
      eyebrow: "A simple, host-approved handoff",
      title: "How BridgeX works",
      intro: "Connect with someone you trust using a temporary pass. The host stays in control of who joins and what they can do.",
      sections: [
        {
          title: "1. Create a pass",
          copy: "The host creates a six-character access code and shares it with the intended helper. An unused code expires after five minutes."
        },
        {
          title: "2. Request to join",
          copy: "The helper enters the code and asks to join. The host sees the individual request and chooses the screen and permission before approving."
        },
        {
          title: "3. Approve and manage access",
          copy: "After approval, the assigned screen is shared. The host can change permissions, pause or revoke control, and end the session at any time."
        }
      ]
    },
    "/help": {
      eyebrow: "BridgeX support",
      title: "Help and common questions",
      intro: "Use these steps to start a session, join as a helper, or troubleshoot a connection.",
      sections: [
        {
          title: "If you need help",
          copy: "Choose “I need help” on the home page and create an access pass. Share its code only with the person you intend to invite, then approve their request."
        },
        {
          title: "If you are helping",
          copy: "Choose “I'm helping,” enter the host's code, and ask to join. The host must approve you before the session starts."
        },
        {
          title: "Screen sharing and control",
          copy: "The host selects an available screen and permission for each guest. Screen sharing is unfiltered, so credentials and other visible content may be seen by guests. Mouse and keyboard input require the Windows Host Agent."
        },
        {
          title: "If a connection does not start",
          copy: "Unused codes expire after five minutes. Ask the host for a new code, confirm the selected screen is available, and check that both computers can reach the same BridgeX server. Some networks require a TURN relay for WebRTC."
        }
      ]
    },
    "/security": {
      eyebrow: "Your session, your choice",
      title: "Security and access",
      intro: "BridgeX is designed around temporary codes and host approval. Review these protections and prototype limitations before use.",
      sections: [
        {
          title: "Host approval is required",
          copy: "A code lets a guest request access; it does not approve them. The host approves or declines each guest and selects the screen and permission."
        },
        {
          title: "Permissions are checked at more than one point",
          copy: "The backend validates the guest's session, approval, assigned screen, controller status, and permission before relaying input. The Electron Host Agent independently checks authorization before applying native input."
        },
        {
          title: "Access can be limited or ended",
          copy: "Unused codes expire after five minutes and approved sessions last up to 60 minutes. The host can pause control, change a guest to View Only, revoke control, or end the session."
        },
        {
          title: "Prototype deployment note",
          copy: "Active session records are held in backend memory and are lost if the server restarts. The current backend also does not restrict CORS origins, so review and harden deployment settings before exposing BridgeX to the public internet."
        }
      ]
    }
  }[page];

  if (!content) {
    return landingPage();
  }

  return `
    <section class="page-wrap info-page">
      <div class="page-heading">
        <p class="eyebrow">${escapeHtml(content.eyebrow)}</p>
        <h1>${escapeHtml(content.title)}</h1>
        <p class="page-description">${escapeHtml(content.intro)}</p>
      </div>
      <div class="info-sections">
        ${content.sections.map(section => `
          <article class="info-card">
            <h2>${escapeHtml(section.title)}</h2>
            <p>${escapeHtml(section.copy)}</p>
          </article>`).join("")}
      </div>
      <div class="info-page-actions">
        <a class="button button-primary" href="#/">Back to BridgeX</a>
      </div>
    </section>`;
}

function getActiveGuestCount(participants) {
  return participants.filter(participant =>
    ["pending", "approved"].includes(participant.status)
  ).length;
}

function canApproveParticipantDisplay(participant) {
  const inventory = getHostDisplayInventory();
  const displayId = pendingDisplaySelections.get(participant.participantId) ||
    defaultDisplayId;
  return screenSharingAvailable && !participant.requiresName &&
    !pendingDisplaySelectionRequests.has(participant.participantId) &&
    (!hasMonitorSelectionApi() || inventory?.selectedDisplayId === displayId) &&
    inventory?.displays.some(display =>
      display.displayId === displayId && display.available
    );
}

function preparePendingHostDisplaySelections(participants) {
  if (!hasMonitorSelectionApi()) {
    return;
  }
  const inventory = getHostDisplayInventory();
  for (const participant of participants) {
    if (participant.status !== "pending" ||
        pendingDisplaySelectionRequests.has(participant.participantId)) {
      continue;
    }
    const displayId = pendingDisplaySelections.get(participant.participantId) ||
      defaultDisplayId;
    const display = inventory?.displays.find(item =>
      item.displayId === displayId && item.available
    );
    if (!display || inventory.selectedDisplayId === displayId) {
      continue;
    }
    pendingDisplaySelectionRequests.add(participant.participantId);
    selectHostDisplay(displayId).then(updateMonitorInventory).catch(error => {
      setFormError("session", `Could not select the screen: ${formatError(error)}`);
    }).finally(() => {
      pendingDisplaySelectionRequests.delete(participant.participantId);
      render();
    });
  }
}

function createPage(session) {
  if (!session || ["expired", "ended"].includes(session.status)) {
    return endedPage(session);
  }

  const participants = Array.isArray(session.participants) ? session.participants : [];
  const pendingParticipants = participants.filter(participant => participant.status === "pending");
  const isConnected = session.status === "approved";
  const timerDuration = isConnected && Number.isFinite(session.startedAt) &&
      session.expiresAt > session.startedAt
    ? session.expiresAt - session.startedAt : 60 * 60 * 1000;
  const timerRemaining = Math.max(0, session.expiresAt - Date.now());
  const timerProgress = Math.max(0, Math.min(100, timerRemaining / timerDuration * 100));
  const inviteLink = `${window.location.href.split("#")[0]}#/join?code=${encodeURIComponent(session.code)}`;
  const stateLabel = pendingParticipants.length ? "Pending"
    : isConnected ? rtcConnectionStatus : "Waiting for connection";
  const hasAvailableDisplay = getHostDisplayInventory()?.displays.some(display =>
    display.available
  );
  const participantCards = participants.map(participant => participant.status === "pending"
    ? `<div class="request-card">
        <h3>${escapeHtml(participant.displayName || participant.label)} is requesting access</h3>
      <p>Participant ID: <code>${escapeHtml(participant.participantId)}</code></p>
      <p>Connection status: ${escapeHtml(participant.status)}</p>
        ${participant.requiresName ? `<p class="form-error" role="status">Waiting for this guest to choose a display name before approval.</p>` : ""}
        <p>Only continue if you recognize and trust this guest. Choose which source to share before approving access.</p>
        ${pendingScreenSelection(participant)}
        ${pendingPermissionSelection(participant)}
        ${!hasAvailableDisplay ? `<p class="form-error" role="status">No available screen was reported by the host.</p>` : ""}
        <p class="form-error" role="alert">Screen sharing is unfiltered. Passwords and other visible content may be seen by the guest.</p>
        ${!hasHostInputBridge() ? `<p class="form-error" role="status">Remote mouse and keyboard control also requires the BridgeX Host Agent.</p>` : ""}
        ${screenSharingAvailable ? "" : `<p class="form-error" role="alert">Screen sharing is unavailable until you restart the backend server. Stop the current server in its terminal, then run <code>npm --prefix backend start</code> from the project folder.</p>`}
        <div class="request-actions">
          <button class="button button-primary button-small" type="button" data-action="allow-request" data-participant-id="${escapeHtml(participant.participantId)}" ${canApproveParticipantDisplay(participant) ? "" : "disabled"}>Allow</button>
          <button class="button button-danger button-small" type="button" data-action="deny-request" data-participant-id="${escapeHtml(participant.participantId)}">Decline</button>
        </div>
      </div>`
    : `<div class="guest-row">
        <strong>${escapeHtml(participant.displayName || participant.label)}</strong>
        <span class="status-pill ${participant.status === "approved" && !participant.requiresName ? "is-connected" :
          ["denied", "ended", "disconnected"].includes(participant.status) ? "is-ended" : ""}"
          ${participant.status === "approved" && !participant.requiresName
            ? `data-peer-status="${escapeHtml(participant.participantId)}"` : ""}>
          ${escapeHtml(participant.requiresName ? "name required"
            : participant.status === "approved" ? "approved - connecting" : participant.status)}
        </span>
        ${participantPermissionControl(participant)}
        ${participantScreenAssignment(participant)}
        ${participantControlActions(participant)}
      </div>`).join("");

  return `
    <section class="page-wrap host-page">
      <div class="page-heading">
        <p class="eyebrow">BridgeX · Host pass</p>
        <h1>${isConnected ? "Your screen is being shared." : "Your access code is ready."}</h1>
        <p class="page-description">${isConnected
          ? "Your screen is shared with the approved guest. The session will end automatically after 60 minutes."
          : "Share this code with someone you trust. Your computer stays protected until you approve their request."}</p>
      </div>

      <section class="panel host-panel">
        <section class="access-ticket" aria-label="BridgeX access pass">
          <div class="access-ticket-main">
            <div class="ticket-heading">
              <div>
                <p class="ticket-brand">BRIDGEX · TEMPORARY ACCESS</p>
                <h2>${isConnected ? "Live support pass" : "Your access pass"}</h2>
              </div>
              ${isConnected ? `
                <div class="session-timer ${timerRemaining <= 5 * 60 * 1000 ? "is-low-time" : ""}"
                  aria-label="Session time remaining">
                  <div class="session-timer-dial">
                    <svg class="session-timer-ring" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
                      <circle class="session-timer-track" cx="50" cy="50" r="44" pathLength="100"></circle>
                      <circle class="session-timer-progress" id="session-timer-progress"
                        cx="50" cy="50" r="44" pathLength="100" stroke-dasharray="100"
                        stroke-dashoffset="${100 - timerProgress}" data-duration="${timerDuration}"></circle>
                    </svg>
                    <strong class="mono session-timer-value" id="countdown">${formatTime(timerRemaining)}</strong>
                  </div>
                  <span class="session-timer-label">Time remaining</span>
                </div>
              ` : `<span class="status-pill rtc-status">${stateLabel}</span>`}
            </div>

            ${isConnected ? `
              <p class="ticket-active-copy">Your approved guest is connected. You can end this session whenever you like.</p>
              <div class="session-meta">
                <span>Session <strong class="mono">${escapeHtml(session.code)}</strong></span>
                <span>Elapsed <strong class="mono" id="session-duration">00:00:00</strong></span>
                <span class="rtc-quality" role="status">Connecting · Unavailable</span>
              </div>
            ` : `
              <div class="ticket-code">
                <span class="ticket-label">Access code</span>
                <strong class="access-code" id="access-code">${escapeHtml(session.code)}</strong>
              </div>
              <div class="ticket-invite">
                <div class="ticket-invite-copy">
                  <span class="ticket-label">Invite link</span>
                  <strong class="mono">${escapeHtml(inviteLink)}</strong>
                </div>
                <button class="button button-quiet button-small" type="button" data-action="copy-link">Copy</button>
              </div>
            `}
          </div>

          ${!isConnected ? `
            <div class="ticket-countdown">
              <div class="ticket-countdown-copy">
                <span class="ticket-label">Code expires in</span>
                <strong class="mono" id="countdown">${formatTime(session.expiresAt - Date.now())}</strong>
              </div>
              <span class="ticket-safe">You approve every request.</span>
            </div>
          ` : ""}
        </section>

        ${participants.length ? `
          <section class="guest-list" aria-label="Guests">
            <h3>Guests <span>(${getActiveGuestCount(participants)}/10)</span></h3>
            ${participantCards}
          </section>` : ""}

        ${isConnected ? `
          <div class="notice">
            <span class="notice-icon" aria-hidden="true">●</span>
            <span><strong>Screen sharing is active.</strong> Each guest is approved individually. Screen content is unfiltered; visible credentials and private content can be seen by guests. You can stop sharing or end the session at any time. <span id="host-control-status">${hasHostInputBridge() ? "Guests can control" : "Remote control unavailable: run the BridgeX Host Agent"}</span></span>
          </div>` : ""}

        <div class="panel-actions">
          ${isConnected
            ? `<button class="button button-secondary" type="button" data-action="show-invite">Invite another guest</button>
              <button class="button button-secondary" type="button"
                data-action="${hostViewOnly ? "resume-global-control" : "pause-global-control"}">
                ${hostViewOnly ? "Resume guest control" : "Pause guest control"}
              </button>
              <button class="button button-secondary" type="button"
                data-action="${hostSessionPaused ? "resume-session" : "pause-session"}">
                ${hostSessionPaused ? "Resume session" : "Pause session"}
              </button>
              <button class="button button-danger" type="button" data-action="revoke-all-control">Revoke all control</button>`
            : `<button class="button button-primary" type="button" data-action="copy-code">Copy code</button>`}
          ${isConnected || pendingParticipants.length || session.status === "waiting" ? `
            <button class="button button-danger" type="button" data-action="end-session">End session</button>` : ""}
        </div>
        ${monitorStatus()}
        <p class="form-error" data-error="session" role="alert"></p>
        <p class="form-error" data-error="copy" role="status"></p>
      </section>
      <div class="back-row"><a class="text-link" href="#/">← Back to home</a></div>
    </section>`;
}

function joinPage(prefilledCode) {
  return `
    <section class="page-wrap">
      <div class="page-heading">
        <p class="eyebrow">Guest · Join a session</p>
        <h1>Enter your access code.</h1>
        <p class="page-description">The service checks the temporary code and sends your request to the host in real time.</p>
      </div>
      <form class="panel" data-form="join">
        <label class="field" for="join-code">
          Access code
          <input class="input" id="join-code" name="code" type="text" maxlength="6"
            placeholder="For example, K7F4M9" value="${escapeHtml(prefilledCode)}"
            autocomplete="one-time-code" required>
        </label>
        <label class="field" for="requested-permission">
          Requested access
          <select class="input" id="requested-permission" name="requestedPermission">
            ${GUEST_PERMISSION_MODES.map(mode =>
              `<option value="${mode.value}">${mode.label}</option>`
            ).join("")}
          </select>
        </label>
        <p class="form-error" data-error="join" role="alert"></p>
        <div class="panel-actions">
          <button class="button button-primary" type="submit">Request to join</button>
          <a class="button button-quiet" href="#/">Cancel</a>
        </div>
        <div class="notice">
          <span class="notice-icon" aria-hidden="true">ⓘ</span>
          <span>Your code is checked by the BridgeX service, and your request is sent to the host in real time.</span>
        </div>
      </form>
    </section>`;
}

function participantNamePrompt(session) {
  if (!session.requiresName) {
    return "";
  }
  return `
    <form class="guest-name-prompt" data-form="participant-name">
      <label class="field" for="participant-name">
        Choose your display name
        <input class="input" id="participant-name" name="name" type="text"
          maxlength="100" autocomplete="name" value="${escapeHtml(session.displayName || "")}"
          aria-describedby="participant-name-help">
      </label>
      <p class="panel-copy" id="participant-name-help">The host uses names to distinguish guests. Enter 1–40 characters; names must be unique in this session.</p>
      <p class="form-error" data-error="participant-name" role="alert"></p>
      <button class="button button-primary button-small" type="submit">Save name</button>
    </form>`;
}

function waitingPage(session) {
  return `
    <section class="page-wrap">
      <div class="page-heading">
        <p class="eyebrow">Guest · Connection request</p>
        <h1>Waiting for the host.</h1>
        <p class="page-description">Your request has been sent. The host must approve it before a session can begin.</p>
      </div>
      <section class="panel">
        ${participantNamePrompt(session)}
        <div class="panel-heading">
          <div>
            <h2>Request sent</h2>
            <p class="panel-copy">Keep this tab open while the host reviews your request.</p>
          </div>
          <span class="status-pill">Pending</span>
        </div>
        <div class="waiting-indicator"><span class="spinner" aria-hidden="true"></span><span>Waiting for host approval…</span></div>
        <div class="detail-row"><span>Access code</span><strong class="mono">${escapeHtml(session.code)}</strong></div>
        <div class="detail-row"><span>Code expires in</span><strong class="mono" id="countdown">${formatTime(session.expiresAt - Date.now())}</strong></div>
        <button class="button button-quiet" type="button" data-action="leave-session">Cancel request and leave</button>
      </section>
    </section>`;
}

function permissionLabel(permission) {
    const mode = GUEST_PERMISSION_MODES.find(item => item.value === permission);
    return mode ? mode.label : "View Only";
}

function renderChatMessages(messages, session) {
  const selfId = session.role === "host" ? "host" : session.participantId;
  return (messages || []).map(message => `
    <article class="chat-message ${message.senderId === selfId ? "is-self" : ""}">
      <div class="chat-message-meta">
        <strong>${escapeHtml(message.senderName || "Participant")}</strong>
        <time datetime="${new Date(message.sentAt).toISOString()}">${formatChatTimestamp(message.sentAt)}</time>
      </div>
      <p>${escapeHtml(message.text)}</p>
    </article>`).join("");
}

function renderSessionTools(session) {
  if (!session || session.status !== "approved" ||
      !["host", "remote"].includes(session.role)) {
    return "";
  }
  const host = session.role === "host";
  const participants = (session.participants || []).filter(participant =>
    participant.status === "approved"
  );
  const messages = Array.isArray(session.messages) ? session.messages : [];

  return `
    <div class="session-tools" aria-label="Session tools">
      <button class="button button-secondary button-small" type="button" data-action="toggle-quick-chat"
        aria-expanded="${quickChatOpen}">
        Quick chat${quickChatUnread ? ` <span class="unread-badge">${quickChatUnread}</span>` : ""}
      </button>
    </div>
    <section class="session-tool-panel quick-chat-panel ${quickChatOpen ? "is-open" : ""}"
      aria-label="Participant quick chat" ${quickChatOpen ? "" : "hidden"}>
      <header class="tool-panel-header">
        <div><h2>Session chat</h2><p>Messages are visible to session participants.</p></div>
        <button class="icon-button" type="button" data-action="toggle-quick-chat" aria-label="Close chat">×</button>
      </header>
      ${host && participants.length > 1 ? `
        <label class="compact-field">Send to
          <select class="input" name="chat-recipient" form="quick-chat-form">
            <option value="">All guests</option>
            ${participants.map(participant =>
              `<option value="${escapeHtml(participant.participantId)}">${escapeHtml(participant.displayName || participant.label)}</option>`
            ).join("")}
          </select>
        </label>` : ""}
      <div class="chat-message-list" id="chat-message-list" aria-live="polite">
        ${messages.length ? renderChatMessages(messages, session) : `<p class="empty-state">No messages yet. Send a message to the other participants.</p>`}
      </div>
      <form class="chat-compose" id="quick-chat-form" data-form="quick-chat">
        <label class="sr-only" for="quick-chat-message">Message</label>
        <input class="input" id="quick-chat-message" name="message" maxlength="1000"
          placeholder="Write a message…" autocomplete="off" required>
        <button class="button button-primary button-small" type="submit">Send</button>
      </form>
      <p class="form-error" data-error="quick-chat" role="status"></p>
    </section>
  `;
}

function renderAIAssistant(session) {
  const messages = readAiMessages();
  return `
    <aside class="ai-assistant ${aiChatOpen ? "is-open" : ""}" aria-label="BridgeX AI assistant">
      ${aiChatOpen ? `
        <section class="ai-chat-window ${aiChatMinimized ? "is-minimized" : ""}">
          <header class="tool-panel-header">
            <div><h2>BridgeX assistant</h2><p>Powered by Gemini</p></div>
            <div class="ai-window-actions">
              <button class="icon-button" type="button" data-action="minimize-ai-chat" aria-label="Minimize assistant">−</button>
              <button class="icon-button" type="button" data-action="close-ai-chat" aria-label="Close assistant">×</button>
            </div>
          </header>
          ${aiChatMinimized ? "" : `
            <div class="ai-message-list" id="ai-message-list" aria-live="polite">
              ${messages.length ? messages.map(message => `
                <article class="ai-message ${message.role === "user" ? "is-user" : "is-assistant"}">
                  <p>${escapeHtml(message.text)}</p>
                </article>`).join("") : `
                <p class="ai-intro">Ask about BridgeX setup, sessions, permissions, or security.</p>
                <div class="ai-suggestions">
                  ${AI_SUGGESTED_QUESTIONS.map(question =>
                    `<button class="suggestion-chip" type="button" data-action="suggest-ai" data-question="${escapeHtml(question)}">${escapeHtml(question)}</button>`
                  ).join("")}
                </div>`}
              ${aiResponsePending ? `<div class="ai-loading" role="status"><span class="spinner"></span>Assistant is responding…</div>` : ""}
            </div>
            <form class="ai-compose" data-form="ai-chat">
              <label class="sr-only" for="ai-chat-message">Ask the assistant</label>
              <input class="input" id="ai-chat-message" name="message" maxlength="500"
                placeholder="Ask a BridgeX question…" autocomplete="off" required>
              <button class="button button-primary button-small" type="submit">Send</button>
            </form>
            <p class="ai-disclaimer">Your recent chat messages are sent to Google Gemini to generate replies.</p>
          `}
        </section>` : ""}
      <button class="ai-fab" type="button" data-action="toggle-ai-chat"
        aria-label="${aiChatOpen ? "Hide" : "Open"} BridgeX assistant" aria-expanded="${aiChatOpen}">
        ${aiChatOpen ? "×" : `
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 5V3m-1 0h2m-9 9H3m18 0h-1" />
            <rect x="4.5" y="7" width="15" height="13" rx="4" />
            <path d="M9 12h.01M15 12h.01M9 16c1.7 1.4 4.3 1.4 6 0" />
          </svg>`}
      </button>
    </aside>`;
}

function readAiMessages() {
  try {
    const messages = JSON.parse(sessionStorage.getItem(AI_CHAT_KEY) || "[]");
    return Array.isArray(messages) ? messages : [];
  } catch (error) {
    console.warn("[AI chat] could not read local chat history:", error);
    return [];
  }
}

function saveAiMessages(messages) {
  sessionStorage.setItem(AI_CHAT_KEY, JSON.stringify(messages.slice(-100)));
}

function clearAiMessages() {
  aiChatGeneration += 1;
  aiResponsePending = false;
  sessionStorage.removeItem(AI_CHAT_KEY);
}

async function requestAssistantReply(messages) {
  const response = await fetch(backendUrl("/api/ai/chat"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ messages: messages.slice(-20) })
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result.error || "The AI service could not respond. Please try again later.");
  }
  const text = result.text;
  if (typeof text !== "string" || !text.trim()) {
    throw new Error("Gemini returned an empty response.");
  }
  return text.trim();
}

async function submitAIMessage(value) {
  const text = String(value || "").trim();
  if (!text || text.length > 500) {
    return;
  }
  const messages = [...readAiMessages(), { role: "user", text }];
  saveAiMessages(messages);
  const generation = aiChatGeneration;
  aiResponsePending = true;
  render();
  try {
    const reply = await requestAssistantReply(messages);
    if (generation === aiChatGeneration) {
      saveAiMessages([...messages, { role: "assistant", text: reply }]);
    }
  } catch (error) {
    console.error("[AI chat] provider request failed:", error);
    if (generation === aiChatGeneration) {
      saveAiMessages([...messages, {
        role: "assistant",
        text: error.message || "The AI service could not respond. Please try again later."
      }]);
    }
  } finally {
    if (generation === aiChatGeneration) {
      aiResponsePending = false;
      render();
    }
  }
}

function remotePage(session) {
    const canAnnotate = session.annotationsEnabled !== false &&
      permissionAllowsInput(session.permission || "view-only", "annotation");
    if (canAnnotate && session.permission === "annotation-only") {
      annotationMode = true;
    } else if (!canAnnotate) {
      annotationMode = false;
    }
  return `
    <section class="remote-page">
      <section class="remote-shell" id="remote-shell">
        ${participantNamePrompt(session)}
        <div class="remote-toolbar">
          <div class="remote-toolbar-left">
            <span class="remote-brand">BridgeX</span>
            <span class="status-pill rtc-status ${rtcStatusClass(rtcConnectionStatus)}">${rtcConnectionStatus}</span>
            <span class="remote-session-code mono">Session ${escapeHtml(session.code)}</span>
            <span class="remote-session-duration mono" id="session-duration">00:00:00</span>
          </div>
          <div class="remote-toolbar-right">
            ${canAnnotate ? `${session.permission === "annotation-only" ? "" :
              `<button class="button button-secondary button-small" type="button" data-action="toggle-annotation">${annotationMode ? "Stop annotating" : "Annotate"}</button>`}
              <select class="input annotation-select" aria-label="Annotation tool" data-action="select-annotation-tool">
                <option value="draw" ${annotationTool === "draw" ? "selected" : ""}>Draw</option>
                <option value="highlight" ${annotationTool === "highlight" ? "selected" : ""}>Highlight</option>
                <option value="pointer" ${annotationTool === "pointer" ? "selected" : ""}>Laser pointer</option>
              </select>
              <select class="input annotation-select" aria-label="Annotation color" data-action="select-annotation-color">
                ${[
                  ["#ff3b30", "Red"], ["#ffd60a", "Yellow"], ["#00c7be", "Teal"],
                  ["#0a84ff", "Blue"], ["#30d158", "Green"], ["#ffffff", "White"]
                ].map(([color, label]) =>
                  `<option value="${color}" ${annotationColor === color ? "selected" : ""}>${label}</option>`
                ).join("")}
              </select>
              <button class="button button-secondary button-small" type="button" data-action="clear-annotations">Clear annotations</button>` : ""}
            ${session.permission === "view-only" && session.sourceControlSupported !== false &&
              session.viewingEnabled !== false &&
              !session.sessionPaused && !session.accessPaused && !session.controlRequest
              ? `<button class="button button-primary button-small" type="button" data-action="request-control">Request control</button>` : ""}
            ${session.controlRequest
              ? `<button class="button button-secondary button-small" type="button" disabled>Control request pending</button>` : ""}
            <button class="button button-secondary button-small" type="button" data-action="fullscreen">Fullscreen</button>
            <button class="button button-danger button-small" type="button" data-action="leave-session">Leave session</button>
          </div>
        </div>
        <div class="screen-view ${annotationMode ? "annotation-active" : ""} ${session.sessionPaused ? "session-paused" : ""}" id="screen-view">
          <div class="fullscreen-target" id="fullscreen-screen">
            <video class="remote-video ${annotationMode ? "annotation-active" : ""}" id="remote-screen" autoplay playsinline muted
              disablePictureInPicture disableRemotePlayback
              controlsList="nodownload nofullscreen noremoteplayback"
              aria-label="Host's shared screen"></video>
            <canvas class="annotation-canvas" id="remote-annotations" aria-hidden="true"></canvas>
            <canvas class="annotation-canvas pointer-canvas" id="remote-pointer" aria-hidden="true"></canvas>
            <div class="fullscreen-handle" id="fullscreen-controls" aria-hidden="true">
              <button class="fullscreen-handle-grip" type="button" aria-label="Fullscreen controls">Remote controls</button>
              <div class="fullscreen-handle-bar">
                <span>Hold Esc to exit fullscreen</span>
                <button class="button button-secondary button-small" type="button" data-action="fullscreen">Exit fullscreen</button>
                <button class="button button-danger button-small" type="button" data-action="leave-session">Leave session</button>
              </div>
            </div>
            <p class="screen-message" id="screen-message">${session.sessionPaused
              ? "The host has paused the session."
              : session.viewingEnabled === false
                ? "The host has disabled viewing for your session."
              : session.screenUnavailable
                ? "The monitor assigned to this guest is unavailable. The host must assign an available monitor."
                : "Waiting for the host to start sharing…"}</p>
            <button class="button button-secondary button-small screen-retry"
              type="button" data-action="retry-webrtc" hidden>Retry connection</button>
          </div>
        </div>
        <div class="remote-status">
          <span id="remote-control-status">${session.sessionPaused
            ? "Host paused the session"
            : session.globalViewOnly
              ? "Host paused remote control (view only)"
            : session.accessPaused
              ? "Host paused your access"
              : session.isController
                ? `Controller: ${permissionLabel(session.permission || "view-only")}`
                : `Permission: ${permissionLabel(session.permission || "view-only")}`}</span>
          <span id="session-warning" hidden></span>
        </div>
      </section>
    </section>`;
}

function endedPage(session) {
  const isExpired = session && session.status === "expired";
  const isActiveSessionExpired = Boolean(isExpired && session.endReason);
  const isDenied = session && session.status === "denied";
  const title = isActiveSessionExpired ? "Your session time expired."
    : isExpired ? "This access code has expired."
    : isDenied ? "The host denied the request."
      : "This session has ended.";
  const message = "You can return home to start a new session.";
  const reason = session && session.endReason ? session.endReason
    : isActiveSessionExpired ? "Your session time expired. Please generate a new code for sharing."
    : isExpired ? "The access code expired before the session was approved."
    : isDenied ? "The host denied your request. No connection was started."
      : "The host or remote user ended the session. The access code is no longer valid.";
  const summary = session && session.role === "host" && session.sessionSummary;
  const summaryParticipants = summary && Array.isArray(summary.participants)
    ? summary.participants : [];

  return `
    <section class="page-wrap">
      <div class="page-heading">
        <p class="eyebrow">Session complete</p>
        <h1>${title}</h1>
        <p class="page-description">${message}</p>
      </div>
      <section class="panel">
        <span class="status-pill is-ended">${isActiveSessionExpired ? "Session expired" : session && session.role === "host" ? "Closed" : isExpired ? "Code expired" : isDenied ? "Request denied" : "Session ended"}</span>
        <div class="notice error">
          <span class="notice-icon" aria-hidden="true">!</span>
          <span>${escapeHtml(reason)}</span>
        </div>
        ${summary ? `
          <section class="session-summary" aria-label="Session summary">
            <div class="panel-heading">
              <div><h2>Session summary</h2><p class="panel-copy">Generated from the session service. No keystrokes or screen activity were recorded.</p></div>
              <button class="button button-secondary button-small" type="button" data-action="download-summary">Print / Save PDF</button>
            </div>
            <dl class="summary-details">
              <div><dt>Session ID</dt><dd class="mono">${escapeHtml(summary.sessionId)}</dd></div>
              <div><dt>Host</dt><dd>${escapeHtml(summary.host && summary.host.label || "Host")}</dd></div>
              <div><dt>Started</dt><dd>${summary.startedAt ? new Date(summary.startedAt).toLocaleString() : "Not approved"}</dd></div>
              <div><dt>Ended</dt><dd>${new Date(summary.endedAt).toLocaleString()}</dd></div>
              <div><dt>Duration</dt><dd class="mono">${formatElapsed(summary.durationMs)}</dd></div>
              <div><dt>Termination</dt><dd>${escapeHtml(summary.status)} by ${escapeHtml(summary.endedBy)}</dd></div>
            </dl>
            <h3>Participants and permissions</h3>
            ${summaryParticipants.length ? `<ul class="summary-participants">
              ${summaryParticipants.map(participant => `
                <li><strong>${escapeHtml(participant.name)}</strong>
                  <span>${escapeHtml(participant.status)}</span>
                  <ul>${(participant.permissionsGranted || []).map(grant =>
                    `<li>${escapeHtml(permissionLabel(grant.permission))}${grant.displayId ? ` · screen ${escapeHtml(grant.displayId)}` : ""} · ${new Date(grant.grantedAt).toLocaleString()}</li>`
                  ).join("") || "<li>No permissions were granted.</li>"}</ul>
                </li>`).join("")}
            </ul>` : `<p class="panel-copy">No participants joined this session.</p>`}
          </section>` : ""}
        <div class="panel-actions">
          <button class="button button-primary" type="button" data-action="open-host-agent">Create a new session</button>
          <a class="button button-quiet" href="#/">Back to home</a>
        </div>
        <p class="form-error" data-error="create" role="alert"></p>
      </section>
    </section>`;
}

function isHostAgentPage(page = currentRoute().page) {
  return page === "/host-agent" || page === "/host-agent-download";
}

async function refreshHostAgentStatus() {
  if (document.hidden || hostAgentCheckPending ||
      !isHostAgentPage() && !hostOnboardingVisible) {
    return;
  }
  hostAgentCheckPending = true;
  try {
    console.info("[Host Agent detection] Checking", HOST_AGENT_HEALTH_URL);
    let response = await fetch(HOST_AGENT_HEALTH_URL, {
      cache: "no-store",
      targetAddressSpace: "local",
      signal: AbortSignal.timeout(1200)
    });
    let responseUrl = HOST_AGENT_HEALTH_URL;
    if (response.status === 404) {
      console.info("[Host Agent detection] Health endpoint not found; probing legacy status endpoint.", {
        url: HOST_AGENT_STATUS_URL,
        httpStatus: response.status
      });
      response = await fetch(HOST_AGENT_STATUS_URL, {
        cache: "no-store",
        targetAddressSpace: "local",
        signal: AbortSignal.timeout(1200)
      });
      responseUrl = HOST_AGENT_STATUS_URL;
    }
    console.info("[Host Agent detection] Connection result", {
      url: responseUrl,
      connected: true,
      httpStatus: response.status
    });
    if (hostAgentLaunchRequested) {
      hostAgentLaunchRequested = false;
      if (hostAgentLaunchTimer) {
        window.clearTimeout(hostAgentLaunchTimer);
        hostAgentLaunchTimer = null;
      }
    }
    let agent = null;
    try {
      agent = await response.json();
    } catch {
      // An unrelated local service may return non-JSON from the health URL.
    }
    const safeAgentResponse = agent && typeof agent === "object" ? {
      agent: typeof agent.agent === "string" ? agent.agent.slice(0, 100) : null,
      applicationId: typeof agent.applicationId === "string"
        ? agent.applicationId.slice(0, 120) : null,
      apiVersion: Number.isInteger(agent.apiVersion) ? agent.apiVersion : null,
      version: typeof agent.version === "string" ? agent.version.slice(0, 40) : null,
      status: typeof agent.status === "string" ? agent.status.slice(0, 40) : null,
      backendStatus: typeof agent.backendStatus === "string"
        ? agent.backendStatus.slice(0, 40) : null,
      backendHealthStatus: typeof agent.backendHealthStatus === "string"
        ? agent.backendHealthStatus.slice(0, 40) : null,
      phase: typeof agent.phase === "string" ? agent.phase.slice(0, 40) : null,
      lastError: agent.lastError && typeof agent.lastError === "object" ? {
        code: typeof agent.lastError.code === "string"
          ? agent.lastError.code.slice(0, 48) : null,
        message: typeof agent.lastError.message === "string"
          ? agent.lastError.message.slice(0, 180) : null
      } : null,
      capabilities: Array.isArray(agent.capabilities)
        ? agent.capabilities.filter(value => typeof value === "string")
          .slice(0, 20).map(value => value.slice(0, 80))
        : []
    } : null;
    console.info("[Host Agent detection] Agent response", {
      url: responseUrl,
      httpStatus: response.status,
      body: safeAgentResponse
    });

    const identityMatches = agent &&
      agent.agent === "BridgeX Host Agent" &&
      agent.applicationId === HOST_AGENT_APPLICATION_ID;
    if (!response.ok || !identityMatches) {
      const reportsLegacyAgent = agent &&
        agent.agent === "BridgeX Host Agent" &&
        Number.isInteger(agent.apiVersion);
      hostAgentStatus = reportsLegacyAgent
        ? {
          state: "incompatible",
          version: typeof agent.version === "string" ? agent.version : undefined
        }
        : { state: "foreign-service" };
      console.warn("[Host Agent detection] Verification result", {
        verified: false,
        reason: !response.ok
          ? "unexpected-http-status"
          : reportsLegacyAgent
            ? "legacy-or-incomplete-agent-identity"
            : "application-identity-mismatch"
      });
    } else {
      const versionComparison = compareHostAgentVersions(
        agent.version,
        hostAgentRelease && hostAgentRelease.minimumCompatibleVersion || HOST_AGENT_MINIMUM_VERSION
      );
      const capabilitiesMatch = HOST_AGENT_REQUIRED_CAPABILITIES.every(capability =>
        Array.isArray(agent.capabilities) && agent.capabilities.includes(capability)
      );
      if (agent.apiVersion !== HOST_AGENT_STATUS_API_VERSION ||
          agent.status !== "running" ||
          versionComparison === null || !capabilitiesMatch) {
        hostAgentStatus = {
          state: agent.status !== "running" && agent.apiVersion === HOST_AGENT_STATUS_API_VERSION
            ? "not-running" : "incompatible",
          version: typeof agent.version === "string" ? agent.version : undefined
        };
        console.warn("[Host Agent detection] Verification result", {
          verified: false,
          reason: "unsupported-api-version-capabilities-or-state"
        });
      } else {
        hostAgentPreviouslyConnected = true;
        hostAgentLaunchRequested = false;
        hostAgentInstallConfirmed = true;
        if (hostAgentLaunchTimer) {
          window.clearTimeout(hostAgentLaunchTimer);
          hostAgentLaunchTimer = null;
        }
        hostAgentStatus = {
          state: versionComparison < 0 ? "outdated" : "connected",
          version: agent.version
        };
        if (hostAgentStatus.state === "connected" &&
            (agent.backendHealthStatus || agent.backendStatus) !== "connected") {
          hostAgentStatus = {
            state: "backend-disconnected",
            version: agent.version
          };
        }
        console.info("[Host Agent detection] Verification result", {
          verified: versionComparison >= 0,
          result: hostAgentStatus.state,
          backendStatus: agent.backendStatus === "connected" ? "connected" : "disconnected",
          backendHealthStatus: (agent.backendHealthStatus || agent.backendStatus) === "connected"
            ? "connected" : "disconnected"
        });
      }
    }
  } catch (error) {
    const localAccessBlocked = error.name === "NotAllowedError" ||
      error.name === "SecurityError" ||
      error.name === "TypeError" ||
      /local network|private network/i.test(error.message || "");
    console.warn("[Host Agent detection] Connection result", {
      url: HOST_AGENT_HEALTH_URL,
      connected: false,
      error: error && error.name ? error.name : "UnknownError",
      localAccessBlocked
    });
    hostAgentStatus = {
      state: localAccessBlocked
        ? "local-access-blocked"
        : hostAgentLaunchRequested
        ? "starting"
        : hostAgentPreviouslyConnected
          ? "disconnected"
          : hostAgentInstallConfirmed
            ? "not-running"
            : "not-detected"
    };
  } finally {
    hostAgentCheckPending = false;
  }

  if (isHostAgentPage() || hostOnboardingVisible) {
    render();
  }
  if (hostSessionRequested && hostAgentStatus.state === "connected" &&
      !hostSessionStarting) {
    hostSessionStarting = true;
    await startSession({ requireAgent: !window.bridgeXHost });
  }
}

async function loadHostAgentRelease() {
  if (hostAgentReleasePending || hostAgentRelease) {
    return;
  }
  hostAgentReleasePending = true;
  try {
    const response = await fetch(backendUrl("/api/host-agent/release"), {
      cache: "no-store",
      credentials: "include"
    });
    if (!response.ok) {
      throw new Error(`Release information returned HTTP ${response.status}.`);
    }
    const release = await response.json();
    if (typeof release.version !== "string" ||
        typeof release.minimumCompatibleVersion !== "string" ||
        typeof release.downloadAvailable !== "boolean") {
      throw new Error("The release information was invalid.");
    }
    let downloadUrl = null;
    if (release.downloadAvailable && typeof release.downloadUrl === "string") {
      const backendOrigin = BACKEND_URL || window.location.origin;
      const parsedUrl = new URL(release.downloadUrl, backendOrigin);
      if (parsedUrl.origin === backendOrigin || parsedUrl.protocol === "https:") {
        downloadUrl = parsedUrl.href;
      }
    }
    hostAgentRelease = {
      ...release,
      downloadAvailable: Boolean(downloadUrl),
      downloadUrl
    };
  } catch (error) {
    hostAgentRelease = {
      version: HOST_AGENT_MINIMUM_VERSION,
      minimumCompatibleVersion: HOST_AGENT_MINIMUM_VERSION,
      downloadAvailable: false,
      error: true
    };
  } finally {
    hostAgentReleasePending = false;
  }

  if (isHostAgentPage() || hostOnboardingVisible) {
    render();
  }
}

function startHostAgentMonitoring() {
  if (!hostAgentPollTimer) {
    hostAgentPollTimer = window.setInterval(
      refreshHostAgentStatus,
      HOST_AGENT_POLL_INTERVAL_MS
    );
    refreshHostAgentStatus();
  }
  loadHostAgentRelease();
}

function render() {
  let session = readSession();
  const { page, query } = currentRoute();
  const isHomePage = page === "/" || (
    !["/create", "/join", "/waiting", "/remote", "/ended",
      "/how-it-works", "/help", "/security"].includes(page) &&
    !isHostAgentPage(page)
  );
  homeNavLink.hidden = isHomePage;
  document.body.classList.toggle("is-remote-view", page === "/remote");
  if (!isHostAgentPage(page) && !hostOnboardingVisible && hostAgentPollTimer) {
    window.clearInterval(hostAgentPollTimer);
    hostAgentPollTimer = null;
  }

  if (page === "/create") {
    if (session && ["ended", "expired"].includes(session.status)) {
      goTo("ended");
      return;
    }
    app.innerHTML = createPage(session);
  } else if (page === "/join") {
    app.innerHTML = joinPage(query.get("code") || "");
  } else if (page === "/waiting") {
    if (!session || session.status === "waiting") {
      goTo("ended");
      return;
    }
    if (session.status === "approved") {
      goTo("remote");
      return;
    }
    if (["denied", "ended", "expired"].includes(session.status)) {
      goTo("ended");
      return;
    }
    app.innerHTML = waitingPage(session);
  } else if (page === "/remote") {
    if (!session || session.status !== "approved") {
      goTo("ended");
      return;
    }
    app.innerHTML = remotePage(session);
  } else if (page === "/ended") {
    app.innerHTML = endedPage(session);
  } else if (isHostAgentPage(page)) {
    app.innerHTML = renderHostAgentPage();
    startHostAgentMonitoring();
  } else if (["/how-it-works", "/help", "/security"].includes(page)) {
    app.innerHTML = informationPage(page);
  } else {
    app.innerHTML = landingPage();
    if (hostOnboardingVisible) {
      startHostAgentMonitoring();
    }
  }

  if (session && session.status === "approved") {
    app.insertAdjacentHTML("beforeend", renderSessionTools(session));
  }
  if (page === "/") {
    app.insertAdjacentHTML("beforeend", renderAIAssistant(session));
  }

  if (session && page === "/create" && session.role === "host") {
    connectSessionSocket("host", session.code, session.expiresAt);
    loadMonitorInventory();
  } else if (session && ["/waiting", "/remote"].includes(page) && session.role === "remote") {
    connectSessionSocket("remote", session.code, session.expiresAt);
  } else if (page === "/ended" && session && session.role === "remote") {
    closeSessionSocket();
  }

  if (session && page === "/remote" && session.role === "remote" && session.status === "approved") {
    attachRemoteVideo();
  }

  updateCountdown(session);
  updateSessionTimer(session);
  updateQualityDisplay();
  const chatList = document.querySelector("#chat-message-list");
  if (chatList && quickChatOpen) {
    chatList.scrollTop = chatList.scrollHeight;
  }
  if (session && session.role === "host" &&
      ["ended", "expired"].includes(session.status) && !session.sessionSummary) {
    fetchSessionSummary(session);
  }
}

function updateCountdown(session) {
  const countdown = document.querySelector("#countdown");
  if (countdown && session && Number.isFinite(session.expiresAt)) {
    const remaining = Math.max(0, session.expiresAt - Date.now());
    countdown.textContent = formatTime(remaining);
    const progress = document.querySelector("#session-timer-progress");
    const timer = countdown.closest(".session-timer");
    if (progress && timer) {
      const duration = Number(progress.dataset.duration);
      const fraction = duration > 0 ? Math.max(0, Math.min(1, remaining / duration)) : 0;
      progress.style.strokeDashoffset = String(100 - fraction * 100);
      timer.classList.toggle("is-low-time", remaining <= 5 * 60 * 1000);
    }
  }
}

function updateSessionTimer(session) {
  const timer = document.querySelector("#session-duration");
  if (!timer) {
    return;
  }
  timer.textContent = session && Number.isFinite(session.startedAt)
    ? formatElapsed(estimatedServerNow() - session.startedAt) : "00:00:00";
}

function qualityFromMetrics(metrics) {
  const measured = Object.values(metrics).filter(Number.isFinite);
  if (!measured.length) {
    return "Unavailable";
  }
  const poor = metrics.rttMs > 400 || metrics.lossPercent > 8 || metrics.jitterMs > 100;
  const fair = metrics.rttMs > 200 || metrics.lossPercent > 3 || metrics.jitterMs > 50;
  const good = metrics.rttMs > 100 || metrics.lossPercent > 1 || metrics.jitterMs > 30;
  return poor ? "Poor" : fair ? "Fair" : good ? "Good" : "Excellent";
}

function updateQualityDisplay() {
  const qualities = [...rtcQualityByConnection.entries()]
    .filter(([connection]) => connection.connectionState === "connected")
    .map(([, quality]) => quality);
  const rank = { Excellent: 0, Good: 1, Fair: 2, Poor: 3, Unavailable: 4 };
  const selected = qualities.sort((a, b) => rank[b.label] - rank[a.label])[0];
  const connectionState = rtcConnectionStatus === "Connected" ? "Connected"
    : ["Disconnected", "Pending", "Waiting for connection"].includes(rtcConnectionStatus)
      ? "Disconnected" : "Reconnecting";
  const label = connectionState === "Connected"
    ? selected ? selected.label : "Unavailable"
    : connectionState;
  const details = connectionState === "Connected" && selected
    ? selected.details : `Connection ${connectionState.toLowerCase()}. Measured WebRTC statistics are unavailable.`;
  document.querySelectorAll(".rtc-quality").forEach(element => {
    element.textContent = `${connectionState} · ${label}`;
    element.title = details;
    element.setAttribute("aria-label", `${connectionState}, quality ${label}. ${details}`);
    element.classList.toggle("is-poor", label === "Poor");
    element.classList.toggle("is-fair", label === "Fair");
    element.classList.toggle("is-connected", connectionState === "Connected");
  });
}

async function sampleConnectionQuality() {
  const connections = sessionSocketRole === "host"
    ? [...hostPeerConnections.values()].map(record => record.connection)
    : peerConnection ? [peerConnection] : [];
  const active = new Set(connections);
  for (const connection of rtcQualityByConnection.keys()) {
    if (!active.has(connection)) {
      rtcQualityByConnection.delete(connection);
      rtcStatsHistory.delete(connection);
    }
  }
  await Promise.all(connections.map(async connection => {
    if (connection.connectionState !== "connected") {
      rtcQualityByConnection.set(connection, {
        label: connection.connectionState === "disconnected" ||
          connection.connectionState === "failed" ? "Disconnected" : "Reconnecting",
        details: `WebRTC state: ${connection.connectionState}.`
      });
      return;
    }
    if (typeof connection.getStats !== "function") {
      rtcQualityByConnection.set(connection, {
        label: "Unavailable",
        details: "This browser does not expose WebRTC statistics."
      });
      return;
    }
    try {
      const report = await connection.getStats();
      let rttMs;
      let jitterMs;
      let packetStats;
      for (const stat of report.values()) {
        if (stat.type === "candidate-pair" &&
            (stat.selected || stat.nominated && stat.state === "succeeded") &&
            Number.isFinite(stat.currentRoundTripTime)) {
          rttMs = stat.currentRoundTripTime * 1000;
        }
        if (stat.type === "inbound-rtp" && (stat.kind === "video" || stat.mediaType === "video")) {
          if (Number.isFinite(stat.jitter)) {
            jitterMs = stat.jitter * 1000;
          }
          packetStats = { id: stat.id, received: stat.packetsReceived, lost: stat.packetsLost };
        }
      }
      const previous = rtcStatsHistory.get(connection) || new Map();
      let lossPercent;
      if (packetStats && Number.isFinite(packetStats.received) && Number.isFinite(packetStats.lost)) {
        const old = previous.get(packetStats.id);
        const received = old ? Math.max(0, packetStats.received - old.received) : packetStats.received;
        const lost = old ? Math.max(0, packetStats.lost - old.lost) : packetStats.lost;
        if (received + lost > 0) {
          lossPercent = lost / (received + lost) * 100;
        }
        previous.set(packetStats.id, packetStats);
      }
      rtcStatsHistory.set(connection, previous);
      const metrics = { rttMs, jitterMs, lossPercent };
      const available = Object.entries(metrics).filter(([, value]) => Number.isFinite(value));
      const details = available.length
        ? available.map(([key, value]) => `${key === "rttMs" ? "RTT" : key === "jitterMs" ? "Jitter" : "Packet loss"}: ${value.toFixed(1)}${key === "lossPercent" ? "%" : " ms"}`).join(" · ")
        : "WebRTC is connected, but this browser did not provide RTT, jitter, or packet-loss measurements.";
      rtcQualityByConnection.set(connection, {
        label: qualityFromMetrics(metrics),
        details
      });
    } catch (error) {
      console.warn("[WebRTC] could not read connection statistics:", error);
      rtcQualityByConnection.set(connection, {
        label: "Unavailable",
        details: "The browser could not read WebRTC connection statistics."
      });
    }
  }));
  updateQualityDisplay();
}

async function fetchSessionSummary(session) {
  if (sessionSummaryRequestPending || !session || !session.code) {
    return;
  }
  sessionSummaryRequestPending = true;
  try {
    const response = await fetch(
      backendUrl(`/api/sessions/${encodeURIComponent(session.code)}/summary`),
      { credentials: "include" }
    );
    if (!response.ok) {
      throw new Error(response.status === 401
        ? "Only the host can view this session summary."
        : "The session summary is not available.");
    }
    const summary = await response.json();
    const current = readSession();
    if (current && current.code === session.code && current.role === "host") {
      saveSession({ ...current, sessionSummary: summary });
      render();
    }
  } catch (error) {
    console.warn("[session-summary] could not load summary:", error);
  } finally {
    sessionSummaryRequestPending = false;
  }
}

function formatError(error) {
  if (!error) {
    return "Unknown error";
  }
  const name = error && typeof error === "object" && error.name ? error.name : "Error";
  const message = error && typeof error === "object" && error.message ? error.message : String(error);
  return `${name}: ${message}`;
}

function setFormError(formName, message) {
  const error = document.querySelector(`[data-error="${formName}"]`);
  if (error) {
    error.textContent = message;
  }
}

function closeSessionSocket() {
  if (sessionSocket) {
    const oldSocket = sessionSocket;
    sessionSocket = null;
    sessionSocketRole = null;
    sessionSocketCode = null;
    oldSocket.disconnect();
  }
}

function routeForSessionStatus(role, status) {
  if (role === "remote") {
    if (status === "pending") {
      goTo("waiting");
    } else if (status === "approved") {
      goTo("remote");
    } else if (["denied", "ended", "expired"].includes(status)) {
      goTo("ended");
    }
  } else if (["ended", "expired"].includes(status)) {
    goTo("ended");
  } else if (currentRoute().page === "/create") {
    render();
  }
}

function updateSocketSession(socket, status, expiresAt, endReason, endedBy, participantState = {}) {
  const session = readSession();
  if (Number.isFinite(participantState.serverNow)) {
    serverClockOffsetMs = participantState.serverNow - Date.now();
  }
  const { serverNow, ...sessionMetadata } = participantState;
  const nextSession = session && session.code === sessionSocketCode
    ? { ...session, status, expiresAt, ...(endReason ? { endReason } : {}),
      ...(endedBy ? { endedBy } : {}), ...sessionMetadata }
    : { code: sessionSocketCode, role: sessionSocketRole, status, expiresAt,
      ...(endReason ? { endReason } : {}), ...(endedBy ? { endedBy } : {}),
      ...sessionMetadata };
  saveSession(nextSession);
  sessionSocketExpiresAt = expiresAt;
  updateHostAgentState();
  if (status === "approved" && sessionSocketRole === "remote") {
    createPeerConnection("remote");
  }
  routeForSessionStatus(sessionSocketRole, status);
  if ((["ended", "expired"].includes(status)) ||
      (status === "denied" && sessionSocketRole === "remote")) {
    if (sessionSocketRole === "host" && hostAgentBridgeMode) {
      hostAgentBridgeConnected = false;
      updateHostAgentState();
      hostAgentBridgeMode = false;
      hostAgentBridgeToken = null;
      hostAgentBridgeVersion = null;
      sessionStorage.removeItem("bridgex-agent-token");
      sessionStorage.removeItem("bridgex-agent-version");
    }
    if (sessionSocketRole === "host") {
      hostAgentExternalAttached = false;
      hostAgentExternalSession = false;
      hostAgentPeerStates.clear();
    }
    cleanupPeerConnection();
    closeSessionSocket();
  }
}

function refreshHostVideoTracks() {
  const session = readSession();
  if (!session || session.role !== "host") {
    return;
  }
  for (const participant of session.participants || []) {
    const record = hostPeerConnections.get(participant.participantId);
    if (!record || participant.status !== "approved") {
      continue;
    }
    const stream = hostDisplayStreams.get(participant.assignedDisplayId);
    const desiredTrack = !hostSessionPaused && participant.viewingEnabled !== false &&
        stream
      ? stream.getVideoTracks().find(track => track.readyState === "live") || null
      : null;
    if (record.activeVideoTrack === desiredTrack) {
      continue;
    }
    record.activeVideoTrack = desiredTrack;
    record.videoTrackChange = (record.videoTrackChange || Promise.resolve())
      .then(() => record.videoSender.replaceTrack(desiredTrack))
      .catch(error => {
        console.error("[WebRTC] could not update a guest's video access:", error);
        setFormError("session", "Could not apply the guest's viewing state.");
        if (record.activeVideoTrack === desiredTrack) {
          record.activeVideoTrack = record.videoSender.track;
        }
      });
  }
}

function applyCredentialProtectionStatus(status) {
  if (!["starting", "ready", "unavailable"].includes(status) ||
      credentialProtectionStatus === status) {
    return;
  }
  credentialProtectionStatus = status;
  if (status !== "ready") {
    credentialRegionsByDisplay.clear();
  }
  for (const capture of hostCapturePipelines.values()) {
    redrawCredentialCapture(capture);
  }
  refreshHostVideoTracks();
  const session = readSession();
  if (session && session.role === "host" && currentRoute().page === "/create") {
    render();
  }
}

function applyCredentialRegions(payload) {
  if (!payload || typeof payload.displayId !== "string" ||
      !Array.isArray(payload.regions) || payload.regions.length > 2000) {
    return;
  }
  const regions = payload.regions.filter(region =>
    region && ["x", "y", "width", "height"].every(key =>
      Number.isFinite(region[key])) &&
    region.x >= 0 && region.y >= 0 &&
    region.width > 0 && region.height > 0 &&
    region.x + region.width <= 1.001 &&
    region.y + region.height <= 1.001
  ).map(region => ({
    x: region.x,
    y: region.y,
    width: region.width,
    height: region.height
  }));
  if (regions.length) {
    credentialRegionsByDisplay.set(payload.displayId, regions);
  } else {
    credentialRegionsByDisplay.delete(payload.displayId);
  }
  const capture = hostCapturePipelines.get(payload.displayId);
  if (capture) {
    redrawCredentialCapture(capture);
  }
}

function updateHostParticipants(participants, status, expiresAt, metadata = {}) {
  const session = readSession();
  if (!session || session.role !== "host" || session.code !== sessionSocketCode) {
    return;
  }
  if (Number.isFinite(metadata.serverNow)) {
    serverClockOffsetMs = metadata.serverNow - Date.now();
  }
  const normalizedParticipants = participants.filter(participant =>
    participant && typeof participant.participantId === "string" &&
    typeof participant.label === "string" && typeof participant.status === "string"
  );
  preparePendingHostDisplaySelections(normalizedParticipants);
  for (const participantId of pendingDisplaySelections.keys()) {
    if (!normalizedParticipants.some(participant =>
      participant.participantId === participantId && participant.status === "pending")) {
      pendingDisplaySelections.delete(participantId);
      pendingDisplaySelectionRequests.delete(participantId);
      pendingPermissionSelections.delete(participantId);
    }
  }
  saveSession({
    ...session,
    status: status || session.status,
    expiresAt: Number.isFinite(expiresAt) ? expiresAt : session.expiresAt,
    ...(Number.isFinite(metadata.startedAt) ? { startedAt: metadata.startedAt } : {}),
    ...(typeof metadata.annotationsEnabled === "boolean"
      ? { annotationsEnabled: metadata.annotationsEnabled } : {}),
    participants: normalizedParticipants
  });
  refreshHostVideoTracks();
  for (const participantId of hostPeerConnections.keys()) {
    if (!normalizedParticipants.some(participant =>
      participant.participantId === participantId && participant.status === "approved")) {
      closeHostPeerConnection(participantId);
    }
  }
  updateHostAgentState();
  if (currentRoute().page === "/create") {
    render();
  }
  updateHostConnectionStatus();
}

function mergeChatHistory(messages) {
  const session = readSession();
  if (!session || !Array.isArray(messages)) {
    return;
  }
  const merged = new Map((session.messages || []).map(message => [message.messageId, message]));
  for (const message of messages) {
    if (message && typeof message.messageId === "string") {
      merged.set(message.messageId, message);
    }
  }
  saveSession({
    ...session,
    messages: [...merged.values()].sort((a, b) => a.sentAt - b.sentAt).slice(-300)
  });
}

function receiveChatMessage(message) {
  const session = readSession();
  if (!session || !message || typeof message.messageId !== "string") {
    return;
  }
  const exists = (session.messages || []).some(item => item.messageId === message.messageId);
  if (exists) {
    return;
  }
  mergeChatHistory([message]);
  const current = readSession();
  const ownId = current.role === "host" ? "host" : current.participantId;
  if (message.senderId !== ownId && !quickChatOpen) {
    quickChatUnread += 1;
  }
  render();
}

function connectSessionSocket(role, code, expiresAt) {
  if (typeof io !== "function") {
    if (!socketClientConnectPending && window.BRIDGEX_SOCKET_CLIENT_READY) {
      socketClientConnectPending = true;
      window.BRIDGEX_SOCKET_CLIENT_READY.then(() => {
        socketClientConnectPending = false;
        connectSessionSocket(role, code, expiresAt);
      }).catch(error => {
        socketClientConnectPending = false;
        setFormError(role === "host" ? "session" : "join", error.message);
      });
      return;
    }
    setFormError(role === "host" ? "session" : "join",
      "The real-time service could not be loaded. Refresh and try again.");
    return;
  }
  if (sessionSocket && sessionSocketRole === role && sessionSocketCode === code) {
    return;
  }

  closeSessionSocket();
  if (role === "remote") {
    updateRtcStatus("Waiting for host approval");
  } else {
    updateRtcStatus("Waiting for guest");
  }
  if (role === "host" && hostAgentBridgeMode) {
    reportHostAgentDiagnostic("socket_connect_attempt", { transport: "auto" });
  }
  const socket = io(BACKEND_URL || undefined, { withCredentials: true });
  sessionSocket = socket;
  sessionSocketRole = role;
  sessionSocketCode = code;
  sessionSocketExpiresAt = expiresAt;

  socket.on("connect", () => {
    if (role === "host" && hostAgentBridgeMode) {
      reportHostAgentDiagnostic("socket_connected", {
        transport: socket.io.engine && socket.io.engine.transport
          ? socket.io.engine.transport.name : "unknown"
      });
    }
    const savedSession = readSession();
    const eventName = role === "host"
      ? hostAgentBridgeMode ? "host:agent-join" : "host:join"
      : role === "remote" && savedSession?.participantId && savedSession?.participantToken
        ? "participant:reconnect" : "request:access";
    const payload = eventName === "host:agent-join"
      ? {
        code,
        token: hostAgentBridgeToken,
        agentVersion: hostAgentBridgeVersion
      }
      : eventName === "participant:reconnect"
      ? { code, participantId: savedSession.participantId, participantToken: savedSession.participantToken }
      : { code, requestedPermission: savedSession && savedSession.requestedPermission || "view-only" };
    const handleJoinResult = (timeoutError, result) => {
      if (sessionSocket !== socket) {
        return;
      }
      if (timeoutError || !result || !result.ok) {
        if (role === "host" && result && ["not_found", "not_authorized", "expired"].includes(result.status)) {
          updateSocketSession(socket, result.status === "expired" ? "expired" : "ended", expiresAt);
          return;
        }
        if (role === "remote" && result && result.status === "expired") {
          updateSocketSession(socket, "expired", expiresAt);
          return;
        }
        const message = timeoutError
          ? "The real-time service did not acknowledge the session within 10 seconds."
          : result && result.status === "session_full"
          ? "This session already has the maximum of 10 guests."
          : result && result.status === "rate_limited"
            ? "Too many attempts. Wait before trying again."
            : result && result.status === "incompatible_agent"
              ? `Update BridgeX Host Agent to version ${hostAgentRelease && hostAgentRelease.minimumCompatibleVersion || HOST_AGENT_MINIMUM_VERSION} or newer, then retry.`
            : role === "host"
              ? "Could not authenticate the host session. Create a new access code."
              : result && result.status === "denied"
                ? "The host denied this request."
                : "This code is no longer available.";
        if (role === "host" && hostAgentBridgeMode) {
          reportHostAgentDiagnostic("session_failed", {
            code: timeoutError ? "timeout" :
              result && result.status === "incompatible_agent" ? "version_too_old" :
              result && result.status === "rate_limited" ? "rate_limited" :
              result && result.status || "session_join_failed",
            message
          });
        }
        setFormError(role === "host" ? "session" : "join", message);
        socket.disconnect();
        return;
      }

      if (role === "host") {
        if (hostAgentBridgeMode) {
          reportHostAgentDiagnostic("session_created");
        }
        screenSharingAvailable = hostAgentExternalSession
          ? result.agentConnected === true
          : result.screenSharing === true;
        hostViewOnly = result.globalViewOnly === true;
        hostSessionPaused = result.sessionPaused === true;
        if (hostAgentBridgeMode) {
          hostAgentBridgeConnected = true;
          updateHostAgentState();
        } else {
          hostAgentExternalAttached = result.agentConnected === true;
          hostAgentExternalSession = hostAgentExternalSession || hostAgentExternalAttached;
          if (hostAgentExternalAttached && Array.isArray(result.displays)) {
            updateMonitorInventory({
              displays: result.displays,
              selectedDisplayId: result.selectedDisplayId || null
            });
          }
        }
        mergeChatHistory(result.messages);
        if (!hostAgentExternalAttached || hostAgentBridgeMode) {
          refreshHostVideoTracks();
          publishHostDisplayInventory(socket).catch(error => {
            setFormError("session", error.message);
          });
        }
      }
      if (role === "remote" && typeof result.participantId === "string") {
        const remoteSession = readSession();
        if (remoteSession && remoteSession.role === "remote") {
          saveSession({
            ...remoteSession,
            participantId: result.participantId,
            participantToken: result.participantToken || remoteSession.participantToken,
            requiresName: result.requiresName === true,
            requestedPermission: result.requestedPermission ||
              remoteSession.requestedPermission || "view-only",
            assignedSourceName: result.assignedSourceName || null,
            assignedSourceType: result.assignedSourceType || null,
            sourceControlSupported: result.sourceControlSupported === true,
            sessionPaused: result.sessionPaused === true,
            startedAt: result.startedAt || null,
            annotationsEnabled: result.annotationsEnabled !== false,
            nextInputSequence: remoteSession.nextInputSequence || 1
          });
          nextGuestInputSequence = Math.max(1, remoteSession.nextInputSequence || 1);
        }
      }
      if (!Array.isArray(result.iceServers) || result.iceServers.length === 0 ||
          !["all", "relay"].includes(result.iceTransportPolicy)) {
        const message = "The backend did not provide a valid WebRTC ICE configuration.";
        logRtcDiagnostic("ice_configuration_error", { role, message });
        setFormError(role === "host" ? "session" : "join", message);
        socket.disconnect();
        return;
      }
      rtcIceServers = result.iceServers;
      rtcIceTransportPolicy = result.iceTransportPolicy;
      const serverTypes = [...new Set(rtcIceServers.flatMap(server => {
        const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
        return urls.filter(url => typeof url === "string")
          .map(url => url.split(":")[0].toLowerCase());
      }))];
      logRtcDiagnostic("ice_servers_configured", {
        role,
        serverTypes,
        serverUrls: safeRtcServerUrls(rtcIceServers),
        iceTransportPolicy: rtcIceTransportPolicy
      });
      sessionSocketExpiresAt = result.expiresAt;
      updateSocketSession(socket, result.status, result.expiresAt, undefined, undefined,
        role === "remote" ? {
          startedAt: result.startedAt || null,
          serverNow: result.serverNow,
          annotationsEnabled: result.annotationsEnabled !== false,
          assignedDisplayId: result.assignedDisplayId || null,
          assignedSourceName: result.assignedSourceName || null,
          assignedSourceType: result.assignedSourceType || null,
          sourceControlSupported: result.sourceControlSupported === true,
          permission: result.permission || "view-only",
          requestedPermission: result.requestedPermission ||
            readSession()?.requestedPermission || "view-only",
          viewingEnabled: result.viewingEnabled !== false,
          accessPaused: result.accessPaused === true,
          isController: result.isController === true,
          globalViewOnly: result.globalViewOnly === true,
          sessionPaused: result.sessionPaused === true,
          nextInputSequence: Math.max(1, readSession()?.nextInputSequence || 1)
        } : {
          startedAt: result.startedAt || null,
          serverNow: result.serverNow,
          annotationsEnabled: result.annotationsEnabled !== false
        });
      if (role === "host" && Array.isArray(result.participants)) {
        updateHostParticipants(result.participants, result.status, result.expiresAt, result);
        if (hostAgentBridgeMode) {
          syncAgentScreenSharing(result.participants).catch(error => {
            console.error("[Agent bridge] Could not sync approved participants:", error);
          });
        }
      }
      if (Array.isArray(result.messages)) {
        mergeChatHistory(result.messages);
      }
      if (role === "remote" && result.status === "approved" &&
          rtcDiagnosticStartedAt === null) {
        rtcDiagnosticStartedAt = performance.now();
        updateRtcStatus("Approved");
      }
      if (role === "remote") {
        processPendingRemoteOffer(socket);
      }
    };
    if (role === "host" && hostAgentBridgeMode) {
      socket.timeout(10000).emit(eventName, payload, handleJoinResult);
    } else {
      socket.emit(eventName, payload, result => handleJoinResult(null, result));
    }
  });

  socket.on("session:update", update => {
    if (sessionSocket !== socket || update.code !== code) {
      return;
    }
    updateSocketSession(socket, update.status, update.expiresAt || sessionSocketExpiresAt,
      update.endReason, update.endedBy, {
        startedAt: update.startedAt,
        serverNow: update.serverNow
      });
  });

  socket.on("session:pause-state", update => {
    if (sessionSocket !== socket || role !== "remote" || !update ||
        typeof update.paused !== "boolean") {
      return;
    }
    const session = readSession();
    if (!session || session.role !== "remote" || session.code !== code) {
      return;
    }
    saveSession({ ...session, sessionPaused: update.paused });
    if (update.paused) {
      showScreenMessage("The host has paused the session.");
      const video = document.querySelector("#remote-screen");
      if (video) {
        video.pause();
      }
    } else {
      showScreenMessage("The host is resuming screen sharing…");
      const video = document.querySelector("#remote-screen");
      if (video) {
        video.play().catch(error => console.warn("[WebRTC] could not resume screen playback:", error));
      }
    }
    const status = document.querySelector("#remote-control-status");
    if (status) {
      status.textContent = update.paused ? "Host paused the session"
        : session.globalViewOnly ? "Host paused remote control (view only)"
          : `Permission: ${permissionLabel(session.permission || "view-only")}`;
    }
    if (currentRoute().page === "/remote") {
      render();
    }
  });

  socket.on("session:participants", update => {
    if (sessionSocket !== socket || role !== "host" || update.code !== code ||
        !Array.isArray(update.participants)) {
      return;
    }
    updateHostParticipants(update.participants, update.status, update.expiresAt, update);
    if (hostAgentBridgeMode) {
      syncAgentScreenSharing(update.participants).catch(error => {
        console.error("[Agent bridge] Could not sync approved participants:", error);
      });
    }
  });

  socket.on("session:agent-state", update => {
    if (sessionSocket !== socket || role !== "host" ||
        typeof (update && update.connected) !== "boolean") {
      return;
    }
    hostAgentExternalAttached = update.connected;
    if (update.connected) {
      hostAgentExternalSession = true;
    }
    screenSharingAvailable = update.connected;
    if (!update.connected) {
      setFormError("session", "The Host Agent disconnected. Screen sharing and remote control are paused until it reconnects.");
    }
    render();
  });

  socket.on("session:display-inventory", update => {
    if (sessionSocket !== socket || role !== "host" ||
        !update || !Array.isArray(update.displays)) {
      return;
    }
    hostAgentExternalAttached = true;
    hostAgentExternalSession = true;
    updateMonitorInventory(update);
  });

  socket.on("session:agent-peer-state", update => {
    if (sessionSocket !== socket || role !== "host" ||
        !update || typeof update.participantId !== "string" ||
        typeof update.state !== "string") {
      return;
    }
    hostAgentPeerStates.set(update.participantId, update.state);
    updateHostConnectionStatus();
  });

  socket.on("session:chat-message", message => {
    if (sessionSocket === socket && message) {
      receiveChatMessage(message);
    }
  });

  socket.on("session:annotation-state", update => {
    if (sessionSocket !== socket || role !== "remote" ||
        typeof (update && update.enabled) !== "boolean") {
      return;
    }
    const session = readSession();
    if (session && session.code === code) {
      saveSession({ ...session, annotationsEnabled: update.enabled });
      if (!update.enabled) {
        annotationDrawing = false;
        annotationMode = false;
      }
      render();
    }
  });

  socket.on("session:annotation", annotation => {
    if (sessionSocket !== socket || !annotation || !annotation.input) {
      return;
    }
    const session = readSession();
    if (!session || annotation.displayId !== session.assignedDisplayId &&
        role === "remote") {
      return;
    }
    if (role === "host") {
      if (window.bridgeXHost &&
          typeof window.bridgeXHost.sendAnnotation === "function") {
        window.bridgeXHost.sendAnnotation(annotation);
      } else {
        console.warn("[annotation] host received an annotation but the Host Agent is unavailable");
      }
    } else if (role === "remote" &&
        annotation.participantId !== session.participantId) {
      renderLocalAnnotation(annotation.input);
    }
  });

  socket.on("session:annotations-clear", () => {
    if (sessionSocket !== socket) {
      return;
    }
    annotationDrawing = false;
    annotationMode = false;
    if (role === "host") {
      if (window.bridgeXHost &&
          typeof window.bridgeXHost.clearAnnotations === "function") {
        window.bridgeXHost.clearAnnotations();
      }
    } else {
      clearLocalAnnotations();
    }
    render();
  });

  socket.on("host:session-summary", summary => {
    if (sessionSocket !== socket || role !== "host" || !summary ||
        summary.sessionId !== code) {
      return;
    }
    const session = readSession();
    if (session && session.role === "host" && session.code === code) {
      saveSession({ ...session, sessionSummary: summary });
      render();
    }
  });

  socket.on("guest:input", async (message, acknowledge = () => {}) => {
    if (sessionSocket !== socket || role !== "host" || !message ||
        typeof message.participantId !== "string" || !message.input) {
      acknowledge({ ok: false, status: "invalid_host_relay" });
      return;
    }
    const session = readSession();
    const participant = session && (session.participants || []).find(item =>
      item.participantId === message.participantId && item.status === "approved"
    );
    const peer = hostPeerConnections.get(message.participantId);
    const inputType = inputPermissionCategory(message.input.type);
    if (!participant || !participant.assignedDisplayId ||
        participant.assignedDisplayId !== message.displayId ||
        participant.accessPaused === true || participant.isController !== true ||
        !peer || peer.connection.connectionState !== "connected" ||
        hostViewOnly || hostSessionPaused ||
        !permissionAllowsInput(participant.permission || "view-only", inputType)) {
      console.warn("[input] rejected a relayed guest input event",
        message.participantId, message.input.type);
      acknowledge({ ok: false, status: "not_authorized" });
      return;
    }
    if (message.input.type === "annotation") {
      if (window.bridgeXHost &&
          typeof window.bridgeXHost.sendAnnotation === "function") {
        window.bridgeXHost.sendAnnotation({
          participantId: message.participantId,
          displayId: message.displayId,
          input: message.input
        });
        acknowledge({ ok: true, status: "dispatched" });
      } else {
        console.warn("[input] annotation ignored because the BridgeX Host Agent is unavailable");
        acknowledge({ ok: false, status: "host_agent_unavailable" });
      }
    } else if (window.bridgeXHost &&
        typeof window.bridgeXHost.sendInput === "function") {
      try {
        const result = await window.bridgeXHost.sendInput({
          participantId: message.participantId,
          displayId: message.displayId,
          sequence: message.sequence,
          input: message.input
        });
        acknowledge(result && typeof result.ok === "boolean"
          ? result : { ok: false, status: "invalid_agent_response" });
      } catch (error) {
        console.error("[input] Host Agent could not execute guest input:", error);
        acknowledge({ ok: false, status: "host_agent_error" });
      }
    } else {
      console.warn("[input] guest control ignored because the BridgeX Host Agent is unavailable");
      acknowledge({ ok: false, status: "host_agent_unavailable" });
      const status = document.querySelector("#host-control-status");
      if (status) {
        status.textContent = "Remote control unavailable: run the BridgeX Host Agent";
      }
    }
  });

  socket.on("participant:update", update => {
    if (sessionSocket !== socket || role !== "remote" || update.code !== code) {
      return;
    }
    const session = readSession();
    if (!session || session.participantId !== update.participantId) {
      return;
    }
    updateSocketSession(socket, update.status, update.expiresAt || sessionSocketExpiresAt,
      update.endReason, undefined, {
        startedAt: update.startedAt,
        serverNow: update.serverNow,
        annotationsEnabled: update.annotationsEnabled,
        requiresName: update.requiresName === true,
        assignedDisplayId: update.assignedDisplayId || null,
        assignedSourceName: update.assignedSourceName || null,
        assignedSourceType: update.assignedSourceType || null,
        sourceControlSupported: update.sourceControlSupported === true,
        permission: update.permission || "view-only",
        accessPaused: update.accessPaused === true,
        viewingEnabled: update.viewingEnabled !== false,
        controlRequest: update.controlRequest || null,
        isController: update.isController === true,
        sessionPaused: update.sessionPaused === true,
        screenUnavailable: update.screenUnavailable === true,
        ...(update.displayName ? { displayName: update.displayName } : {})
      });
    if (update.status === "approved" && rtcDiagnosticStartedAt === null) {
      rtcDiagnosticStartedAt = performance.now();
      rtcCandidateTypesSeen.clear();
      logRtcDiagnostic("approve_received", { role: "remote" });
      updateRtcStatus("Approved");
    }
    processPendingRemoteOffer(socket);
    if (currentRoute().page === "/waiting" || currentRoute().page === "/remote") {
      render();
    }
    if (update.sessionPaused) {
      showScreenMessage("The host has paused the session.");
      sendRemoteInput({ type: "releaseAll" });
    } else if (session.sessionPaused && update.sessionPaused === false) {
      showScreenMessage("The host is resuming screen sharing…");
    } else if (update.screenUnavailable) {
      showScreenMessage("The monitor assigned to this guest is unavailable. The host must assign an available monitor.");
    } else if (update.viewingEnabled === false) {
      showScreenMessage("The host has disabled viewing for your session.");
      sendRemoteInput({ type: "releaseAll" });
    } else if (session.viewingEnabled === false && update.viewingEnabled === true) {
      showScreenMessage("The host is restoring screen viewing…");
    } else if (update.assignedDisplayId && update.assignedDisplayId !== session.assignedDisplayId) {
      showScreenMessage("The host is switching the assigned monitor…");
    }
  });

  socket.on("participant:name-required", update => {
    if (sessionSocket !== socket || role !== "remote" || update.code !== code) {
      return;
    }
    const session = readSession();
    if (!session || session.participantId && session.participantId !== update.participantId) {
      return;
    }
    saveSession({ ...session, participantId: update.participantId, requiresName: true });
    render();
  });

  socket.on("session:warning", update => {
    if (sessionSocket !== socket || update.code !== code) {
      return;
    }
    if (role === "host" && window.bridgeXHost) {
      window.bridgeXHost.notify("session-warning");
    }
  });

  socket.on("session:cursor-mode", update => {
    if (sessionSocket !== socket || role !== "remote" ||
        typeof update.cursorIncluded !== "boolean") {
      return;
    }
    const video = document.querySelector("#remote-screen");
    if (video) {
      video.classList.toggle("host-cursor-visible", update.cursorIncluded);
    }
    console.log("[WebRTC] host cursor capture mode", update.cursorIncluded ? "included" : "omitted");
  });

  socket.on("session:control-state", update => {
    if (sessionSocket !== socket || role !== "remote" ||
        typeof update.viewOnly !== "boolean") {
      return;
    }
    const session = readSession();
    if (session) {
      saveSession({ ...session, globalViewOnly: update.viewOnly });
      if (update.viewOnly) {
        sendRemoteInput({ type: "releaseAll" });
      }
    }
    const status = document.querySelector("#remote-control-status");
    if (status) {
      status.textContent = update.viewOnly
        ? "Host paused remote control (view only)"
        : `Permission: ${permissionLabel(session && session.permission || "view-only")}`;
    }
  });

  socket.on("rtc:offer", offer => {
    receiveRemoteOffer(socket, offer);
  });

  socket.on("rtc:answer", async answer => {
    logRtcDiagnostic("answer_received", { role });
    const record = answer && hostPeerConnections.get(answer.participantId);
    if (sessionSocket !== socket || role !== "host" || !record ||
        answer.displayId !== record.displayId) {
      return;
    }
    try {
      await record.connection.setRemoteDescription({ type: answer.type, sdp: answer.sdp });
      logRtcDiagnostic("remote_description_set", { role: "host", type: "answer" });
      await applyPendingIceCandidates(record.connection, record.pendingIceCandidates);
    } catch (error) {
      logRtcDiagnostic("signaling_error", {
        role: "host",
        stage: "answer",
        errorName: error.name,
        message: error.message
      });
      updateRtcStatus("Disconnected");
      setFormError("session", `Could not complete the screen connection: ${error.message}`);
    }
  });

  socket.on("rtc:ice-candidate", async candidate => {
    if (sessionSocket !== socket) {
      return;
    }
    const participantId = candidate && candidate.participantId;
    const candidatePayload = candidate && {
      candidate: candidate.candidate,
      sdpMid: candidate.sdpMid,
      sdpMLineIndex: candidate.sdpMLineIndex,
      usernameFragment: candidate.usernameFragment
    };
    const record = role === "host" ? hostPeerConnections.get(participantId) : null;
    const connection = role === "host" ? record && record.connection : peerConnection;
    const candidates = role === "host" ? record && record.pendingIceCandidates : pendingIceCandidates;
    if (role === "remote" && participantId !== (readSession() && readSession().participantId)) {
      return;
    }
    if (role === "host" && (!record || candidate.displayId !== record.displayId)) {
      return;
    }
    if (role === "remote" &&
        candidate.displayId !== (readSession() && readSession().assignedDisplayId)) {
      return;
    }
    const candidateDetails = rtcCandidateDetails(candidatePayload.candidate, connection);
    logRtcDiagnostic("ice_candidate_remote_received", {
      role,
      ...candidateDetails,
      complete: candidatePayload.candidate === null
    });
    if (!connection || !connection.remoteDescription) {
      if (candidates) {
        candidates.push(candidatePayload);
        logRtcDiagnostic("ice_candidate_remote_queued", {
          role,
          ...candidateDetails,
          complete: candidatePayload.candidate === null
        });
      }
      return;
    }
    try {
      await connection.addIceCandidate(candidatePayload.candidate === null
        ? null : new RTCIceCandidate(candidatePayload));
      logRtcDiagnostic("ice_candidate_remote_added", {
        role,
        ...candidateDetails,
        complete: candidatePayload.candidate === null
      });
    } catch (error) {
      logRtcDiagnostic("ice_candidate_add_error", {
        role,
        ...candidateDetails,
        errorName: error.name,
        message: error.message
      });
      updateRtcStatus("Disconnected");
      setFormError("session", `Could not apply a network candidate: ${error.message}`);
    }
  });

  socket.on("rtc:restart-request", request => {
    if (sessionSocket !== socket || role !== "host" || !request ||
        typeof request.participantId !== "string" ||
        typeof request.displayId !== "string") {
      return;
    }
    logRtcDiagnostic("ice_restart_received", { role: "host" });
    restartHostPeerConnection(request).catch(error => {
      logRtcDiagnostic("ice_restart_error", {
        role: "host",
        errorName: error.name,
        message: error.message
      });
    });
  });

  socket.on("disconnect", reason => {
    if (sessionSocket === socket && role === "host" && hostAgentBridgeMode) {
      reportHostAgentDiagnostic("socket_disconnected", {
        message: String(reason || "disconnected").slice(0, 180)
      });
    }
    if (sessionSocket === socket && role === "host" && hostAgentBridgeMode) {
      hostAgentBridgeConnected = false;
      updateHostAgentState();
    }
    if (sessionSocket === socket && role === "remote" && peerConnection) {
      updateRtcStatus("Disconnected");
    }
  });

  socket.on("connect_error", error => {
    if (sessionSocket === socket) {
      const message = error && error.message
        ? error.message.slice(0, 180) : "Unknown connection error";
      if (role === "host" && hostAgentBridgeMode) {
        const context = error && error.context && Number.isInteger(error.context.status)
          ? `HTTP ${error.context.status}` : "";
        reportHostAgentDiagnostic("socket_connect_error", {
          code: "socket_error",
          message,
          errorName: error && error.name || "Error",
          errorMessage: message,
          errorCause: error && error.cause
            ? String(error.cause).slice(0, 180) : "",
          description: error && error.description
            ? String(error.description).slice(0, 180) : "",
          context
        });
      }
      setFormError(role === "host" ? "session" : "join",
        `Could not connect to the real-time service: ${message}`);
    }
  });
}

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }

  const temporaryInput = document.createElement("textarea");
  temporaryInput.value = text;
  temporaryInput.setAttribute("readonly", "");
  temporaryInput.style.position = "fixed";
  temporaryInput.style.opacity = "0";
  document.body.append(temporaryInput);
  temporaryInput.select();
  const copied = document.execCommand("copy");
  temporaryInput.remove();

  if (!copied) {
    throw new Error("Clipboard access was not available.");
  }
}

app.addEventListener("submit", async event => {
  const nameForm = event.target.closest('[data-form="participant-name"]');
  if (nameForm) {
    event.preventDefault();
    const input = nameForm.elements.namedItem("name");
    const name = input.value.trim().replace(/\s+/g, " ");
    const error = nameForm.querySelector('[data-error="participant-name"]');
    const submitButton = nameForm.querySelector('[type="submit"]');
    const setNameError = message => {
      error.textContent = message;
    };

    if (!name) {
      setNameError("Enter a display name; it cannot be empty or whitespace.");
      return;
    }
    if (Array.from(name).length > 40) {
      setNameError("Display names must be 40 characters or fewer.");
      return;
    }
    if (!sessionSocket || !sessionSocket.connected) {
      setNameError("The real-time connection is unavailable. Refresh and try again.");
      return;
    }

    submitButton.disabled = true;
    setNameError("");
    sessionSocket.timeout(5000).emit("participant:set-name", {
      name,
      participantToken: readSession()?.participantToken
    }, (timeoutError, result) => {
      if (timeoutError) {
        setNameError("The service did not respond. Try saving your name again.");
        if (submitButton.isConnected) {
          submitButton.disabled = false;
        }
        return;
      }
      if (!result || !result.ok) {
        const message = result && result.status === "duplicate_name"
          ? "That name is already in use by another guest."
          : result && result.status === "invalid_name" && result.reason === "too_long"
            ? "Display names must be 40 characters or fewer."
            : result && result.status === "invalid_name"
              ? "Enter a display name; it cannot be empty or whitespace."
              : result && result.status === "not_required"
                ? "A display name is not required for this session."
                : "Could not save your display name. Refresh and try again.";
        setNameError(message);
        if (submitButton.isConnected) {
          submitButton.disabled = false;
        }
        return;
      }

      const session = readSession();
      if (session && session.participantId) {
        saveSession({
          ...session,
          displayName: result.displayName,
          requiresName: false
        });
      }
      render();
    });
    return;
  }

  const chatForm = event.target.closest('[data-form="quick-chat"]');
  if (chatForm) {
    event.preventDefault();
    const text = new FormData(chatForm).get("message").trim();
    const session = readSession();
    if (!session || !sessionSocket || !sessionSocket.connected) {
      setFormError("quick-chat", "The session messaging connection is unavailable.");
      return;
    }
    const recipient = document.querySelector('[name="chat-recipient"]');
    const payload = {
      text,
      participantToken: session.role === "remote" ? session.participantToken : undefined,
      ...(session.role === "host" && recipient && recipient.value
        ? { recipientId: recipient.value } : {})
    };
    sessionSocket.timeout(5000).emit("session:chat-send", payload, (error, result) => {
      if (error || !result || !result.ok) {
        const status = result && result.status;
        setFormError("quick-chat", error ? "The messaging service did not respond."
          : status === "rate_limited" ? "Please wait before sending another message."
            : status === "invalid_message" ? "Messages must contain up to 1000 supported characters."
              : "Message was not sent. Confirm that you are an approved participant.");
        return;
      }
      mergeChatHistory([result.message]);
      setFormError("quick-chat", "");
      render();
      const input = document.querySelector("#quick-chat-message");
      if (input) {
        input.focus();
      }
    });
    return;
  }

  const aiForm = event.target.closest('[data-form="ai-chat"]');
  if (aiForm) {
    event.preventDefault();
    const text = new FormData(aiForm).get("message").trim();
    await submitAIMessage(text);
    return;
  }

  const form = event.target.closest('[data-form="join"]');
  if (!form) {
    return;
  }

  event.preventDefault();
  const code = new FormData(form).get("code").trim().toUpperCase();
  const requestedPermission = new FormData(form).get("requestedPermission") || "view-only";
  if (!/^[A-Z0-9]{6}$/.test(code)) {
    setFormError("join", "Enter a 6-character access code.");
    return;
  }

  const submitButton = form.querySelector('[type="submit"]');
  submitButton.disabled = true;
  setFormError("join", "");

  try {
    const response = await fetch(backendUrl(`/api/sessions/${encodeURIComponent(code)}`), {
      credentials: "include"
    });
    const result = await response.json();

    if (response.status === 404 || result.status === "not_found") {
      setFormError("join", "That code is invalid or not found.");
      return;
    }
    if (response.status === 410 || result.status === "expired") {
      saveSession({ code, status: "expired", expiresAt: Date.now(), role: "remote" });
      goTo("ended");
      return;
    }
    if (response.status === 409) {
      if (result.status === "denied") {
        saveSession({ code, status: "denied", expiresAt: result.expiresAt, role: "remote" });
        goTo("ended");
        return;
      }
      setFormError("join", result.status === "session_full"
        ? "This session already has the maximum of 10 guests."
        : "This code is no longer available.");
      return;
    }
    if (!response.ok || result.status !== "valid" || !Number.isFinite(result.expiresAt)) {
      throw new Error("The session service could not verify this code.");
    }

    saveSession({
      code,
      status: "waiting",
      expiresAt: result.expiresAt,
      role: "remote",
      requestedPermission,
      nextInputSequence: 1
    });
    connectSessionSocket("remote", code, result.expiresAt);
  } catch (error) {
    setFormError("join", `Could not check the access code: ${error.message}`);
  } finally {
    if (submitButton.isConnected) {
      submitButton.disabled = false;
    }
  }
});

app.addEventListener("change", async event => {
  const select = event.target;
  if (select.matches('[data-action="select-annotation-tool"]')) {
    annotationTool = ["draw", "highlight", "pointer"].includes(select.value)
      ? select.value : "draw";
    return;
  }
  if (select.matches('[data-action="select-annotation-color"]')) {
    const allowedColors = ["#ff3b30", "#ffd60a", "#00c7be", "#0a84ff", "#30d158", "#ffffff"];
    annotationColor = allowedColors.includes(select.value) ? select.value : "#ff3b30";
    return;
  }
  if (select.matches('[data-action="select-request-permission"]')) {
    pendingPermissionSelections.set(select.dataset.participantId, select.value);
    return;
  }
  if (select.matches('[data-action="select-request-monitor"]')) {
    const participantId = select.dataset.participantId;
    pendingDisplaySelections.set(participantId, select.value);
    const display = getHostDisplayInventory()?.displays.find(item =>
      item.displayId === select.value && item.available
    );
    if (display && display.controlSupported === false) {
      pendingPermissionSelections.set(participantId, "view-only");
    }
    if (hasMonitorSelectionApi() &&
        getHostDisplayInventory()?.selectedDisplayId !== select.value) {
      pendingDisplaySelectionRequests.add(participantId);
      render();
      selectHostDisplay(select.value).then(updateMonitorInventory).catch(error => {
        setFormError("session", `Could not select the screen: ${formatError(error)}`);
      }).finally(() => {
        pendingDisplaySelectionRequests.delete(participantId);
        render();
      });
      return;
    }
    render();
    return;
  }
  if (select.matches('[data-action="assign-monitor"]')) {
    await assignHostParticipantDisplay(select);
    return;
  }
  if (select.matches('[data-action="set-permission"]')) {
    const session = readSession();
    const participantId = select.dataset.participantId;
    const permission = select.value;
    const status = document.querySelector(
      `[data-permission-status="${participantId}"]`
    );
    if (!session || session.role !== "host" || !sessionSocket || !sessionSocket.connected) {
      if (status) {
        status.textContent = "The session service is unavailable.";
      }
      return;
    }
    select.disabled = true;
    sessionSocket.timeout(5000).emit("host:set-permission", {
      participantId,
      permission
    }, (error, result) => {
      if (select.isConnected) {
        select.disabled = false;
      }
      if (error || !result || !result.ok) {
        if (status) {
          status.textContent = error ? "The permission change timed out."
            : `Could not change permission: ${result && result.status || "request rejected"}`;
        }
        return;
      }
      if (status) {
        status.textContent = permissionLabel(result.permission);
      }
    });
    return;
  }
});

app.addEventListener("click", async event => {
  const button = event.target.closest("[data-action]");
  if (!button) {
    return;
  }

  const action = button.dataset.action;
  let session = readSession();

  if (action === "retry-webrtc") {
    if (!session || session.role !== "remote" || session.status !== "approved" ||
        !sessionSocket || !sessionSocket.connected || !session.participantId ||
        !session.assignedDisplayId) {
      showScreenMessage("The approved session connection is unavailable. Rejoin and ask the host to approve you again.", true);
      return;
    }
    button.disabled = true;
    rtcDiagnosticStartedAt = performance.now();
    rtcCandidateTypesSeen.clear();
    try {
      const connection = replaceRemotePeerConnection();
      logRtcDiagnostic("ice_restart_requested", { role: "remote" });
      updateRtcStatus("Negotiating");
      showScreenMessage("Restarting the screen connection…");
      await sendSocketSignal(sessionSocket, "rtc:restart-request", {
        participantId: session.participantId,
        displayId: session.assignedDisplayId
      });
      logRtcDiagnostic("ice_restart_accepted", { role: "remote" });
      startRtcConnectionTimeout(connection, "remote");
    } catch (error) {
      logRtcDiagnostic("ice_restart_error", {
        role: "remote",
        errorName: error.name,
        message: error.message
      });
      updateRtcStatus("Disconnected");
      showScreenMessage(`Could not restart the connection: ${error.message}`, true);
    } finally {
      if (button.isConnected) {
        button.disabled = false;
      }
    }
    return;
  }

  if (action === "toggle-quick-chat") {
    quickChatOpen = !quickChatOpen;
    if (quickChatOpen) {
      quickChatUnread = 0;
    }
    render();
    return;
  }

  if (action === "open-host-agent") {
    hostAgentInstallConfirmed = false;
    goTo("host-agent");
    return;
  }

  if (action === "create-host-session") {
    beginHostSessionFromLanding();
    return;
  }

  if (action === "download-host-agent") {
    hostAgentStatus = { state: "waiting-installation" };
    render();
    return;
  }

  if (action === "launch-host-agent") {
    event.preventDefault();
    hostAgentInstallConfirmed = true;
    hostAgentLaunchRequested = true;
    hostAgentStatus = { state: "starting" };
    const launchUrl = button.href;
    console.info("[Host Agent launch] Requesting registered protocol", {
      protocol: "bridgex-agent://background/",
      result: "requested"
    });
    window.location.href = launchUrl;
    startHostAgentMonitoring();
    render();
    if (hostAgentLaunchTimer) {
      window.clearTimeout(hostAgentLaunchTimer);
    }
    hostAgentLaunchTimer = window.setTimeout(() => {
      hostAgentLaunchTimer = null;
      if (!hostAgentLaunchRequested) {
        return;
      }
      hostAgentLaunchRequested = false;
      hostAgentStatus = { state: "not-running" };
      console.warn("[Host Agent launch] No verified local service appeared after protocol launch.");
      render();
    }, 15000);
    return;
  }

  if (action === "retry-host-agent" || action === "confirm-agent-installed") {
    if (action === "confirm-agent-installed") {
      hostAgentInstallConfirmed = true;
    }
    hostAgentStatus = { state: "checking" };
    if (hostAgentRelease && hostAgentRelease.error) {
      hostAgentRelease = null;
    }
    render();
    refreshHostAgentStatus();
    return;
  }

  if (action === "toggle-ai-chat") {
    if (aiChatOpen) {
      clearAiMessages();
    }
    aiChatOpen = !aiChatOpen;
    aiChatMinimized = false;
    render();
    return;
  }

  if (action === "minimize-ai-chat") {
    aiChatMinimized = !aiChatMinimized;
    render();
    return;
  }

  if (action === "close-ai-chat") {
    clearAiMessages();
    aiChatOpen = false;
    aiChatMinimized = false;
    render();
    return;
  }

  if (action === "suggest-ai") {
    await submitAIMessage(button.dataset.question);
    return;
  }

  if (action === "download-summary") {
    window.print();
    return;
  }

  if (action === "clear-annotations" && session) {
    if (session.role === "remote") {
      clearLocalAnnotations();
      sendRemoteAnnotation({ type: "annotation", action: "clear" });
    }
    return;
  }

  if (action === "request-control" && session && session.role === "remote") {
    if (!sessionSocket || !sessionSocket.connected) {
      setFormError("session", "The real-time connection is unavailable.");
      return;
    }
    sessionSocket.timeout(5000).emit("guest:request-control", {
      participantToken: readSession()?.participantToken
    }, (error, result) => {
      if (error || !result || !result.ok) {
        setFormError("session", result && result.status === "not_authorized"
          ? "The host has paused or cannot authorize your access."
          : "Could not request control.");
      }
    });
    return;
  }

  if (action === "toggle-annotation" && session && session.role === "remote" &&
      session.annotationsEnabled !== false) {
    annotationMode = !annotationMode;
    const video = document.querySelector("#remote-screen");
    const screenView = document.querySelector("#screen-view");
    if (video) {
      video.classList.toggle("annotation-active", annotationMode);
    }
    if (screenView) {
      screenView.classList.toggle("annotation-active", annotationMode);
    }
    button.textContent = annotationMode ? "Stop annotating" : "Annotate";
    return;
  }

  if (action === "create-session") {
    await startSession();
    return;
  }

  if (action === "refresh-monitors") {
    loadMonitorInventory(true);
    return;
  }

  if (action === "show-invite" && session && session.role === "host" &&
      session.status === "approved") {
    const inviteLink = `${window.location.href.split("#")[0]}#/join?code=${encodeURIComponent(session.code)}`;
    const invitePanel = document.createElement("div");
    invitePanel.className = "active-invite";
    invitePanel.innerHTML = `
      <div class="code-box">
        <strong class="access-code" id="access-code">${escapeHtml(session.code)}</strong>
        <button class="button button-quiet button-small" type="button" data-action="copy-code">Copy code</button>
      </div>
      <div class="detail-row">
        <span>Invite link</span>
        <strong class="mono">${escapeHtml(inviteLink)}</strong>
      </div>
      <button class="button button-secondary button-small" type="button" data-action="copy-link">Copy invite link</button>`;
    button.replaceWith(invitePanel);
    return;
  }

  if ((action === "allow-request" || action === "deny-request") &&
      session && session.role === "host" &&
      session.participants && session.participants.some(participant =>
        participant.participantId === button.dataset.participantId &&
        participant.status === "pending")) {
    const participantId = button.dataset.participantId;
    if (action === "allow-request") {
      button.disabled = true;
      const screenSelect = document.querySelector(
        `[data-action="select-request-monitor"][data-participant-id="${participantId}"]`
      );
      const displayId = pendingDisplaySelections.get(participantId) ||
        screenSelect && screenSelect.value;
      const permissionSelect = document.querySelector(
        `[data-action="select-request-permission"][data-participant-id="${participantId}"]`
      );
      const permission = pendingPermissionSelections.get(participantId) ||
        permissionSelect && permissionSelect.value || "view-only";
      const availableDisplay = getHostDisplayInventory()?.displays.some(display =>
        display.displayId === displayId && display.available
      );
      if (hostAgentExternalSession) {
        if (!hostAgentExternalAttached || !sessionSocket || !sessionSocket.connected) {
          setFormError("session", "The background Host Agent is disconnected. Retry after it reconnects.");
          button.disabled = false;
          return;
        }
        try {
          await sendSocketSignal(sessionSocket, "host:decision", {
            decision: "allow",
            participantId,
            displayId,
            permission
          });
          rtcDiagnosticStartedAt = performance.now();
          rtcCandidateTypesSeen.clear();
          logRtcDiagnostic("approve_received", { role: "host" });
          updateRtcStatus("Approved");
        } catch (error) {
          setFormError("session", error.message);
          if (button.isConnected) {
            button.disabled = false;
          }
        }
        return;
      }
      let stream;
      try {
        if (!displayId || !availableDisplay) {
          throw new Error("Choose an available screen for this guest before approving.");
        }
        const inventoryRequest = publishHostDisplayInventory();
        const captureRequest = captureHostDisplay(displayId);
        const results = await Promise.all([inventoryRequest, captureRequest]);
        stream = results[1];
      } catch (error) {
        setFormError("session", `Could not start screen sharing: ${formatError(error)}`);
        if (button.isConnected) {
          button.disabled = false;
        }
        return;
      }
      await startHostScreenShare(button, stream, participantId, displayId, permission);
      return;
    }

    if (!sessionSocket || !sessionSocket.connected) {
      setFormError("session", "The real-time connection is unavailable. Refresh this page to reconnect.");
      return;
    }

    sendSocketSignal(sessionSocket, "host:decision", {
      decision: "deny",
      participantId
    }).catch(error => {
      setFormError("session", error.message);
    });

    return;
  }

  if (session && session.role === "host" &&
      ["approve-control-request", "reject-control-request", "transfer-control",
       "revoke-control", "pause-access", "resume-access", "terminate-access",
       "toggle-viewing", "revoke-all-control", "pause-global-control",
       "resume-global-control", "pause-session", "resume-session"].includes(action)) {
    const participantId = button.dataset.participantId;
    if ((!participantId && action !== "revoke-all-control" &&
        action !== "pause-global-control" && action !== "resume-global-control" &&
        action !== "pause-session" && action !== "resume-session") ||
        !sessionSocket || !sessionSocket.connected) {
      setFormError("session", "The real-time connection is unavailable.");
      return;
    }
    let eventName;
    let payload = participantId ? { participantId } : {};
    if (action === "approve-control-request") {
      eventName = "host:control-request-decision";
      payload.decision = "approve";
      payload.permission = "full-control";
    } else if (action === "reject-control-request") {
      eventName = "host:control-request-decision";
      payload.decision = "reject";
    } else if (action === "transfer-control") {
      eventName = "host:transfer-control";
      payload.permission = "full-control";
    } else if (action === "revoke-control") {
      eventName = "host:revoke-control";
    } else if (action === "pause-access" || action === "resume-access") {
      eventName = "host:pause-access";
      payload.resume = action === "resume-access";
    } else if (action === "toggle-viewing") {
      eventName = "host:set-viewing";
      payload.enabled = button.dataset.enabled === "true";
    } else if (action === "revoke-all-control") {
      eventName = "host:revoke-all-control";
    } else if (action === "pause-global-control" || action === "resume-global-control") {
      eventName = "host:control-state";
      payload.viewOnly = action === "pause-global-control";
    } else if (action === "pause-session" || action === "resume-session") {
      eventName = "host:session-state";
      payload.paused = action === "pause-session";
    } else {
      eventName = "session:end";
    }
    sessionSocket.timeout(5000).emit(eventName, payload, (error, result) => {
      if (error || !result || !result.ok) {
        setFormError("session", result && result.status
          ? `Could not update guest access: ${result.status}`
          : "Could not update guest access.");
        return;
      }
      if (action === "pause-global-control" || action === "resume-global-control") {
        hostViewOnly = action === "pause-global-control";
        updateHostAgentState();
        render();
      } else if (action === "pause-session" || action === "resume-session") {
        hostSessionPaused = action === "pause-session";
        const currentSession = readSession();
        if (currentSession) {
          saveSession({ ...currentSession, sessionPaused: hostSessionPaused });
        }
        refreshHostVideoTracks();
        updateHostAgentState();
        render();
      }
    });
    return;
  }

  if (action === "fullscreen") {
    const target = document.querySelector("#fullscreen-screen");
    if (!target) {
      setFormError("session", "The screen viewer is unavailable.");
      return;
    }
    try {
      if (document.fullscreenElement === target) {
        await document.exitFullscreen();
      } else {
        const video = document.querySelector("#remote-screen");
        if (video) {
          video.focus();
        }
        await target.requestFullscreen();
      }
    } catch (error) {
      setFormError("session", `Could not enter fullscreen: ${error.message}`);
    }
    return;
  }

  if ((action === "end-session" || action === "leave-session") && session &&
      ["waiting", "pending", "approved", "denied"].includes(session.status)) {
    button.disabled = true;
    if (!sessionSocket || !sessionSocket.connected) {
      setFormError("session", "The real-time connection is unavailable. Refresh this page to reconnect.");
      button.disabled = false;
      return;
    }

    sessionSocket.emit("session:end", {
      endedBy: session.role,
      participantToken: session.role === "remote" ? session.participantToken : undefined
    }, result => {
      if (!result || !result.ok) {
        setFormError("session", "The session has already ended or the connection was lost.");
        if (button.isConnected) {
          button.disabled = false;
        }
      }
    });
    return;
  }

  if (action === "copy-code" || action === "copy-link") {
    const value = action === "copy-code"
      ? session && session.code
      : `${window.location.href.split("#")[0]}#/join?code=${encodeURIComponent(session ? session.code : "")}`;

    if (!value) {
      setFormError("copy", "No active session code is available to copy.");
      return;
    }

    try {
      await copyText(value);
      setFormError("copy", action === "copy-code" ? "Access code copied." : "Invite link copied.");
    } catch (error) {
      setFormError("copy", `Could not copy to clipboard: ${error.message}`);
    }
  }
});

document.addEventListener("fullscreenchange", () => {
  updateFullscreenHandle();
  const video = document.querySelector("#remote-screen");
  if (video) {
    resizeAnnotationCanvas(video);
  }
});
window.addEventListener("resize", () => {
  const video = document.querySelector("#remote-screen");
  if (video) {
    resizeAnnotationCanvas(video);
  }
});

function handleHostViewOnly(value) {
  hostViewOnly = value === true;
  const session = readSession();
  if (session && session.role === "host" && sessionSocket && sessionSocket.connected) {
    sessionSocket.emit("host:control-state", { viewOnly: hostViewOnly });
  }
  const status = document.querySelector("#host-control-status");
  if (status) {
    status.textContent = hostViewOnly ? "Guest control paused (view only)" : "Guest can control";
  }
}

function handleHostForceEnd(data) {
  const session = readSession();
  if (!session || session.role !== "host" ||
      !["waiting", "approved"].includes(session.status)) {
    return;
  }
  const reason = data && data.reason
    ? `Session ended because ${data.reason}.` : null;
  if (sessionSocket && sessionSocket.connected) {
    sessionSocket.emit("session:end", { endedBy: "host" }, result => {
      if (!result || !result.ok) {
        setFormError("session", "The session could not be ended cleanly.");
      }
    });
  } else {
    updateSocketSession(sessionSocket, "ended", session.expiresAt, reason, "host");
  }
}

window.bridgeXRunAgentDiagnosticTest = (testName, selectedDisplayId) =>
  runAgentDiagnosticTest(testName, selectedDisplayId);

if (window.bridgeXHost) {
  if (typeof window.bridgeXHost.onCreateAgentSession === "function") {
    window.bridgeXHost.onCreateAgentSession(() => {
      if (hostSessionStarting) {
        return;
      }
      const currentSession = readSession();
      if (currentSession && currentSession.role === "host" &&
          ["waiting", "approved"].includes(currentSession.status)) {
        goTo("create");
        render();
        return;
      }
      hostAgentBridgeMode = false;
      hostAgentBridgeConnected = false;
      hostAgentBridgeToken = null;
      hostAgentBridgeVersion = null;
      hostAgentExternalAttached = false;
      hostAgentExternalSession = false;
      hostSessionStartError = "";
      hostSessionStartTimedOut = false;
      hostSessionRequested = false;
      hostOnboardingVisible = false;
      hostSessionStarting = true;
      sessionStorage.removeItem("bridgex-agent-token");
      sessionStorage.removeItem("bridgex-agent-version");
      goTo("");
      render();
      startSession({ requireAgent: false });
    });
  }
  if (typeof window.bridgeXHost.onCredentialProtectionStatus === "function") {
    window.bridgeXHost.onCredentialProtectionStatus(applyCredentialProtectionStatus);
  }
  if (typeof window.bridgeXHost.onCredentialRegions === "function") {
    window.bridgeXHost.onCredentialRegions(applyCredentialRegions);
  }
  if (typeof window.bridgeXHost.getCredentialProtectionStatus === "function") {
    window.bridgeXHost.getCredentialProtectionStatus()
      .then(applyCredentialProtectionStatus)
      .catch(() => applyCredentialProtectionStatus("unavailable"));
  }
  if (typeof window.bridgeXHost.onAgentAttach === "function") {
    window.bridgeXHost.onAgentAttach(async handoff => {
      reportHostAgentDiagnostic("session_create_requested");
      try {
        if (!handoff || typeof handoff.agentVersion !== "string" ||
            !/^\d+\.\d+\.\d+$/.test(handoff.agentVersion) ||
            typeof handoff.code !== "string" ||
            !/^[A-Z0-9]{6}$/.test(handoff.code) ||
            typeof handoff.token !== "string" ||
            !/^[a-f0-9]{64}$/i.test(handoff.token)) {
          throw new Error("The Host Agent did not provide a valid version.");
        }
        if (!handoff.sessionInfo ||
            !["valid", "approved"].includes(handoff.sessionInfo.status) ||
            !Number.isFinite(handoff.sessionInfo.expiresAt)) {
          throw new Error("The Agent did not provide verified session details.");
        }
        const sessionInfo = handoff.sessionInfo;
        hostAgentBridgeMode = true;
        hostAgentBridgeToken = handoff.token;
        hostAgentBridgeVersion = handoff.agentVersion;
        sessionStorage.setItem("bridgex-agent-token", handoff.token);
        sessionStorage.setItem("bridgex-agent-version", handoff.agentVersion);
        saveSession({
          code: handoff.code,
          status: sessionInfo.status === "approved" ? "approved" : "waiting",
          expiresAt: sessionInfo.expiresAt,
          role: "host"
        });
        goTo("create");
        render();
      } catch (error) {
        const errorMessage = error && error.message
          ? error.message.slice(0, 180) : "Could not load the requested session.";
        const errorCause = error && error.cause
          ? typeof error.cause === "string"
            ? error.cause.slice(0, 180)
            : [
              error.cause.code,
              error.cause.name,
              error.cause.message
            ].filter(value => typeof value === "string").join(": ").slice(0, 180)
          : "";
        reportHostAgentDiagnostic("session_failed", {
          code: error && error.name === "TimeoutError" ? "timeout" : "backend_error",
          message: errorMessage,
          stage: "handoff_validation",
          url: `${BACKEND_URL || window.location.origin}/api/sessions/:code`,
          errorName: error && error.name || "Error",
          errorMessage,
          errorCause
        });
        console.error("[Agent bridge] Could not attach to the website-created session:", error);
        hostAgentBridgeMode = true;
        hostAgentBridgeConnected = false;
        hostAgentBridgeToken = null;
        hostAgentBridgeVersion = null;
        sessionStorage.removeItem("bridgex-agent-token");
        sessionStorage.removeItem("bridgex-agent-version");
        window.bridgeXHost.setSessionState({
          approved: false,
          pending: false,
          connected: false,
          agentBridge: true,
          code: handoff.code,
          status: "ended",
          participants: []
        });
      }
    });
  }
  if (typeof window.bridgeXHost.onDisplaysChanged === "function") {
    window.bridgeXHost.onDisplaysChanged(updateMonitorInventory);
  }
  if (hasMonitorSelectionApi()) {
    loadMonitorInventory();
  }
  if (typeof window.bridgeXHost.onViewOnly === "function") {
    window.bridgeXHost.onViewOnly(handleHostViewOnly);
  }
  if (typeof window.bridgeXHost.onForceEnd === "function") {
    window.bridgeXHost.onForceEnd(handleHostForceEnd);
  }
}

window.addEventListener("blur", () => {
  const session = readSession();
  if (session && session.role === "remote") {
    sendRemoteInput({ type: "releaseAll" });
  }
});

window.addEventListener("hashchange", render);
window.addEventListener("beforeunload", cleanupPeerConnection);
window.setInterval(() => {
  const session = readSession();
  updateCountdown(session);
  updateSessionTimer(session);
}, 500);
window.setInterval(() => sampleConnectionQuality(), 5000);

render();
