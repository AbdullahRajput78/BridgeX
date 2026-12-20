const { contextBridge, ipcRenderer } = require("electron");

const phases = new Set([
  "idle", "attach_received", "creating_session", "connecting_socket", "ready", "error"
]);
const diagnosticTests = new Set(["capture", "loopback", "network"]);
const diagnosticTestStates = new Set(["starting", "running", "passed", "failed", "stopped"]);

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
  runDiagnosticTest(testName) {
    if (diagnosticTests.has(testName)) {
      ipcRenderer.send("bridgex:agent-diagnostics-test", testName);
    }
  },
  stopDiagnosticTests() {
    ipcRenderer.send("bridgex:agent-diagnostics-test", "stop");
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
  },
  onDiagnosticTestResult(callback) {
    if (typeof callback !== "function") {
      return () => {};
    }
    const listener = (_event, result) => {
      if (!result || !diagnosticTests.has(result.testName) ||
          !diagnosticTestStates.has(result.state) ||
          typeof result.status !== "string") {
        return;
      }
      const safeResult = {
        testName: result.testName,
        state: result.state,
        status: result.status.slice(0, 180)
      };
      for (const key of ["displayName", "trackReadyState", "errorName",
        "errorMessage", "localIceState", "remoteIceState",
        "localConnectionState", "remoteConnectionState"]) {
        if (typeof result[key] === "string") {
          safeResult[key] = result[key].slice(0, 180);
        }
      }
      for (const key of ["displayCount", "width", "height", "frameCount"]) {
        if (Number.isInteger(result[key]) && result[key] >= 0) {
          safeResult[key] = result[key];
        }
      }
      if (typeof result.turnConfigured === "boolean") {
        safeResult.turnConfigured = result.turnConfigured;
      }
      if (result.candidateCounts && typeof result.candidateCounts === "object") {
        safeResult.candidateCounts = {};
        for (const type of ["host", "srflx", "relay"]) {
          const count = result.candidateCounts[type];
          if (Number.isInteger(count) && count >= 0 && count <= 10000) {
            safeResult.candidateCounts[type] = count;
          }
        }
      }
      if (Array.isArray(result.serverTypes)) {
        safeResult.serverTypes = result.serverTypes
          .filter(type => ["stun", "stuns", "turn", "turns"].includes(type))
          .slice(0, 8);
      }
      if (typeof result.preview === "string" &&
          result.preview.length <= 200000 &&
          /^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(result.preview)) {
        safeResult.preview = result.preview;
      }
      callback(safeResult);
    };
    ipcRenderer.on("bridgex:agent-diagnostics-test-result", listener);
    return () => ipcRenderer.removeListener("bridgex:agent-diagnostics-test-result", listener);
  }
});
