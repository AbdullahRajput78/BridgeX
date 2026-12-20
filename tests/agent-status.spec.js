const { test, expect } = require("@playwright/test");
const { createAgentStatusServer } = require("../host-agent/agent-status-server");

test("Host Agent status separates Socket.IO connectivity from HTTP health", async () => {
  const server = createAgentStatusServer({
    version: "1.2.5",
    allowedOrigins: ["https://bridge.example.test"],
    getAgentStatus: () => ({
      backendStatus: "disconnected",
      backendHealthStatus: "connected",
      phase: "connecting_socket",
      lastError: null,
      sessionAttached: false,
      sessionCode: null
    })
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/status`,
      { headers: { Origin: "https://bridge.example.test" } }
    );
    expect(await response.json()).toMatchObject({
      backendStatus: "disconnected",
      backendHealthStatus: "connected",
      phase: "connecting_socket",
      sessionAttached: false,
      sessionCode: null
    });
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});

test("Host Agent attach returns a specific backend status when session lookup fails", async () => {
  const server = createAgentStatusServer({
    version: "1.2.5",
    allowedOrigins: ["https://bridge.example.test"],
    attachSession: async () => {
      const error = new Error("Session lookup failed with HTTP 502.");
      error.code = "backend_error";
      error.statusCode = 502;
      throw error;
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/attach`,
      {
        method: "POST",
        headers: {
          Origin: "https://bridge.example.test",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          code: "ABC234",
          token: "a".repeat(64)
        })
      }
    );
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: "backend_error",
      message: "Session lookup failed with HTTP 502."
    });
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});

test("Host Agent status endpoint is loopback-only and checks the requesting origin", async () => {
  const server = createAgentStatusServer({
    version: "1.1.0",
    allowedOrigins: ["https://bridge.example.test"],
    getAgentStatus: () => ({
      backendStatus: "connected",
      backendHealthStatus: "connected",
      phase: "ready",
      lastError: null,
      sessionAttached: true,
      sessionCode: "ABC234",
      displays: [{ displayId: "screen-1", name: "Primary", type: "screen" }]
    }),
    attachSession: async session => {
      expect(session).toEqual({ code: "ABC234", token: "a".repeat(64) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const address = server.address();
    const endpoint = `http://127.0.0.1:${address.port}/status`;
    const allowed = await fetch(endpoint, {
      headers: { Origin: "https://bridge.example.test" }
    });
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({
      agent: "BridgeX Host Agent",
      applicationId: "com.bridgex.hostagent",
      apiVersion: 2,
      version: "1.1.0",
      status: "running",
      backendStatus: "connected",
      backendHealthStatus: "connected",
      phase: "ready",
      lastError: null,
      capabilities: [
        "screen-capture",
        "remote-input",
        "multi-display",
        "session-handoff"
      ],
      sessionAttached: true,
      sessionCode: "ABC234"
    });
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://bridge.example.test");
    expect(allowed.headers.get("cache-control")).toBe("no-store");
    expect(allowed.headers.get("access-control-allow-private-network")).toBeNull();

    const health = await fetch(endpoint.replace("/status", "/health"), {
      headers: { Origin: "https://bridge.example.test" }
    });
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      agent: "BridgeX Host Agent",
      applicationId: "com.bridgex.hostagent",
      apiVersion: 2,
      version: "1.1.0",
      status: "running",
      backendStatus: "connected",
      backendHealthStatus: "connected",
      phase: "ready",
      lastError: null,
      capabilities: [
        "screen-capture",
        "remote-input",
        "multi-display",
        "session-handoff"
      ]
    });

    const rejected = await fetch(endpoint, {
      headers: { Origin: "https://untrusted.example.test" }
    });
    expect(rejected.status).toBe(403);

    const backendOriginRejected = await fetch(endpoint, {
      headers: { Origin: "https://api.aabdullah.site" }
    });
    expect(backendOriginRejected.status).toBe(403);
    for (const origin of ["null", "file://", "app://bridgex"]) {
      const rejectedOrigin = await fetch(endpoint, { headers: { Origin: origin } });
      expect(rejectedOrigin.status).toBe(403);
    }

    const preflight = await fetch(endpoint, {
      method: "OPTIONS",
      headers: {
        Origin: "https://bridge.example.test",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Private-Network": "true"
      }
    });

    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-private-network")).toBe("true");

    const deniedPrivateNetworkPreflight = await fetch(endpoint, {
      method: "OPTIONS",
      headers: {
        Origin: "https://untrusted.example.test",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Private-Network": "true"
      }
    });
    expect(deniedPrivateNetworkPreflight.status).toBe(403);
    expect(deniedPrivateNetworkPreflight.headers.get("access-control-allow-private-network"))
      .toBeNull();

    const displays = await fetch(`${endpoint.replace("/status", "/displays")}`, {
      headers: { Origin: "https://bridge.example.test" }
    });
    expect(await displays.json()).toEqual({
      displays: [{
        displayId: "screen-1",
        name: "Primary",
        type: "screen",
        controlSupported: false,
        width: 0,
        height: 0,
        primary: false,
        available: false
      }],
      selectedDisplayId: null
    });

    const handoff = await fetch(endpoint.replace("/status", "/attach"), {
      method: "POST",
      headers: {
        Origin: "https://bridge.example.test",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ code: "ABC234", token: "a".repeat(64) })
    });
    expect(handoff.status).toBe(202);
    expect(await handoff.json()).toEqual({ status: "accepted" });

    const rejectedHandoff = await fetch(endpoint.replace("/status", "/attach"), {
      method: "POST",
      headers: {
        Origin: "https://untrusted.example.test",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ code: "ABC234", token: "a".repeat(64) })
    });
    expect(rejectedHandoff.status).toBe(403);
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});
