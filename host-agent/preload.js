const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("bridgeXHost", {
  setSessionState(state) {
    ipcRenderer.send("bridgex:session-state", state);
  },
  reportAgentDiagnostic(event, details = {}) {
    const allowedEvents = [
      "session_create_requested",
      "socket_connect_attempt",
      "socket_connected",
      "socket_connect_error",
      "session_created",
      "session_failed",
      "socket_disconnected"
    ];
    if (!allowedEvents.includes(event)) {
      return;
    }
    const report = { event };
    for (const key of [
      "code", "message", "description", "context", "transport", "stage",
      "url", "errorName", "errorMessage", "errorCause"
    ]) {
      if (typeof details[key] === "string") {
        report[key] = details[key].replace(/[\r\n\t]/g, " ").slice(0, 180);
      }
    }
    for (const key of ["httpStatus", "durationMs"]) {
      if (Number.isInteger(details[key]) && details[key] >= 0) {
        report[key] = details[key];
      }
    }
    ipcRenderer.send("bridgex:agent-diagnostic", report);
  },
  onCreateAgentSession(callback) {
    if (typeof callback !== "function") {
      return () => {};
    }
    const listener = () => callback();
    ipcRenderer.on("bridgex:create-fallback-session", listener);
    return () => ipcRenderer.removeListener("bridgex:create-fallback-session", listener);
  },
  sendInput(input) {
    return ipcRenderer.invoke("bridgex:input", input);
  },
  sendAnnotation(annotation) {
    ipcRenderer.send("bridgex:annotation", annotation);
  },
  clearAnnotations() {
    ipcRenderer.send("bridgex:clear-annotations");
  },
  reportCaptureSettings(settings) {
    ipcRenderer.send("bridgex:capture-settings", settings);
  },
  getDisplays() {
    return ipcRenderer.invoke("bridgex:get-displays");
  },
  selectDisplay(displayId) {
    return ipcRenderer.invoke("bridgex:select-display", displayId);
  },
  getCredentialProtectionStatus() {
    return ipcRenderer.invoke("bridgex:credential-protection-status");
  },
  onCredentialProtectionStatus(callback) {
    if (typeof callback !== "function") {
      return () => {};
    }
    const listener = (_event, status) => {
      if (["starting", "ready", "unavailable"].includes(status)) {
        callback(status);
      }
    };
    ipcRenderer.on("bridgex:credential-protection-status", listener);
    return () => ipcRenderer.removeListener("bridgex:credential-protection-status", listener);
  },
  onCredentialRegions(callback) {
    if (typeof callback !== "function") {
      return () => {};
    }
    const listener = (_event, payload) => {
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
      callback({ displayId: payload.displayId, regions });
    };
    ipcRenderer.on("bridgex:credential-regions", listener);
    return () => ipcRenderer.removeListener("bridgex:credential-regions", listener);
  },
  onAgentAttach(callback) {
    if (typeof callback !== "function") {
      return () => {};
    }
    const listener = (_event, session) => {
      if (session && typeof session.code === "string" &&
          /^[A-Z0-9]{6}$/.test(session.code) &&
          typeof session.token === "string" &&
          /^[a-f0-9]{64}$/i.test(session.token)) {
        callback({
          code: session.code,
          token: session.token,
          sessionInfo: session.sessionInfo &&
            ["valid", "approved"].includes(session.sessionInfo.status) &&
            Number.isFinite(session.sessionInfo.expiresAt)
            ? {
              status: session.sessionInfo.status,
              expiresAt: session.sessionInfo.expiresAt
            } : null,
          agentVersion: typeof session.agentVersion === "string" &&
            /^\d+\.\d+\.\d+$/.test(session.agentVersion)
            ? session.agentVersion : null
        });
      }
    };
    ipcRenderer.on("bridgex:attach-session", listener);
    return () => ipcRenderer.removeListener("bridgex:attach-session", listener);
  },
  onDisplaysChanged(callback) {
    if (typeof callback !== "function") {
      return () => {};
    }
    const listener = (_event, inventory) => callback(inventory);
    ipcRenderer.on("bridgex:displays-changed", listener);
    return () => ipcRenderer.removeListener("bridgex:displays-changed", listener);
  },
  notify(type) {
    if (type === "session-warning") {
      ipcRenderer.send("bridgex:notify", type);
    }
  },
  onViewOnly(callback) {
    if (typeof callback === "function") {
      ipcRenderer.on("bridgex:view-only", (_event, value) => callback(value === true));
    }
  },
  onForceEnd(callback) {
    if (typeof callback === "function") {
      ipcRenderer.on("bridgex:force-end", (_event, data) => callback(data));
    }
  }
});
