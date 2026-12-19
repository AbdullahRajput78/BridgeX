const { chromium } = require("@playwright/test");

const BACKEND_URL = new URL(
  process.env.BRIDGEX_DIAGNOSTIC_BACKEND_URL || "https://api.aabdullah.site"
).origin;
const FRONTEND_ORIGIN =
  process.env.BRIDGEX_DIAGNOSTIC_FRONTEND_ORIGIN || "https://aabdullah.site";
const SOCKET_URL_OVERRIDE = process.env.BRIDGEX_DIAGNOSTIC_SOCKET_URL || "";
const AGENT_VERSION = require("../host-agent/package.json").version;
const startedAt = Date.now();

function log(step, details = {}) {
  console.log(JSON.stringify({
    elapsedMs: Date.now() - startedAt,
    step,
    ...details
  }));
}

function getSetCookieValues(headers) {
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const value = headers.get("set-cookie");
  return value ? [value] : [];
}

function cookiePair(setCookieHeaders, code) {
  const header = setCookieHeaders.find(value =>
    value.startsWith(`session_token_${code}=`)
  );
  return header ? header.split(";", 1)[0] : "";
}

function safeResponseError(body, status) {
  return body && typeof body.error === "string"
    ? body.error.slice(0, 180)
    : `HTTP ${status}`;
}

async function main() {
  let browser;
  let page;
  let cookie = "";
  let sessionCode = "";

  try {
    log("production_health_attempt", { url: `${BACKEND_URL}/api/health` });
    const healthResponse = await fetch(`${BACKEND_URL}/api/health`, {
      headers: { Origin: FRONTEND_ORIGIN },
      signal: AbortSignal.timeout(10000)
    });
    log("production_health_result", { status: healthResponse.status });
    if (!healthResponse.ok) {
      throw new Error(`Backend health returned HTTP ${healthResponse.status}.`);
    }

    log("session_create_attempt", {
      url: `${BACKEND_URL}/api/sessions`,
      origin: FRONTEND_ORIGIN
    });
    const sessionResponse = await fetch(`${BACKEND_URL}/api/sessions`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Origin: FRONTEND_ORIGIN
      },
      signal: AbortSignal.timeout(15000)
    });
    const sessionBody = await sessionResponse.json().catch(() => null);
    const setCookies = getSetCookieValues(sessionResponse.headers);
    sessionCode = sessionBody && typeof sessionBody.code === "string"
      ? sessionBody.code : "";
    cookie = sessionCode ? cookiePair(setCookies, sessionCode) : "";
    log("session_create_result", {
      status: sessionResponse.status,
      codePresent: Boolean(sessionCode),
      expiresAtPresent: Number.isFinite(sessionBody && sessionBody.expiresAt),
      error: sessionResponse.ok ? undefined
        : safeResponseError(sessionBody, sessionResponse.status)
    });
    if (!sessionResponse.ok || !sessionCode || !cookie) {
      throw new Error("The production session request did not return a usable host session.");
    }

    log("agent_token_attempt", {
      url: `${BACKEND_URL}/api/sessions/:code/agent-token`,
      origin: FRONTEND_ORIGIN
    });
    const tokenResponse = await fetch(
      `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionCode)}/agent-token`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          Cookie: cookie,
          Origin: FRONTEND_ORIGIN
        },
        signal: AbortSignal.timeout(10000)
      }
    );
    const tokenBody = await tokenResponse.json().catch(() => null);
    const token = tokenBody && typeof tokenBody.token === "string"
      ? tokenBody.token : "";
    log("agent_token_result", {
      status: tokenResponse.status,
      tokenPresent: Boolean(token),
      error: tokenResponse.ok ? undefined
        : safeResponseError(tokenBody, tokenResponse.status)
    });
    if (!tokenResponse.ok || !token) {
      throw new Error("The production Host Agent token request failed.");
    }

    browser = await chromium.launch({ headless: true });
    page = await browser.newPage();
    page.on("pageerror", error => {
      log("agent_renderer_error", {
        message: String(error.message || "Unknown page error").slice(0, 180)
      });
    });
    page.on("requestfailed", request => {
      const requestUrl = new URL(request.url());
      if (requestUrl.pathname === "/socket.io/socket.io.js") {
        log("agent_renderer_request_failed", {
          host: requestUrl.hostname,
          path: requestUrl.pathname,
          reason: String(request.failure() && request.failure().errorText || "unknown")
            .slice(0, 180)
        });
      }
    });
    page.on("console", message => {
      if (message.type() === "error" &&
          /socket\.io|cross-origin|CORS|realtime client/i.test(message.text())) {
        log("agent_renderer_console_error", {
          message: message.text().slice(0, 220)
        });
      }
    });
    page.on("response", response => {
      if (new URL(response.url()).pathname === "/socket.io/socket.io.js") {
        log("socket_client_asset_result", {
          host: new URL(response.url()).hostname,
          status: response.status(),
          contentType: response.headers()["content-type"] || "unknown"
        });
      }
    });
    log("agent_renderer_page_attempt", { url: BACKEND_URL });
    const pageResponse = await page.goto(BACKEND_URL, {
      waitUntil: "domcontentloaded",
      timeout: 15000
    });
    log("agent_renderer_page_result", {
      status: pageResponse ? pageResponse.status() : null,
      origin: await page.evaluate(() => location.origin),
      configuredBackendUrl: await page.evaluate(() =>
        window.BRIDGEX_CONFIG && window.BRIDGEX_CONFIG.backendUrl || null
      )
    });
    await page.evaluate(() => window.BRIDGEX_SOCKET_CLIENT_READY);
    await page.waitForFunction(() => typeof window.io === "function", null, {
      timeout: 15000
    });

    const configuredSocketUrl = await page.evaluate(() =>
      window.BRIDGEX_CONFIG && window.BRIDGEX_CONFIG.backendUrl || location.origin
    );
    log("socket_connect_attempt", {
      url: BACKEND_URL,
      origin: await page.evaluate(() => location.origin),
      socketUrl: SOCKET_URL_OVERRIDE || configuredSocketUrl,
      client: "server-served Socket.IO browser client",
      withCredentials: true,
      transports: "default polling with WebSocket upgrade"
    });
    const socketResult = await page.evaluate(async ({
      code,
      token,
      agentVersion,
      socketUrlOverride
    }) => {
      const summarize = value => {
        if (value === null || value === undefined) {
          return null;
        }
        if (typeof value === "string" || typeof value === "number" ||
            typeof value === "boolean") {
          return String(value).slice(0, 180);
        }
        if (typeof value !== "object") {
          return typeof value;
        }
        const safe = {};
        for (const key of ["name", "message", "type", "code", "status", "description"]) {
          const item = value[key];
          if (typeof item === "string" || typeof item === "number" ||
              typeof item === "boolean") {
            safe[key] = String(item).slice(0, 180);
          }
        }
        return safe;
      };

      return new Promise(resolve => {
        const socketUrl = socketUrlOverride ||
          window.BRIDGEX_CONFIG && window.BRIDGEX_CONFIG.backendUrl || undefined;
        const socket = window.io(socketUrl, { withCredentials: true });
        const start = performance.now();
        let transportAtConnect = null;
        let transportAfterUpgrade = null;
        let finished = false;
        const finish = result => {
          if (finished) {
            return;
          }
          finished = true;
          const engine = socket.io && socket.io.engine;
          if (engine) {
            transportAfterUpgrade = engine.transport && engine.transport.name || null;
          }
          socket.disconnect();
          resolve({
            elapsedMs: Math.round(performance.now() - start),
            transportAtConnect,
            transportAfterUpgrade,
            ...result
          });
        };
        const timer = setTimeout(() => finish({
          stage: "timeout",
          error: {
            message: "Socket.IO did not connect or acknowledge host:agent-join within 20 seconds.",
            description: null,
            context: null
          }
        }), 20000);
        const finishOnce = result => {
          clearTimeout(timer);
          finish(result);
        };

        socket.on("connect", () => {
          transportAtConnect = socket.io.engine.transport.name;
          socket.emit("host:agent-join", {
            code,
            token,
            agentVersion
          }, async reply => {
            const ack = reply && typeof reply === "object" ? {
              ok: reply.ok === true,
              status: typeof reply.status === "string" ? reply.status : "invalid_reply"
            } : { ok: false, status: "invalid_reply" };
            const engine = socket.io.engine;
            if (engine && engine.transport.name !== "websocket") {
              await Promise.race([
                new Promise(resolveUpgrade => {
                  engine.once("upgrade", resolveUpgrade);
                }),
                new Promise(resolveDelay => setTimeout(resolveDelay, 3000))
              ]);
            }
            finishOnce({ stage: "join_acknowledged", reply: ack });
          });
        });
        socket.on("connect_error", error => finishOnce({
          stage: "connect_error",
          error: {
            message: String(error && error.message || "Unknown Socket.IO connection error").slice(0, 180),
            description: summarize(error && error.description),
            context: summarize(error && error.context)
          }
        }));
      });
    }, {
      code: sessionCode,
      token,
      agentVersion: AGENT_VERSION,
      socketUrlOverride: SOCKET_URL_OVERRIDE
    });
    log("socket_result", socketResult);
    if (socketResult.reply && !socketResult.reply.ok) {
      log("diagnosis", {
        result: "socket connected but the backend rejected host:agent-join",
        reason: socketResult.reply.status
      });
    } else if (socketResult.stage === "join_acknowledged") {
      log("diagnosis", { result: "Socket.IO connection and host:agent-join succeeded" });
    } else {
      log("diagnosis", { result: "Socket.IO connection failed before a successful join" });
    }
  } catch (error) {
    log("diagnostic_failed", {
      message: String(error && error.message || "Unknown diagnostic error").slice(0, 180)
    });
    process.exitCode = 1;
  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
    if (browser) {
      await browser.close().catch(() => {});
    }
    if (sessionCode && cookie) {
      try {
        const cleanup = await fetch(
          `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionCode)}/end`,
          {
            method: "POST",
            headers: {
              Cookie: cookie,
              Origin: FRONTEND_ORIGIN
            },
            signal: AbortSignal.timeout(5000)
          }
        );
        log("temporary_session_cleanup", { status: cleanup.status });
      } catch (error) {
        log("temporary_session_cleanup_failed", {
          message: String(error && error.message || "Unknown cleanup error").slice(0, 180)
        });
      }
    }
  }
}

main().catch(error => {
  log("diagnostic_failed", {
    message: String(error && error.message || "Unknown diagnostic error").slice(0, 180)
  });
  process.exitCode = 1;
});
