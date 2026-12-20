const { contextBridge, ipcRenderer } = require("electron");

const phases = new Set([
  "idle", "attach_received", "creating_session", "connecting_socket", "ready", "error"
]);

contextBridge.exposeInMainWorld("bridgeXAgent", {
  createSession() {
    ipcRenderer.send("bridgex:create-agent-session");
  },
  openDevTools() {
    ipcRenderer.send("bridgex:agent-open-devtools");
  },
  copyDiagnostics() {
    ipcRenderer.send("bridgex:copy-agent-diagnostics");
  },
  onDiagnostics(callback) {
    if (typeof callback !== "function") {
      return () => {};
    }
    const listener = (_event, state) => {
      if (!state || typeof state !== "object" ||
          typeof state.backendUrl !== "string" ||
          !phases.has(state.phase) ||
          !["connected", "disconnected"].includes(state.backendStatus) ||
          !["connected", "disconnected"].includes(state.backendHealthStatus) ||
          typeof state.rtcStatus !== "string" ||
          typeof state.logPath !== "string") {
        return;
      }
      const lastError = state.lastError &&
        typeof state.lastError.code === "string" &&
        typeof state.lastError.message === "string"
        ? {
          code: state.lastError.code.slice(0, 48),
          message: state.lastError.message.slice(0, 180)
        } : null;
      callback({
        backendUrl: state.backendUrl.slice(0, 200),
        backendStatus: state.backendStatus,
        backendHealthStatus: state.backendHealthStatus,
        phase: state.phase,
        rtcStatus: state.rtcStatus.slice(0, 180),
        lastError,
        logPath: state.logPath.slice(0, 400)
      });
    };
    ipcRenderer.on("bridgex:agent-diagnostics", listener);
    return () => ipcRenderer.removeListener("bridgex:agent-diagnostics", listener);
  }
});
