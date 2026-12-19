const CREDENTIAL_BINDING = "__bridgeXCredentialBounds";
const CREDENTIAL_WORLD = "BridgeXCredentialProtection";
const MAX_REPORTED_REGIONS = 500;

const credentialDetector = `(() => {
  if (window !== window.top || window.__bridgeXCredentialDetector) return;
  window.__bridgeXCredentialDetector = true;
  const observers = new WeakMap();
  const watchedWindows = new WeakSet();
  let lastReport = "";
  const metadataPattern = /(?:otp|one[\\s_-]?time(?:[\\s_-]?(?:password|code))?|verification(?:[\\s_-]?code)?|verify[\\s_-]?code|security[\\s_-]?code|authenticator[\\s_-]?code|two[\\s_-]?factor|2fa|mfa)/i;
  const digitsPattern = /^[0-9\\s-]{4,10}$/;

  function isCredentialField(field) {
    const type = (field.getAttribute("type") || "").toLowerCase();
    if (type === "password") return true;
    const autocomplete = (field.getAttribute("autocomplete") || "")
      .toLowerCase().split(/\\s+/);
    if (autocomplete.includes("one-time-code")) return true;

    const metadata = [
      field.getAttribute("name"),
      field.getAttribute("id"),
      field.getAttribute("aria-label"),
      field.getAttribute("placeholder"),
      field.getAttribute("title"),
      field.getAttribute("inputmode"),
      field.getAttribute("pattern"),
      ...Array.from(field.labels || [], label =>
        label.getAttribute("aria-label") || label.textContent || "")
    ].filter(Boolean).join(" ");
    if (metadataPattern.test(metadata)) return true;

    const inputMode = (field.getAttribute("inputmode") || "").toLowerCase();
    const pattern = field.getAttribute("pattern") || "";
    const maxLength = Number(field.getAttribute("maxlength"));
    const numericCode = ["text", "tel", "number"].includes(type) &&
      (inputMode === "numeric" || inputMode === "decimal" ||
        digitsPattern.test(pattern) || /\\\\d|\\[0-9\\]/.test(pattern)) &&
      maxLength >= 4 && maxLength <= 10;
    return numericCode && /\\bcode\\b|\\bpin\\b|\\btoken\\b/i.test(metadata);
  }

  function visibleRect(field) {
    const style = field.ownerDocument.defaultView.getComputedStyle(field);
    if (style.display === "none" || style.visibility === "hidden" ||
        field.getClientRects().length === 0) return null;
    const rect = field.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  }

  function installDocument(doc) {
    if (!doc || observers.has(doc)) return;
    const observer = new MutationObserver(scan);
    observer.observe(doc, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "type", "autocomplete", "name", "id", "aria-label", "placeholder",
        "title", "inputmode", "pattern", "maxlength", "style", "class", "hidden"
      ]
    });
    observers.set(doc, observer);
    const view = doc.defaultView;
    if (view && !watchedWindows.has(view)) {
      watchedWindows.add(view);
      view.addEventListener("scroll", scan, true);
      view.addEventListener("resize", scan);
      if (view.visualViewport) {
        view.visualViewport.addEventListener("scroll", scan);
        view.visualViewport.addEventListener("resize", scan);
      }
    }
  }

  function scan() {
    function visit(doc, offsetX, offsetY) {
      if (!doc) return;
      installDocument(doc);
      for (const field of doc.querySelectorAll("input, textarea")) {
        if (!isCredentialField(field)) continue;
        const rect = visibleRect(field);
        if (rect && regions.length < ${MAX_REPORTED_REGIONS}) {
          regions.push({
            x: rect.x + offsetX,
            y: rect.y + offsetY,
            width: rect.width,
            height: rect.height
          });
        }
      }
      for (const frame of doc.querySelectorAll("iframe, frame")) {
        try {
          const child = frame.contentDocument;
          const frameRect = frame.getBoundingClientRect();
          if (child && frameRect.width > 0 && frameRect.height > 0) {
            visit(child,
              offsetX + frameRect.x + frame.clientLeft,
              offsetY + frameRect.y + frame.clientTop);
          }
        } catch {
          // Cross-origin frame contents are not accessible from the page context.
        }
      }
    }

    const regions = [];
    visit(document, 0, 0);
    const viewport = {
      screenX: window.screenX,
      screenY: window.screenY,
      outerWidth: window.outerWidth,
      outerHeight: window.outerHeight,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      visible: document.visibilityState === "visible"
    };
    const report = JSON.stringify({ viewport, regions });
    if (report !== lastReport && typeof window.${CREDENTIAL_BINDING} === "function") {
      lastReport = report;
      window.${CREDENTIAL_BINDING}(report);
    }
  }

  scan();
  window.setInterval(scan, 400);
})();`;

function isLocalCdpSocket(value, port) {
  try {
    const url = new URL(value);
    return url.protocol === "ws:" &&
      ["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname) &&
      Number(url.port) === port;
  } catch {
    return false;
  }
}

function validReport(payload) {
  if (typeof payload !== "string" || payload.length > 100000) {
    return null;
  }
  let report;
  try {
    report = JSON.parse(payload);
  } catch {
    return null;
  }
  const viewport = report && report.viewport;
  if (!viewport || typeof viewport.visible !== "boolean" ||
      !["screenX", "screenY", "outerWidth", "outerHeight", "innerWidth", "innerHeight"]
        .every(key => Number.isFinite(viewport[key])) ||
      viewport.outerWidth <= 0 || viewport.outerHeight <= 0 ||
      viewport.innerWidth <= 0 || viewport.innerHeight <= 0 ||
      !Array.isArray(report.regions) || report.regions.length > MAX_REPORTED_REGIONS) {
    return null;
  }
  const regions = report.regions.filter(region =>
    region && ["x", "y", "width", "height"].every(key =>
      Number.isFinite(region[key])) &&
    region.width > 0 && region.height > 0
  ).map(region => ({
    x: region.x,
    y: region.y,
    width: region.width,
    height: region.height
  }));
  return { viewport, regions };
}

class CredentialProtection {
  constructor({ port = 9222, getDisplays, onRegions, onStatus }) {
    this.port = port;
    this.getDisplays = getDisplays;
    this.onRegions = onRegions;
    this.onStatus = onStatus;
    this.targets = new Map();
    this.pollTimer = null;
    this.pollPending = false;
    this.endpointAvailable = false;
    this.status = "starting";
    this.publishedRegions = new Map();
    this.stopped = false;
  }

  start() {
    if (this.pollTimer) return;
    this.stopped = false;
    this.poll();
    this.pollTimer = setInterval(() => this.poll(), 750);
  }

  stop() {
    this.stopped = true;
    clearInterval(this.pollTimer);
    this.pollTimer = null;
    for (const target of this.targets.values()) {
      target.socket.close();
    }
    this.targets.clear();
    this.publishRegions();
    this.setStatus("unavailable");
  }

  setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    if (status === "ready") {
      this.publishRegions();
      this.onStatus(status);
    } else {
      this.onStatus(status);
      this.publishRegions();
    }
  }

  async poll() {
    if (this.pollPending || this.stopped) return;
    this.pollPending = true;
    try {
      const version = await this.fetchJson("/json/version");
      if (!version || typeof version.Browser !== "string") {
        throw new Error("CDP endpoint response was invalid.");
      }
      const pages = await this.fetchJson("/json/list");
      if (!Array.isArray(pages)) {
        throw new Error("CDP target list was invalid.");
      }
      this.endpointAvailable = true;
      const targets = new Map(pages.filter(target =>
        target && target.type === "page" &&
        typeof target.id === "string" &&
        typeof target.url === "string" &&
        !/^(?:chrome|chrome-extension|chrome-untrusted|devtools|edge|ms-browser-extension):/i
          .test(target.url) &&
        isLocalCdpSocket(target.webSocketDebuggerUrl, this.port)
      ).map(target => [target.id, target]));

      for (const [targetId, state] of this.targets) {
        if (!targets.has(targetId)) {
          state.socket.close();
          this.targets.delete(targetId);
        }
      }
      for (const [targetId, target] of targets) {
        if (!this.targets.has(targetId)) {
          this.connectTarget(targetId, target.webSocketDebuggerUrl);
        }
      }
      this.updateStatus();
      this.publishRegions();
    } catch {
      this.endpointAvailable = false;
      for (const target of this.targets.values()) {
        target.socket.close();
      }
      this.targets.clear();
      this.publishRegions();
      this.setStatus("unavailable");
    } finally {
      this.pollPending = false;
    }
  }

  async fetchJson(path) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 900);
    try {
      const response = await fetch(`http://127.0.0.1:${this.port}${path}`, {
        signal: controller.signal,
        cache: "no-store"
      });
      if (!response.ok) throw new Error("CDP endpoint was unavailable.");
      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  connectTarget(targetId, socketUrl) {
    const socket = new WebSocket(socketUrl);
    const state = {
      socket,
      targetId,
      ready: false,
      reports: new Map(),
      contextFrames: new Map(),
      mainFrameId: null,
      pendingCommands: new Map(),
      nextCommandId: 1
    };
    this.targets.set(targetId, state);
    socket.addEventListener("message", event => this.handleMessage(state, event.data));
    socket.addEventListener("close", () => {
      if (this.targets.get(targetId) === state) {
        this.targets.delete(targetId);
        this.updateStatus();
        this.publishRegions();
      }
    });
    socket.addEventListener("error", () => {
      if (this.targets.get(targetId) === state) {
        state.ready = false;
        socket.close();
        this.updateStatus();
      }
    });
    socket.addEventListener("open", async () => {
      try {
        await this.sendCommand(state, "Runtime.enable");
        await this.sendCommand(state, "Runtime.addBinding", {
          name: CREDENTIAL_BINDING,
          executionContextName: CREDENTIAL_WORLD
        });
        await this.sendCommand(state, "Page.enable");
        await this.sendCommand(state, "Page.addScriptToEvaluateOnNewDocument", {
          source: credentialDetector,
          worldName: CREDENTIAL_WORLD
        });
        const frameTree = await this.sendCommand(state, "Page.getFrameTree");
        state.mainFrameId = frameTree && frameTree.frameTree &&
          frameTree.frameTree.frame && frameTree.frameTree.frame.id;
        const isolatedWorld = await this.sendCommand(state, "Page.createIsolatedWorld", {
          frameId: state.mainFrameId,
          worldName: CREDENTIAL_WORLD,
          grantUniveralAccess: false
        });
        await this.sendCommand(state, "Runtime.evaluate", {
          expression: credentialDetector,
          contextId: isolatedWorld.executionContextId
        });
        state.ready = true;
        this.updateStatus();
      } catch {
        state.ready = false;
        socket.close();
        this.updateStatus();
      }
    });
  }

  sendCommand(state, method, params = {}) {
    const id = state.nextCommandId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        state.pendingCommands.delete(id);
        reject(new Error("CDP command timed out."));
      }, 1200);
      state.pendingCommands.set(id, { resolve, reject, timeout });
      state.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  handleMessage(state, rawMessage) {
    let message;
    try {
      message = JSON.parse(String(rawMessage));
    } catch {
      return;
    }
    if (Number.isSafeInteger(message.id)) {
      const pending = state.pendingCommands.get(message.id);
      if (pending) {
        clearTimeout(pending.timeout);
        state.pendingCommands.delete(message.id);
        if (message.error) {
          pending.reject(new Error("CDP command failed."));
        } else {
          pending.resolve(message.result);
        }
      }
      return;
    }
    if (message.method === "Runtime.bindingCalled" &&
        message.params && message.params.name === CREDENTIAL_BINDING) {
      const report = validReport(message.params.payload);
      if (report) {
        state.reports.set(message.params.executionContextId, report);
        this.updateStatus();
        this.publishRegions();
      }
      return;
    }
    if (message.method === "Runtime.executionContextCreated" &&
        message.params && message.params.context &&
        Number.isSafeInteger(message.params.context.id)) {
      const auxData = message.params.context.auxData;
      if (auxData && message.params.context.name === CREDENTIAL_WORLD &&
          typeof auxData.frameId === "string") {
        state.contextFrames.set(message.params.context.id, auxData.frameId);
      }
      return;
    }
    if (message.method === "Page.frameNavigated" &&
        message.params && message.params.frame &&
        !message.params.frame.parentId) {
      state.mainFrameId = message.params.frame.id;
      state.reports.clear();
      this.updateStatus();
      this.publishRegions();
      return;
    }
    if (message.method === "Runtime.executionContextDestroyed" &&
        message.params && Number.isSafeInteger(message.params.executionContextId)) {
      state.reports.delete(message.params.executionContextId);
      state.contextFrames.delete(message.params.executionContextId);
      this.updateStatus();
      this.publishRegions();
      return;
    }
    if (message.method === "Runtime.executionContextsCleared") {
      state.reports.clear();
      state.contextFrames.clear();
      this.updateStatus();
      this.publishRegions();
    }
  }

  updateStatus() {
    const ready = this.endpointAvailable && this.targets.size > 0 &&
      [...this.targets.values()].every(target =>
        target.ready && [...target.reports.keys()].some(contextId =>
          target.contextFrames.get(contextId) === target.mainFrameId
        )
      );
    this.setStatus(ready ? "ready" : this.endpointAvailable ? "starting" : "unavailable");
  }

  publishRegions() {
    const displays = this.getDisplays();
    const grouped = new Map(displays.map(display => [String(display.id), []]));
    for (const displayId of this.publishedRegions.keys()) {
      if (!grouped.has(displayId)) {
        grouped.set(displayId, []);
      }
    }
    if (this.status !== "ready") {
      for (const [displayId, regions] of grouped) {
        const signature = JSON.stringify(regions);
        if (this.publishedRegions.get(displayId) !== signature) {
          if (this.onRegions(displayId, regions) !== false) {
            this.publishedRegions.set(displayId, signature);
          }
        }
      }
      return;
    }
    for (const target of this.targets.values()) {
      if (!target.ready) continue;
      for (const report of target.reports.values()) {
        if (!report.viewport.visible) continue;
        const viewport = report.viewport;
        const viewportX = viewport.screenX +
          Math.max(0, (viewport.outerWidth - viewport.innerWidth) / 2);
        const viewportY = viewport.screenY +
          Math.max(0, viewport.outerHeight - viewport.innerHeight);
        for (const region of report.regions) {
          const left = viewportX + region.x;
          const top = viewportY + region.y;
          const right = left + region.width;
          const bottom = top + region.height;
          for (const display of displays) {
            const bounds = display.bounds;
            const clippedLeft = Math.max(left, bounds.x);
            const clippedTop = Math.max(top, bounds.y);
            const clippedRight = Math.min(right, bounds.x + bounds.width);
            const clippedBottom = Math.min(bottom, bounds.y + bounds.height);
            if (clippedRight <= clippedLeft || clippedBottom <= clippedTop) continue;
            const displayRegions = grouped.get(String(display.id));
            if (displayRegions.length < 2000) {
              displayRegions.push({
                x: (clippedLeft - bounds.x) / bounds.width,
                y: (clippedTop - bounds.y) / bounds.height,
                width: (clippedRight - clippedLeft) / bounds.width,
                height: (clippedBottom - clippedTop) / bounds.height
              });
            }
          }
        }
      }
    }
    for (const [displayId, regions] of grouped) {
      const signature = JSON.stringify(regions);
      if (this.publishedRegions.get(displayId) !== signature) {
        if (this.onRegions(displayId, regions) !== false) {
          this.publishedRegions.set(displayId, signature);
        }
      }
    }
  }
}

module.exports = { CredentialProtection };
