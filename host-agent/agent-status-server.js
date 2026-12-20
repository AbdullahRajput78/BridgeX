const http = require("node:http");

function isLoopbackHost(value) {
  try {
    const hostname = new URL(`http://${value}`).hostname.toLowerCase();
    return hostname === "127.0.0.1" || hostname === "localhost";
  } catch {
    return false;
  }
}

function safeOrigin(origin) {
  if (typeof origin !== "string") {
    return "none";
  }
  if (origin === "null") {
    return "null";
  }
  try {
    return new URL(origin).origin;
  } catch {
    return "invalid";
  }
}

function createAgentStatusServer({
  version,
  applicationId = "com.bridgex.hostagent",
  allowedOrigins,
  getAgentStatus = () => ({ backendStatus: "disconnected", displays: [] }),
  attachSession = async () => {},
  onAttachError = () => {}
}) {
  const origins = new Set(allowedOrigins);
  const phases = new Set([
    "idle", "attach_received", "creating_session", "connecting_socket",
    "ready", "error"
  ]);
  const capabilities = [
    "screen-capture",
    "remote-input",
    "multi-display",
    "session-handoff"
  ];

  const server = http.createServer(async (request, response) => {
    const origin = request.headers.origin;
    const headers = {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff"
    };

    if (!isLoopbackHost(request.headers.host) || !origins.has(origin)) {
      console.warn("[Host Agent status] Rejected local request.", {
        reason: !origins.has(origin) ? "origin_rejected" : "host_rejected",
        method: request.method,
        path: request.url.split("?")[0],
        origin: safeOrigin(origin)
      });
      response.writeHead(403, headers);
      response.end(JSON.stringify({ error: "forbidden" }));
      return;
    }

    headers["Access-Control-Allow-Origin"] = origin;
    headers.Vary = "Origin, Access-Control-Request-Method, Access-Control-Request-Headers";

    if (request.method === "OPTIONS") {
      if (!["GET", "POST"].includes(request.headers["access-control-request-method"])) {
        response.writeHead(405, headers);
        response.end(JSON.stringify({ error: "method_not_allowed" }));
        return;
      }
      if (request.headers["access-control-request-private-network"] === "true") {
        headers["Access-Control-Allow-Private-Network"] = "true";
      }
      headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
      headers["Access-Control-Allow-Headers"] = "Content-Type";
      response.writeHead(204, headers);
      response.end();
      return;
    }

    let pathname;
    try {
      pathname = new URL(request.url, "http://127.0.0.1").pathname;
    } catch {
      response.writeHead(400, headers);
      response.end(JSON.stringify({ error: "invalid_request" }));
      return;
    }
    if (request.method === "GET" &&
        (pathname === "/health" || pathname === "/status")) {
      const state = getAgentStatus();
      const payload = {
        agent: "BridgeX Host Agent",
        applicationId,
        apiVersion: 2,
        version,
        status: "running",
        backendStatus: state.backendStatus === "connected" ? "connected" : "disconnected",
        backendHealthStatus: state.backendHealthStatus === "connected"
          ? "connected" : "disconnected",
        phase: phases.has(state.phase) ? state.phase : "idle",
        lastError: state.lastError &&
          typeof state.lastError.code === "string" &&
          typeof state.lastError.message === "string"
          ? {
            code: state.lastError.code.slice(0, 48),
            message: state.lastError.message.replace(/[\r\n\t]/g, " ").slice(0, 180)
          } : null,
        capabilities
      };
      if (pathname === "/status") {
        payload.sessionAttached = state.sessionAttached === true;
        payload.sessionCode = state.sessionCode || null;
      }
      response.writeHead(200, headers);
      response.end(JSON.stringify(payload));
      return;
    }

    if (request.method === "GET" && pathname === "/displays") {
      const state = getAgentStatus();
      response.writeHead(200, headers);
      response.end(JSON.stringify({
        displays: (Array.isArray(state.displays) ? state.displays : [])
          .slice(0, 32)
          .filter(display => display && typeof display.displayId === "string")
          .map(display => ({
            displayId: display.displayId,
            name: typeof display.name === "string" ? display.name.slice(0, 100) : "Display",
            type: display.type === "window" ? "window" : "screen",
            controlSupported: display.controlSupported === true,
            width: Number.isInteger(display.width) ? display.width : 0,
            height: Number.isInteger(display.height) ? display.height : 0,
            primary: display.primary === true,
            available: display.available === true
          })),
        selectedDisplayId: state.selectedDisplayId || null
      }));
      return;
    }

    if (request.method === "POST" && pathname === "/attach") {
      let rawBody = "";
      try {
        for await (const chunk of request) {
          rawBody += chunk.toString("utf8");
          if (rawBody.length > 4096) {
            response.writeHead(413, headers);
            response.end(JSON.stringify({ error: "payload_too_large" }));
            return;
          }
        }
      } catch {
        response.writeHead(400, headers);
        response.end(JSON.stringify({ error: "invalid_request" }));
        return;
      }

      let payload;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        response.writeHead(400, headers);
        response.end(JSON.stringify({ error: "invalid_json" }));
        return;
      }
      if (!payload || !/^[A-Z0-9]{6}$/i.test(payload.code || "") ||
          typeof payload.token !== "string" || !/^[a-f0-9]{64}$/i.test(payload.token)) {
        response.writeHead(400, headers);
        response.end(JSON.stringify({ error: "invalid_session_handoff" }));
        return;
      }

      try {
        await attachSession({ code: payload.code.toUpperCase(), token: payload.token });
      } catch (error) {
        onAttachError(error);
        const sessionBusy = error && error.code === "agent_session_busy";
        const errorCode = sessionBusy ? "agent_session_busy"
          : typeof error.code === "string" && /^[a-z0-9_-]{1,48}$/i.test(error.code)
            ? error.code : "agent_unavailable";
        const statusCode = sessionBusy ? 409
          : Number.isInteger(error.statusCode) && error.statusCode >= 400 &&
            error.statusCode <= 599 ? error.statusCode : 503;
        const message = typeof error.message === "string"
          ? error.message.replace(/[\r\n\t]/g, " ").slice(0, 180)
          : "The Host Agent could not queue the session.";
        console.error("[Host Agent status] Could not queue session attachment.", {
          reason: errorCode,
          httpStatus: statusCode,
          errorName: typeof error.name === "string" ? error.name.slice(0, 48) : "Error"
        });
        response.writeHead(statusCode, headers);
        response.end(JSON.stringify({ error: errorCode, message }));
        return;
      }
      response.writeHead(202, headers);
      response.end(JSON.stringify({ status: "accepted" }));
      return;
    }

    response.writeHead(404, headers);
    response.end(JSON.stringify({ error: "not_found" }));
  });

  return server;
}

module.exports = { createAgentStatusServer };
