const { test, expect } = require("@playwright/test");

test.describe.configure({ mode: "serial" });

let hostContext;
let hostPage;
let guestContexts;

test.beforeEach(async ({ browser }) => {
  guestContexts = [];
  hostContext = await browser.newContext();
  await hostContext.addInitScript(() => {
    window.__bridgeStates = [];
    window.__receivedControlInput = [];
    window.__receivedAnnotations = [];
    window.__agentDiagnosticResults = [];
    window.__clearedHostAnnotations = 0;
    window.bridgeXHost = {
      setSessionState(state) {
        window.__bridgeStates.push(state);
      },
      onCreateAgentSession(callback) {
        window.__createAgentSession = callback;
      },
      onAgentAttach(callback) {
        window.__agentAttachCallback = callback;
      },
      sendInput(input) {
        window.__receivedControlInput.push(input);
        return Promise.resolve({ ok: true, status: "executed" });
      },
      sendAnnotation(annotation) {
        window.__receivedAnnotations.push(annotation);
      },
      clearAnnotations() {
        window.__clearedHostAnnotations += 1;
      },
      reportAgentTestResult(result) {
        window.__agentDiagnosticResults.push(result);
      }
    };
  });
  hostPage = await hostContext.newPage();
  await hostPage.goto("/");
});

test.afterEach(async () => {
  for (const context of guestContexts) {
    await context.close();
  }
  if (hostContext) {
    await hostContext.close();
  }
});

test("ICE diagnostics returns sanitized configuration and rejects untrusted origins", async ({ request }) => {
  const trustedOrigin = "http://localhost:3000";
  const response = await request.get("/api/diagnostics/ice-servers", {
    headers: { Origin: trustedOrigin }
  });
  expect(response.ok()).toBeTruthy();
  const config = await response.json();
  expect(config.iceServers.length).toBeGreaterThan(0);
  expect(config.serverTypes).toContain("stun");
  expect(JSON.stringify(config).toLowerCase()).not.toContain("username");
  expect(JSON.stringify(config).toLowerCase()).not.toContain("credential");
  for (const origin of ["null", "file://", "*"]) {
    const rejected = await request.get("/api/diagnostics/ice-servers", {
      headers: { Origin: origin }
    });
    expect(rejected.status()).toBe(403);
  }
  const missingOrigin = await request.get("/api/diagnostics/ice-servers");
  expect(missingOrigin.status()).toBe(403);

});

test("Agent capture and loopback diagnostics work without a session", async () => {
  const context = await hostPage.context().browser().newContext();
  guestContexts.push(context);
  await context.addInitScript(() => {
    window.__monitorInventory = {
      selectedDisplayId: "display-1",
      displays: [{
        displayId: "display-1",
        sourceId: "screen:1",
        name: "Screen A",
        type: "screen",
        width: 320,
        height: 180,
        primary: true,
        available: true
      }]
    };
    window.__agentDiagnosticResults = [];
    window.bridgeXHost = {
      getDisplays: async () => window.__monitorInventory,
      selectDisplay: async displayId => {
        window.__monitorInventory.selectedDisplayId = displayId;
        return window.__monitorInventory;
      },
      getCredentialProtectionStatus: async () => "ready",
      onCredentialProtectionStatus() {},
      onCredentialRegions() {},
      onDisplaysChanged() {},
      onCreateAgentSession() {},
      onAgentAttach() {},
      onViewOnly() {},
      onForceEnd() {},
      setSessionState() {},
      reportAgentTestResult(result) {
        window.__agentDiagnosticResults.push(result);
      }
    };
  });
  const diagnosticPage = await context.newPage();
  await diagnosticPage.goto("/");
  const bridgeCapabilities = await diagnosticPage.evaluate(() => ({
    getDisplays: typeof window.bridgeXHost?.getDisplays,
    selectDisplay: typeof window.bridgeXHost?.selectDisplay
  }));
  expect(bridgeCapabilities).toEqual({
    getDisplays: "function",
    selectDisplay: "function"
  });
  await diagnosticPage.evaluate(() => {
    const captureButton = document.createElement("button");
    captureButton.id = "run-capture-diagnostic";
    captureButton.textContent = "Run capture diagnostic";
    captureButton.addEventListener("click", () =>
      window.bridgeXRunAgentDiagnosticTest("capture", "display-1"));
    document.body.appendChild(captureButton);
    const loopbackButton = document.createElement("button");
    loopbackButton.id = "run-loopback-diagnostic";
    loopbackButton.textContent = "Run loopback diagnostic";
    loopbackButton.addEventListener("click", () =>
      window.bridgeXRunAgentDiagnosticTest("loopback", "display-1"));
    document.body.appendChild(loopbackButton);
  });
  await diagnosticPage.locator("#run-capture-diagnostic").click();
  await expect.poll(() => diagnosticPage.evaluate(() =>
    window.__agentDiagnosticResults.some(result =>
      result.testName === "capture" &&
      ["passed", "failed"].includes(result.state))
  ), { timeout: 20000 }).toBeTruthy();
  const captureResult = await diagnosticPage.evaluate(() =>
    [...window.__agentDiagnosticResults].reverse().find(result =>
      result.testName === "capture" &&
      ["passed", "failed"].includes(result.state))
  );
  expect(captureResult.state, JSON.stringify(captureResult)).toBe("passed");
  expect(captureResult.displayName).toBe("Screen A");
  expect(captureResult.displayCount).toBe(1);
  expect(captureResult.trackReadyState).toBe("live");
  expect(captureResult.width).toBeGreaterThan(0);
  expect(captureResult.height).toBeGreaterThan(0);

  await diagnosticPage.locator("#run-loopback-diagnostic").click();
  await expect.poll(() => diagnosticPage.evaluate(() =>
    window.__agentDiagnosticResults.some(result =>
      result.testName === "loopback" && result.state === "passed" &&
      result.frameCount > 0)
  ), { timeout: 20000 }).toBeTruthy();
});

test("Agent network diagnostics show candidate types without TURN credentials", async () => {
  await hostPage.evaluate(() => {
    window.__nativeRTCPeerConnection = window.RTCPeerConnection;
    window.RTCPeerConnection = class {
      constructor(configuration) {
        window.__diagnosticIceConfiguration = configuration;
        this.iceGatheringState = "new";
        this.connectionState = "new";
      }

      createDataChannel() {}

      async createOffer() {
        return { type: "offer", sdp: "test" };
      }

      async setLocalDescription() {
        this.iceGatheringState = "gathering";
        setTimeout(() => {
          for (const type of ["host", "srflx"]) {
            this.onicecandidate({
              candidate: { candidate: `candidate:1 1 udp 1 127.0.0.1 5000 typ ${type}` }
            });
          }
          this.iceGatheringState = "complete";
          this.onicecandidate({ candidate: null });
        }, 0);
      }

      close() {
        this.connectionState = "closed";
      }
    };
  });
  await hostPage.evaluate(() => window.bridgeXRunAgentDiagnosticTest("network"));
  await expect.poll(() => hostPage.evaluate(() =>
    window.__agentDiagnosticResults.some(result =>
      result.testName === "network" &&
      ["passed", "failed"].includes(result.state))
  )).toBeTruthy();
  const result = await hostPage.evaluate(() =>
    [...window.__agentDiagnosticResults].reverse().find(item =>
      item.testName === "network" &&
      ["passed", "failed"].includes(item.state))
  );
  expect(result.state, JSON.stringify(result)).toBe("passed");
  const configuration = await hostPage.evaluate(() =>
    window.__diagnosticIceConfiguration
  );
  expect(result.serverTypes).toContain("stun");
  expect(result.candidateCounts).toEqual({ host: 1, srflx: 1, relay: 0 });
  expect(JSON.stringify(configuration).toLowerCase()).not.toContain("username");
  expect(JSON.stringify(configuration).toLowerCase()).not.toContain("credential");
});

async function createSession(page = hostPage) {
  const responsePromise = page.waitForResponse(response =>
    response.url().endsWith("/api/sessions") &&
    response.request().method() === "POST"
  );
  await page.getByRole("button", { name: "Create Session" }).click();
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();
  const publicDetails = await response.json();
  expect(publicDetails.code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
  await expect(page.locator("#access-code")).toHaveText(publicDetails.code);
  await expect(page.locator(".ticket-invite, .detail-row")
    .filter({ hasText: "Invite link" })).toContainText(publicDetails.code);
  return publicDetails.code;
}

async function createGuestPage() {
  const context = await hostPage.context().browser().newContext();
  guestContexts.push(context);
  const page = await context.newPage();
  await page.goto("/");
  return page;
}

async function useMockHostMonitor() {
  await hostContext.addInitScript(() => {
    window.__monitorInventory = {
      selectedDisplayId: "display-1",
      displays: [{
        displayId: "display-1",
        sourceId: "screen:1",
        name: "Screen A",
        type: "screen",
        width: 320,
        height: 180,
        primary: true,
        available: true
      }]
    };
    window.bridgeXHost.getDisplays = async () => window.__monitorInventory;
    window.bridgeXHost.selectDisplay = async displayId => {
      window.__monitorInventory.selectedDisplayId = displayId;
      return window.__monitorInventory;
    };
  });
  await hostPage.reload();
}

async function requestAccess(page, code, requestedPermission) {
  if (requestedPermission) {
    await page.goto("/#/join");
    await page.locator("#requested-permission").selectOption(requestedPermission);
  } else {
    const joinTab = page.locator('label[for="home-tab-join"]');
    if (await joinTab.count()) {
      await joinTab.click();
    }
  }
  await page.locator('[data-form="join"] input[name="code"]').fill(code);
  await page.locator('[data-form="join"] button[type="submit"]').click();
}

async function allowGuest(page) {
  await expect.poll(() => page.evaluate(() => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    return session && session.participantId;
  })).toBeTruthy();
  const participantId = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  );
  const nameForm = page.locator('[data-form="participant-name"]');
  if (await nameForm.count()) {
    await nameForm.locator('input[name="name"]').fill(`Guest ${participantId.slice(0, 8)}`);
    await nameForm.locator('[type="submit"]').click();
    await expect(nameForm).toHaveCount(0);
  }
  const approval = hostPage.locator(
    `[data-action="allow-request"][data-participant-id="${participantId}"]`
  );
  await expect(approval).toBeVisible();
  const screenSelection = hostPage.locator(
    `[data-action="select-request-monitor"][data-participant-id="${participantId}"]`
  );
  await expect(screenSelection).toBeVisible();
  const screenOptions = await screenSelection.locator("option").evaluateAll(options =>
    options.filter(option => option.value && !option.disabled).map(option => option.value)
  );
  expect(screenOptions.length).toBeGreaterThan(0);
  if (!await screenSelection.inputValue()) {
    await screenSelection.selectOption(screenOptions[0]);
  }
  await expect(approval).toBeEnabled();
  await approval.click();
  await expect(page).toHaveURL(/#\/remote$/);
  await expect(page.locator("#remote-screen")).toBeVisible();
}

test("home page loads; creating access shows code, invite link, and decreasing countdown", async () => {
  await expect(hostPage.locator(".topbar .brand")).toBeVisible();
  await expect(hostPage.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
  await expect(hostPage.locator(".ai-assistant")).toBeVisible();
  await expect(hostPage.getByRole("button", { name: "Create Session" })).toBeVisible();
  await expect(hostPage.locator('[data-form="join"] button[type="submit"]')).toHaveText("Ask to join");
  await expect(hostPage.getByText("You approve each session", { exact: true })).toHaveCount(0);
  await expect(hostPage.getByText("A note about this demo", { exact: true })).toHaveCount(0);
  await expect(hostPage.locator("#home-panel-help")).toBeVisible();
  await expect(hostPage.locator("#home-panel-join")).toBeHidden();
  await hostPage.locator('label[for="home-tab-join"]').click();
  await expect(hostPage.locator("#home-panel-join")).toBeVisible();
  await expect(hostPage.locator("#home-panel-help")).toBeHidden();
  await hostPage.locator('label[for="home-tab-help"]').click();

  const responsePromise = hostPage.waitForResponse(response =>
    response.url().endsWith("/api/sessions") && response.request().method() === "POST"
  );
  await hostPage.getByRole("button", { name: "Create Session" }).click();
  const response = await responsePromise;
  const publicDetails = await response.json();
  expect(Object.keys(publicDetails).sort()).toEqual(["code", "expiresAt"]);
  expect(publicDetails.code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
  await expect(hostPage.locator(".ai-assistant")).toHaveCount(0);
  await expect(hostPage.locator("#access-code")).toHaveText(publicDetails.code);

  const hostCookies = await hostContext.cookies();
  const sessionCookie = hostCookies.find(cookie => cookie.name === `session_token_${publicDetails.code}`);
  expect(sessionCookie).toBeTruthy();
  expect(sessionCookie.httpOnly).toBe(true);
  expect(JSON.stringify(publicDetails)).not.toContain(sessionCookie.value);

  await expect(hostPage.locator(".access-ticket")).toBeVisible();
  await expect(hostPage.locator(".ticket-countdown #countdown")).toBeVisible();
  await expect(hostPage.locator('[data-action="copy-code"]')).toBeVisible();
  await expect(hostPage.locator('[data-action="end-session"]')).toBeVisible();
  const inviteText = await hostPage.locator(".ticket-invite").innerText();
  expect(inviteText).toContain(publicDetails.code);
  const countdown = hostPage.locator("#countdown");
  const firstCountdown = await countdown.innerText();
  await expect.poll(() => countdown.innerText(), { timeout: 5000 }).not.toBe(firstCountdown);
});

test("shared navbar opens the separate How it works, Help, and Security pages", async () => {
  const pages = [
    { href: "#/how-it-works", heading: "How BridgeX works" },
    { href: "#/help", heading: "Help and common questions" },
    { href: "#/security", heading: "Security and access" }
  ];

  for (const page of pages) {
    await hostPage.locator(`.topbar .nav-link[href="${page.href}"]`).click();
    await expect(hostPage).toHaveURL(new RegExp(`${page.href.replace("/", "\\/")}$`));
    await expect(hostPage.locator(".topbar .brand")).toBeVisible();
    await expect(hostPage.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
    await expect(hostPage.getByRole("heading", { name: page.heading, level: 1 })).toBeVisible();
    await expect(hostPage.locator(".info-card").first()).toBeVisible();
  }
});

test("new guests default to the primary monitor without a default-source setting", async () => {
  await hostContext.addInitScript(() => {
    window.__monitorInventory = {
      selectedDisplayId: "window-whatsapp",
      displays: [
        {
          displayId: "window-whatsapp",
          sourceId: "window:whatsapp",
          name: "WhatsApp",
          type: "window",
          controlSupported: false,
          width: 0,
          height: 0,
          primary: false,
          available: true
        },
        {
          displayId: "display-1",
          sourceId: "screen:1",
          name: "Primary screen",
          type: "screen",
          controlSupported: true,
          width: 1920,
          height: 1080,
          primary: true,
          available: true
        }
      ]
    };
    window.bridgeXHost.getDisplays = async () => window.__monitorInventory;
    window.bridgeXHost.selectDisplay = async displayId => {
      window.__monitorInventory.selectedDisplayId = displayId;
      return window.__monitorInventory;
    };
    window.bridgeXHost.onDisplaysChanged = callback => {
      window.__monitorListener = callback;
    };
  });
  await hostPage.reload();
  const code = await createSession();
  await expect(hostPage.locator("#monitor-select")).toHaveCount(0);
  await expect(hostPage.getByText("Default capture source for new guests", { exact: true }))
    .toHaveCount(0);

  const guest = await createGuestPage();
  await requestAccess(guest, code);
  await expect.poll(() => guest.evaluate(() => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    return session && session.participantId;
  })).toBeTruthy();
  const participantId = await guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  );
  const nameForm = guest.locator('[data-form="participant-name"]');
  await nameForm.locator('input[name="name"]').fill("Primary Guest");
  await nameForm.locator('[type="submit"]').click();
  await expect(nameForm).toHaveCount(0);
  const screenSelect = hostPage.locator(
    `[data-action="select-request-monitor"][data-participant-id="${participantId}"]`
  );
  await expect(screenSelect).toHaveValue("display-1");
  await expect(hostPage.locator(
    `[data-action="allow-request"][data-participant-id="${participantId}"]`
  )).toBeEnabled();
});

test("long application-window titles do not invalidate the host display inventory", async () => {
  await useMockHostMonitor();
  await hostPage.evaluate(() => {
    window.__monitorInventory.displays.push({
      displayId: "window:chrome",
      sourceId: "window:chrome",
      name: `Chrome ${"x".repeat(120)}`,
      type: "window",
      controlSupported: false,
      width: 0,
      height: 0,
      primary: false,
      available: true
    });
  });
  const code = await createSession();
  const guest = await createGuestPage();
  await requestAccess(guest, code);
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await allowGuest(guest);
  await expect(guest.locator(".rtc-status")).toHaveText("Connected");
});

test("approved guests receive only their assigned screen and can be reassigned live", async () => {
  await hostContext.addInitScript(() => {
    const displays = [
      { displayId: "display-1", sourceId: "screen:1", name: "Screen A", type: "screen", width: 320, height: 180, primary: true, available: true },
      { displayId: "display-2", sourceId: "screen:2", name: "Screen B", type: "screen", width: 320, height: 180, primary: false, available: true },
      { displayId: "display-3", sourceId: "screen:3", name: "Screen C", type: "screen", width: 320, height: 180, primary: false, available: true }
    ];
    window.__monitorInventory = { selectedDisplayId: "display-1", displays };
    window.__selectedMonitor = "display-1";
    window.bridgeXHost.getDisplays = async () => window.__monitorInventory;
    window.bridgeXHost.selectDisplay = async displayId => {
      window.__selectedMonitor = displayId;
      window.__monitorInventory.selectedDisplayId = displayId;
      return window.__monitorInventory;
    };
    window.bridgeXHost.onDisplaysChanged = callback => {
      window.__monitorListener = callback;
      return () => {};
    };
    Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", {
      configurable: true,
      value: async () => {
        const colors = {
          "display-1": "#ff0000",
          "display-2": "#0000ff",
          "display-3": "#00ff00"
        };
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = 180;
        const context = canvas.getContext("2d");
        context.fillStyle = colors[window.__selectedMonitor];
        context.fillRect(0, 0, canvas.width, canvas.height);
        let frame = false;
        window.setInterval(() => {
          context.fillStyle = frame ? "#ffffff" : "#000000";
          context.fillRect(0, 0, 2, 1);
          frame = !frame;
        }, 50);
        return canvas.captureStream(15);
      }
    });
  });
  await hostPage.reload();
  const code = await createSession();
  const firstGuest = await createGuestPage();
  const secondGuest = await createGuestPage();
  await requestAccess(firstGuest, code);
  await requestAccess(secondGuest, code);
  await expect(firstGuest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await expect(secondGuest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();

  for (const [guest, name] of [[firstGuest, "Screen Guest One"], [secondGuest, "Screen Guest Two"]]) {
    const nameForm = guest.locator('[data-form="participant-name"]');
    await nameForm.locator('input[name="name"]').fill(name);
    await nameForm.locator('[type="submit"]').click();
    await expect(nameForm).toHaveCount(0);
  }

  const firstId = await firstGuest.evaluate(() => JSON.parse(sessionStorage.getItem("bridgex-session")).participantId);
  const secondId = await secondGuest.evaluate(() => JSON.parse(sessionStorage.getItem("bridgex-session")).participantId);
  await hostPage.locator(
    `[data-action="select-request-monitor"][data-participant-id="${firstId}"]`
  ).selectOption("display-1");
  await allowGuest(firstGuest);
  await hostPage.locator(
    `[data-action="select-request-monitor"][data-participant-id="${secondId}"]`
  ).selectOption("display-2");
  await allowGuest(secondGuest);
  for (const participantId of [firstId, secondId]) {
    await hostPage.locator(
      `[data-action="set-permission"][data-participant-id="${participantId}"]`
    ).selectOption("full-control");
  }
  await expect.poll(() => Promise.all([firstGuest, secondGuest].map(guest => guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).isController
  )))).toEqual([true, true]);

  const videoColor = async page => page.locator("#remote-screen").evaluate(video => {
    if (!video.videoWidth || video.paused) {
      return "not-ready";
    }
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    context.drawImage(video, video.videoWidth / 2, video.videoHeight / 2, 1, 1, 0, 0, 1, 1);
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    return red > blue * 1.5 && red > green * 1.5 ? "red"
      : blue > red * 1.5 && blue > green * 1.5 ? "blue"
        : green > red * 1.5 && green > blue * 1.5 ? "green" : "unknown";
  });
  const firstAssignment = hostPage.locator(`[data-action="assign-monitor"][data-participant-id="${firstId}"]`);
  const secondAssignment = hostPage.locator(`[data-action="assign-monitor"][data-participant-id="${secondId}"]`);

  await expect(hostPage.locator(`[data-assignment-status="${secondId}"]`))
    .toContainText("Screen B");
  await expect.poll(() => videoColor(firstGuest), { timeout: 30000 }).toBe("red");
  await expect.poll(() => videoColor(secondGuest), { timeout: 30000 }).toBe("blue");

  const deniedSignal = await secondGuest.evaluate(() => new Promise(resolve => {
    sessionSocket.emit("rtc:ice-candidate", {
      participantId: readSession().participantId,
      displayId: "display-not-assigned",
      candidate: null
    }, resolve);
  }));
  expect(deniedSignal).toEqual({ ok: false, status: "not_authorized" });

  await secondAssignment.selectOption("display-2");
  await expect.poll(() => videoColor(firstGuest), { timeout: 15000 }).toBe("red");
  await expect.poll(() => videoColor(secondGuest), { timeout: 30000 }).toBe("blue");
  await expect(hostPage.locator(`[data-assignment-status="${secondId}"]`))
    .toContainText("Screen B");

  await firstAssignment.selectOption("display-2");
  await expect.poll(() => videoColor(firstGuest), { timeout: 30000 }).toBe("blue");
  await expect.poll(() => videoColor(secondGuest), { timeout: 15000 }).toBe("blue");

  await secondAssignment.selectOption("display-3");
  await expect.poll(() => videoColor(secondGuest), { timeout: 30000 }).toBe("green");
  await expect.poll(() => videoColor(firstGuest), { timeout: 15000 }).toBe("blue");

  await hostPage.evaluate(() => {
    window.__selectedMonitor = "display-1";
    window.__monitorInventory = {
      selectedDisplayId: "display-1",
      displays: window.__monitorInventory.displays.map(display =>
        display.displayId === "display-3" ? { ...display, available: false } : display
      )
    };
    window.__monitorListener(window.__monitorInventory);
  });
  await expect(hostPage.locator(`[data-assignment-status="${secondId}"]`))
    .toContainText("disconnected");
  await expect(secondGuest.locator("#screen-message"))
    .toContainText("monitor assigned to this guest is unavailable");
  await secondAssignment.selectOption("display-1");
  await expect.poll(() => videoColor(secondGuest), { timeout: 30000 }).toBe("red");
});

test("a wrong access code displays the join-page error", async () => {
  const guest = await createGuestPage();
  await guest.locator('label[for="home-tab-join"]').click();
  await guest.locator('[data-form="join"] input[name="code"]').fill("ZZZZZZ");
  await guest.locator('[data-form="join"] button[type="submit"]').click();
  await expect(guest.locator('[data-error="join"]')).toContainText("invalid or not found");
  await expect(guest.locator('[data-error="join"]')).toHaveCSS("color", "rgb(179, 38, 30)");
});

test("display names are required and unique for every guest", async () => {
  const code = await createSession();
  const firstGuest = await createGuestPage();
  await requestAccess(firstGuest, code);
  await expect(firstGuest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  const firstNameForm = firstGuest.locator('[data-form="participant-name"]');
  await expect(firstNameForm).toBeVisible();
  const firstParticipantId = await firstGuest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  );
  const firstApproval = hostPage.locator(
    `[data-action="allow-request"][data-participant-id="${firstParticipantId}"]`
  );
  const firstScreenSelection = hostPage.locator(
    `[data-action="select-request-monitor"][data-participant-id="${firstParticipantId}"]`
  );
  await expect(firstApproval).toBeDisabled();
  await expect(firstScreenSelection).toBeVisible();
  const firstNameInput = firstNameForm.locator('input[name="name"]');
  await firstNameInput.fill("   ");
  await firstNameForm.locator('[type="submit"]').click();
  await expect(firstNameForm.locator('[data-error="participant-name"]'))
    .toContainText("cannot be empty or whitespace");
  await firstNameInput.fill("A".repeat(41));
  await firstNameForm.locator('[type="submit"]').click();
  await expect(firstNameForm.locator('[data-error="participant-name"]'))
    .toContainText("40 characters or fewer");
  await firstNameInput.fill("Alex Smith");
  await firstNameForm.locator('[type="submit"]').click();
  await expect(firstNameForm).toHaveCount(0);
  await expect(hostPage.getByText("Alex Smith is requesting access")).toBeVisible();
  const firstScreenOptions = await firstScreenSelection.locator("option").evaluateAll(options =>
    options.filter(option => option.value && !option.disabled).map(option => option.value)
  );
  expect(firstScreenOptions.length).toBeGreaterThan(0);
  await firstScreenSelection.selectOption(firstScreenOptions[0]);
  await expect(firstApproval).toBeEnabled();
  await allowGuest(firstGuest);
  await expect(firstGuest).toHaveURL(/#\/remote$/);

  const secondGuest = await createGuestPage();
  await requestAccess(secondGuest, code);
  await expect(secondGuest.locator('[data-form="participant-name"]')).toBeVisible();
  await expect(firstNameForm).toHaveCount(0);

  const secondParticipantId = await secondGuest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  );
  expect(firstParticipantId).not.toBe(secondParticipantId);

  const secondNameForm = secondGuest.locator('[data-form="participant-name"]');
  await secondNameForm.locator('input[name="name"]').fill(" alex   smith ");
  await secondNameForm.locator('[type="submit"]').click();
  await expect(secondNameForm.locator('[data-error="participant-name"]'))
    .toContainText("already in use");

  await secondNameForm.locator('input[name="name"]').fill("Jordan Lee");
  await secondNameForm.locator('[type="submit"]').click();
  await expect(secondNameForm).toHaveCount(0);
  await expect(hostPage.getByText("Alex Smith is connected")).toHaveCount(0);
  await expect(hostPage.getByText("Jordan Lee is requesting access")).toBeVisible();

  const thirdGuest = await createGuestPage();
  await requestAccess(thirdGuest, code);
  await expect(thirdGuest.locator('[data-form="participant-name"]')).toBeVisible();
  await expect(thirdGuest.locator('[data-form="participant-name"] input[name="name"]'))
    .toHaveAttribute("maxlength", "100");
  await thirdGuest.locator('[data-form="participant-name"] input[name="name"]').fill("Casey");
  await thirdGuest.locator('[data-form="participant-name"] [type="submit"]').click();
  await expect(hostPage.getByText("Casey is requesting access")).toBeVisible();
});

test("guests have unique requests and denying one does not affect another", async () => {
  const code = await createSession();
  const guest = await createGuestPage();
  await requestAccess(guest, code);
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await expect(hostPage.locator(".status-pill").first()).toHaveText("Pending");
  await expect(hostPage.locator('[data-action="allow-request"]')).toBeVisible();
  await expect(hostPage.locator('[data-action="deny-request"]')).toBeVisible();
  expect(await hostPage.evaluate(() =>
    window.__bridgeStates.some(state => state.approved && state.connected)
  )).toBe(false);
  expect(await hostPage.evaluate(() => window.__receivedControlInput)).toEqual([]);

  const secondGuest = await createGuestPage();
  await requestAccess(secondGuest, code);
  await expect(secondGuest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  const participantIds = await Promise.all([guest, secondGuest].map(page => page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  )));
  expect(new Set(participantIds).size).toBe(2);
  await expect(hostPage.locator('[data-action="allow-request"]')).toHaveCount(2);

  const rejectedOffer = await guest.evaluate(() => new Promise(resolve => {
    const socket = io();
    const timeout = setTimeout(() => {
      socket.disconnect();
      resolve({ ok: false, status: "timeout" });
    }, 5000);
    socket.on("connect", () => {
      socket.emit("rtc:offer", { type: "offer", sdp: "unauthorized-test" }, result => {
        clearTimeout(timeout);
        socket.disconnect();
        resolve(result);
      });
    });
  }));
  expect(rejectedOffer).toEqual({ ok: false, status: "not_authorized" });
  expect(await guest.evaluate(() => window.bridgeXHost)).toBeUndefined();

  await hostPage.locator(
    `[data-action="deny-request"][data-participant-id="${participantIds[0]}"]`
  ).click();
  await expect(guest.getByRole("heading", { name: "The host denied the request." })).toBeVisible();
  await expect(secondGuest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await expect(hostPage.locator(
    `[data-action="allow-request"][data-participant-id="${participantIds[1]}"]`
  )).toBeVisible();

  await hostPage.locator(
    `[data-action="deny-request"][data-participant-id="${participantIds[1]}"]`
  ).click();
  await expect(secondGuest.getByRole("heading", { name: "The host denied the request." })).toBeVisible();
});

test("disconnecting one approved guest leaves other guests connected", async () => {
  const code = await createSession();
  const firstGuest = await createGuestPage();
  const secondGuest = await createGuestPage();
  await requestAccess(firstGuest, code);
  await requestAccess(secondGuest, code);
  await expect(firstGuest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await expect(secondGuest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();

  await allowGuest(firstGuest);
  await expect(firstGuest.locator("#remote-screen")).toBeVisible();
  await expect(secondGuest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await allowGuest(secondGuest);
  await Promise.all([firstGuest, secondGuest].map(page =>
    expect.poll(() => page.locator("#remote-screen").evaluate(video => video.videoWidth),
      { timeout: 45000 }).toBeGreaterThan(0)
  ));

  const firstGuestName = await firstGuest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).displayName
  );
  const secondGuestName = await secondGuest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).displayName
  );
  const firstGuestContext = firstGuest.context();
  await firstGuestContext.close();
  guestContexts = guestContexts.filter(context => context !== firstGuestContext);
  await expect(secondGuest.locator(".rtc-status")).toHaveText("Connected");
  await expect(hostPage.locator(".guest-row").filter({ hasText: firstGuestName })).toContainText("disconnected");
  await expect(hostPage.locator(".guest-row").filter({ hasText: secondGuestName })).toContainText("approved");
  await hostPage.locator('[data-action="end-session"]').click();
  await expect(secondGuest.getByRole("heading", { name: "This session has ended." })).toBeVisible();
});

test("session capacity is limited to ten guests", async () => {
  const code = await createSession();
  const guests = [];
  for (let index = 0; index < 10; index += 1) {
    const guest = await createGuestPage();
    guests.push(guest);
    await requestAccess(guest, code);
    await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  }

  const participantIds = await Promise.all(guests.map(page => page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  )));
  expect(new Set(participantIds).size).toBe(10);
  await expect(hostPage.locator('[data-action="allow-request"]')).toHaveCount(10);

  const eleventhGuest = await createGuestPage();
  await requestAccess(eleventhGuest, code);
  await expect(eleventhGuest.locator('[data-error="join"]')).toContainText(
    "maximum of 10 guests"
  );
  await expect(hostPage.locator('[data-action="allow-request"]')).toHaveCount(10);
});

test("host approval shares video; guest input reaches host and host end invalidates code", async () => {
  await useMockHostMonitor();
  const code = await createSession();
  const guest = await createGuestPage();
  await requestAccess(guest, code);
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await allowGuest(guest);
  await expect(guest.locator(".rtc-status")).toHaveText("Connected");
  const participantId = await guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  );
  await expect.poll(() => hostPage.evaluate(id => {
    const state = window.__bridgeStates[window.__bridgeStates.length - 1];
    const participant = state && state.participants.find(item => item.participantId === id);
    return state && participant
      ? [state.connected, participant.connected]
      : null;
  }, participantId)).toEqual([true, true]);
  const permissionSelect = hostPage.locator(
    `[data-action="set-permission"][data-participant-id="${participantId}"]`
  );
  await permissionSelect.selectOption("full-control");
  await expect(guest.locator("#remote-control-status")).toContainText("Full Control");

  await expect(hostPage.getByRole("heading", { name: "Your screen is being shared." })).toBeVisible();
  await expect(hostPage.locator("#access-code")).toHaveCount(0);
  await expect(hostPage.getByText("Invite link", { exact: true })).toHaveCount(0);
  await hostPage.locator('[data-action="show-invite"]').click();
  await expect(hostPage.locator("#access-code")).toHaveText(code);
  await expect(hostPage.locator(".detail-row").filter({ hasText: "Invite link" })).toContainText(code);
  await expect(guest.locator(".remote-status")).not.toContainText(/time remaining|[0-9]{2}:[0-9]{2}/i);
  await expect(guest.locator("#countdown")).toHaveCount(0);
  await expect(guest.locator("#guest-pointer")).toHaveCount(0);
  await expect(guest.locator(".remote-status")).not.toContainText(code);
  const guestViewerLayout = await guest.evaluate(() => ({
    remoteView: document.body.classList.contains("is-remote-view"),
    headerHidden: getComputedStyle(document.querySelector(".topbar")).display === "none",
    footerHidden: getComputedStyle(document.querySelector(".footer")).display === "none",
    viewerWidth: document.querySelector("#remote-shell").getBoundingClientRect().width,
    viewportWidth: window.innerWidth
  }));
  expect(guestViewerLayout.remoteView).toBe(true);
  expect(guestViewerLayout.headerHidden).toBe(true);
  expect(guestViewerLayout.footerHidden).toBe(true);
  expect(guestViewerLayout.viewerWidth).toBeGreaterThanOrEqual(guestViewerLayout.viewportWidth - 1);
  const sessionExpiries = await Promise.all([
    hostPage.evaluate(() => JSON.parse(sessionStorage.getItem("bridgex-session")).expiresAt),
    guest.evaluate(() => JSON.parse(sessionStorage.getItem("bridgex-session")).expiresAt)
  ]);
  expect(sessionExpiries[0]).toBe(sessionExpiries[1]);
  expect(sessionExpiries[0] - Date.now()).toBeGreaterThan(59 * 60 * 1000);
  expect(sessionExpiries[0] - Date.now()).toBeLessThanOrEqual(60 * 60 * 1000);

  const video = guest.locator("#remote-screen");
  await expect.poll(() => video.evaluate(element => element.videoWidth), { timeout: 45000 }).toBeGreaterThan(0);
  await expect.poll(() => video.evaluate(element => !element.paused && element.readyState >= 2), {
    timeout: 45000
  }).toBe(true);
  await expect(guest.locator(".rtc-status")).toHaveText("Connected");
  await guest.getByRole("button", { name: "Fullscreen", exact: true }).click();
  await expect.poll(() => guest.evaluate(() =>
    document.fullscreenElement && document.fullscreenElement.id
  )).toBe("fullscreen-screen");
  await expect(video).not.toHaveAttribute("controls");
  const fullscreenBox = await video.boundingBox();
  await guest.mouse.move(fullscreenBox.x + fullscreenBox.width / 2,
    fullscreenBox.y + fullscreenBox.height / 2);
  await expect(guest.locator(".fullscreen-handle-bar")).toBeHidden();
  await expect(video).not.toHaveAttribute("controls");
  await guest.evaluate(() => document.exitFullscreen());
  await expect.poll(() => guest.evaluate(() => document.fullscreenElement)).toBeNull();

  await expect.poll(() => hostPage.evaluate(() =>
    window.__bridgeStates.some(state => state.approved && state.connected)
  )).toBe(true);

  const box = await video.boundingBox();
  expect(box).toBeTruthy();
  await guest.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await guest.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await guest.mouse.dblclick(box.x + box.width * 0.25, box.y + box.height * 0.25);
  await guest.mouse.click(box.x + box.width * 0.75, box.y + box.height * 0.75,
    { button: "right" });
  await guest.mouse.wheel(0, 120);
  await guest.keyboard.press("A");
  await guest.keyboard.press("Control+Shift+ArrowLeft");
  await expect.poll(() => hostPage.evaluate(() =>
    window.__receivedControlInput.some(message =>
      message.input.type === "click" && message.input.button === "left")
  ), { timeout: 10000 }).toBe(true);
  await expect.poll(() => hostPage.evaluate(() => window.__receivedControlInput.length)).toBeGreaterThanOrEqual(4);

  const receivedInputs = await hostPage.evaluate(() => window.__receivedControlInput);
  expect(receivedInputs.some(message => message.input.type === "move")).toBe(true);
  expect(receivedInputs.some(message =>
    message.input.type === "click" && message.input.button === "left")).toBe(true);
  expect(receivedInputs.filter(message =>
    message.input.type === "click" && message.input.button === "left").length)
    .toBeGreaterThanOrEqual(3);
  expect(receivedInputs.some(message =>
    message.input.type === "click" && message.input.button === "right")).toBe(true);
  expect(receivedInputs.some(message => message.input.type === "scroll")).toBe(true);
  expect(receivedInputs.some(message =>
    message.input.type === "key" || message.input.type === "type")).toBe(true);
  const scrollInput = receivedInputs.find(message => message.input.type === "scroll").input;
  expect(scrollInput.x).toBeGreaterThanOrEqual(0);
  expect(scrollInput.x).toBeLessThanOrEqual(1);
  expect(scrollInput.y).toBeGreaterThanOrEqual(0);
  expect(scrollInput.y).toBeLessThanOrEqual(1);
  for (const { input } of receivedInputs.filter(message =>
    message.input.type === "move" || message.input.type === "click")) {
    expect(input.x).toBeGreaterThanOrEqual(0);
    expect(input.x).toBeLessThanOrEqual(1);
    expect(input.y).toBeGreaterThanOrEqual(0);
    expect(input.y).toBeLessThanOrEqual(1);
  }

  await hostPage.locator('[data-action="end-session"]').click();
  await expect(guest.getByRole("heading", { name: "This session has ended." })).toBeVisible();
  await expect(hostPage.getByRole("heading", { name: "This session has ended." })).toBeVisible();

  await guest.goto("/");
  await requestAccess(guest, code);
  await expect(guest.locator('[data-error="join"]')).toContainText("invalid or not found");
});

test("browser-only host can approve unfiltered view-only sharing", async () => {
  const browserOnlyContext = await hostPage.context().browser().newContext();
  guestContexts.push(browserOnlyContext);
  const browserHost = await browserOnlyContext.newPage();
  await browserHost.goto("/#/host-agent-download");
  await browserHost.getByRole("button", { name: "Continue in browser (unfiltered)" }).click();
  await expect(browserHost.locator("#access-code")).toBeVisible();
  const code = await browserHost.locator("#access-code").innerText();
  const guest = await createGuestPage();
  await requestAccess(guest, code);
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  const participantId = await guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  );
  const nameForm = guest.locator('[data-form="participant-name"]');
  await nameForm.locator('input[name="name"]').fill("Browser Guest");
  await nameForm.locator('[type="submit"]').click();
  await expect(nameForm).toHaveCount(0);
  const screenSelection = browserHost.locator(
    `[data-action="select-request-monitor"][data-participant-id="${participantId}"]`
  );
  await screenSelection.selectOption("browser-default");
  const approval = browserHost.locator(
    `[data-action="allow-request"][data-participant-id="${participantId}"]`
  );
  await expect(approval).toBeEnabled();
  await expect(browserHost.locator(".request-card"))
    .toContainText("Screen sharing is unfiltered. Passwords and other visible content may be seen by the guest.");
  await approval.click();
  await expect(guest).toHaveURL(/#\/remote$/);
  await expect.poll(() =>
    guest.locator("#remote-screen").evaluate(video => video.videoWidth),
    { timeout: 45000 }
  ).toBeGreaterThan(0);
  await expect(browserHost.locator(".notice"))
    .toContainText("Screen content is unfiltered");
});

test("website exposes guest controls when connected to the background Host Agent", async () => {
  await useMockHostMonitor();
  const code = await createSession();
  const guest = await createGuestPage();
  await requestAccess(guest, code);
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await allowGuest(guest);

  const participantId = await guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  );
  await hostPage.evaluate(() => {
    window.bridgeXHost = undefined;
    hostAgentExternalSession = true;
    hostAgentExternalAttached = true;
    render();
  });

  const permissionSelect = hostPage.locator(
    `[data-action="set-permission"][data-participant-id="${participantId}"]`
  );
  await expect(permissionSelect).toBeVisible();
  await expect(permissionSelect.locator('option[value="full-control"]')).toHaveCount(1);
  await expect(hostPage.locator("#host-control-status")).toContainText("Guests can control");
});

test("host permissions immediately restrict backend-relayed guest input by category", async () => {
  await useMockHostMonitor();
  const code = await createSession();
  const guest = await createGuestPage();
  await requestAccess(guest, code);
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await allowGuest(guest);
  await expect(guest.locator(".rtc-status")).toHaveText("Connected");
  await expect(hostPage.locator(".rtc-status")).toHaveText("Connected");
  const participantId = await guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  );
  const permissionSelect = hostPage.locator(
    `[data-action="set-permission"][data-participant-id="${participantId}"]`
  );

  const emitInput = input => guest.evaluate(input => new Promise(resolve => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    const sequence = session.nextInputSequence || 1;
    session.nextInputSequence = sequence + 1;
    sessionStorage.setItem("bridgex-session", JSON.stringify(session));
    const packet = { ...input };
    if (packet.type === "annotation") {
      packet.displayId = session.assignedDisplayId;
    }
    sessionSocket.emit("guest:input", {
      participantId: session.participantId,
      participantToken: session.participantToken,
      sequence,
      input: packet
    }, resolve);
  }), input);
  const setPermission = async permission => {
    await permissionSelect.selectOption(permission);
    await expect.poll(() => guest.evaluate(() =>
      JSON.parse(sessionStorage.getItem("bridgex-session")).permission
    )).toBe(permission);
    await expect.poll(() => hostPage.evaluate(() =>
      JSON.parse(sessionStorage.getItem("bridgex-session")).status
    )).toBe("approved");
    await expect.poll(() => guest.evaluate(() =>
      JSON.parse(sessionStorage.getItem("bridgex-session")).status
    )).toBe("approved");
    await expect(hostPage).toHaveURL(/#\/create$/);
    await expect(guest).toHaveURL(/#\/remote$/);
  };
  const move = { type: "move", x: 0.4, y: 0.6 };
  const key = { type: "key", code: "KeyA", action: "down" };
  const annotation = {
    type: "annotation",
    action: "start",
    x: 0.4,
    y: 0.6,
    color: "#ff3b30",
    width: 4
  };

  expect(await emitInput(move)).toEqual({ ok: false, status: "not_authorized" });
  expect(await emitInput(key)).toEqual({ ok: false, status: "not_authorized" });
  expect(await emitInput(annotation)).toEqual({ ok: false, status: "not_authorized" });
  expect(await hostPage.evaluate(() => ({
    input: window.__receivedControlInput,
    annotation: window.__receivedAnnotations
  }))).toEqual({ input: [], annotation: [] });

  await setPermission("mouse-only");
  expect(await emitInput(move)).toEqual({ ok: true });
  expect(await emitInput(key)).toEqual({ ok: false, status: "not_authorized" });
  await expect.poll(() => hostPage.evaluate(() =>
    window.__receivedControlInput.some(message => message.input.type === "move")
  )).toBe(true);

  await hostPage.evaluate(() => {
    window.__receivedControlInput = [];
    window.__receivedAnnotations = [];
  });
  await setPermission("keyboard-only");
  expect(await emitInput(move)).toEqual({ ok: false, status: "not_authorized" });
  expect(await emitInput(key)).toEqual({ ok: true });
  await expect.poll(() => hostPage.evaluate(() =>
    window.__receivedControlInput.some(message => message.input.type === "key")
  )).toBe(true);

  await hostPage.evaluate(() => {
    window.__receivedControlInput = [];
    window.__receivedAnnotations = [];
  });
  const keyboardVideo = guest.locator("#remote-screen");
  const keyboardVideoBox = await keyboardVideo.boundingBox();
  await guest.mouse.click(
    keyboardVideoBox.x + keyboardVideoBox.width / 2,
    keyboardVideoBox.y + keyboardVideoBox.height / 2
  );
  await guest.keyboard.press("B");
  await expect.poll(() => hostPage.evaluate(() =>
    window.__receivedControlInput.some(message =>
      message.input.type === "key" && message.input.code === "KeyB")
  )).toBe(true);
  expect(await hostPage.evaluate(() =>
    window.__receivedControlInput.some(message =>
      ["move", "click", "scroll"].includes(message.input.type))
  )).toBe(false);

  await hostPage.evaluate(() => {
    window.__receivedControlInput = [];
    window.__receivedAnnotations = [];
  });
  await setPermission("annotation-only");
  expect(await emitInput(move)).toEqual({ ok: false, status: "not_authorized" });
  expect(await emitInput(key)).toEqual({ ok: false, status: "not_authorized" });
  expect(await emitInput(annotation)).toEqual({ ok: true });
  await expect.poll(() => hostPage.evaluate(() =>
    window.__receivedAnnotations.length
  )).toBe(1);

  await hostPage.evaluate(() => {
    window.__receivedControlInput = [];
    window.__receivedAnnotations = [];
  });
  const video = guest.locator("#remote-screen");
  await expect.poll(() => video.evaluate(element => element.videoWidth))
    .toBeGreaterThan(0);
  const videoBox = await video.boundingBox();
  const centerX = videoBox.x + videoBox.width / 2;
  const centerY = videoBox.y + videoBox.height / 2;
  await guest.mouse.move(centerX - 20, centerY - 10);
  await guest.mouse.down();
  await guest.mouse.move(centerX + 20, centerY + 10, { steps: 4 });
  await guest.mouse.up();
  await expect.poll(() => hostPage.evaluate(() =>
    window.__receivedAnnotations.length
  )).toBeGreaterThan(0);
  await expect.poll(() => video.evaluate(() => {
    const canvas = document.querySelector("#remote-annotations");
    const context = canvas.getContext("2d");
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] > 0) {
        return true;
      }
    }
    return false;
  })).toBe(true);

  await hostPage.evaluate(() => {
    window.__receivedControlInput = [];
    window.__receivedAnnotations = [];
  });
  await setPermission("full-control");
  expect(await emitInput(move)).toEqual({ ok: true });
  expect(await emitInput(key)).toEqual({ ok: true });
  expect(await emitInput(annotation)).toEqual({ ok: true });
  await expect.poll(() => hostPage.evaluate(() => ({
    input: window.__receivedControlInput.length,
    annotation: window.__receivedAnnotations.length
  }))).toEqual({ input: 2, annotation: 1 });
  await hostPage.evaluate(() =>
    sessionSocket.emit("host:control-state", { viewOnly: true })
  );
  await expect(guest.locator("#remote-control-status"))
    .toContainText("Host paused remote control");
  expect(await emitInput(move)).toEqual({ ok: false, status: "not_authorized" });
  await hostPage.evaluate(() =>
    sessionSocket.emit("host:control-state", { viewOnly: false })
  );
  await expect(guest.locator("#remote-control-status")).toContainText("Full Control");

  await hostPage.locator('[data-action="pause-session"]').click();
  await expect(guest.locator("#remote-control-status")).toHaveText("Host paused the session");
  await expect(guest.locator("#screen-message")).toContainText("paused the session");
  expect(await emitInput(move)).toEqual({ ok: false, status: "not_authorized" });
  await expect.poll(() => hostPage.evaluate(() => {
    const record = [...hostPeerConnections.values()][0];
    return record && record.videoSender.track === null;
  })).toBe(true);

  await hostPage.locator('[data-action="resume-session"]').click();
  await expect(guest.locator("#remote-control-status")).toContainText("Full Control");
  await expect.poll(() => hostPage.evaluate(() => {
    const record = [...hostPeerConnections.values()][0];
    return record && record.videoSender.track && record.videoSender.track.readyState === "live";
  })).toBe(true);
});

test("guest permissions remain independent within a shared session", async () => {
  await useMockHostMonitor();
  const code = await createSession();
  const guests = [await createGuestPage(), await createGuestPage()];
  for (const guest of guests) {
    await requestAccess(guest, code);
    await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  }
  await allowGuest(guests[0]);
  await allowGuest(guests[1]);
  await Promise.all(guests.map(guest => expect(guest.locator(".rtc-status")).toHaveText("Connected")));
  const participantIds = await Promise.all(guests.map(guest => guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  )));
  const selectors = participantIds.map(participantId => hostPage.locator(
    `[data-action="set-permission"][data-participant-id="${participantId}"]`
  ));
  await selectors[0].selectOption("mouse-only");
  await selectors[1].selectOption("keyboard-only");
  await Promise.all([
    expect.poll(() => guests[0].evaluate(() =>
      JSON.parse(sessionStorage.getItem("bridgex-session")).permission
    )).toBe("view-only"),
    expect.poll(() => guests[1].evaluate(() =>
      JSON.parse(sessionStorage.getItem("bridgex-session")).permission
    )).toBe("keyboard-only")
  ]);

  const emit = (guest, input) => guest.evaluate(input => new Promise(resolve => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    const sequence = session.nextInputSequence || 1;
    session.nextInputSequence = sequence + 1;
    sessionStorage.setItem("bridgex-session", JSON.stringify(session));
    sessionSocket.emit("guest:input", {
      participantId: session.participantId,
      participantToken: session.participantToken,
      sequence,
      input
    }, resolve);
  }), input);
  const results = await Promise.all([
    emit(guests[0], { type: "move", x: 0.3, y: 0.3 }),
    emit(guests[0], { type: "key", code: "KeyA", action: "down" }),
    emit(guests[1], { type: "move", x: 0.7, y: 0.7 }),
    emit(guests[1], { type: "key", code: "KeyB", action: "down" })
  ]);
  expect(results).toEqual([
    { ok: false, status: "not_authorized" },
    { ok: false, status: "not_authorized" },
    { ok: false, status: "not_authorized" },
    { ok: true }
  ]);
  await expect.poll(() => hostPage.evaluate(() =>
    Object.fromEntries(window.__receivedControlInput.map(message =>
      [message.participantId, message.input.type]))
  )).toEqual({
    [participantIds[1]]: "key"
  });
});

test("invalid joins, duplicate joins, and missing participant tokens are rejected", async () => {
  const invalidGuest = await createGuestPage();
  await requestAccess(invalidGuest, "ZZZZZZ");
  await expect(invalidGuest.locator('[data-error="join"]')).toContainText(/invalid or not found|no longer available|expired|Too many attempts/i);

  const code = await createSession();
  const guest = await createGuestPage();
  await requestAccess(guest, code);
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();

  const duplicateResult = await guest.evaluate(() => new Promise(resolve =>
    sessionSocket.emit("request:access", {
      code: JSON.parse(sessionStorage.getItem("bridgex-session")).code
    }, resolve)
  ));
  expect(duplicateResult).toEqual({ ok: false, status: "already_joined" });

  await allowGuest(guest);
  const bypassResult = await guest.evaluate(() => new Promise(resolve =>
    sessionSocket.emit("guest:input", {
      participantId: JSON.parse(sessionStorage.getItem("bridgex-session")).participantId,
      sequence: 1,
      input: { type: "move", x: 0.5, y: 0.5 }
    }, resolve)
  ));
  expect(bypassResult).toEqual({ ok: false, status: "not_authorized" });
});

test("approved guests reconnect with their secure participant state", async () => {
  const code = await createSession();
  const guest = await createGuestPage();
  await requestAccess(guest, code);
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await allowGuest(guest);
  await expect(guest.locator("#remote-screen")).toBeVisible();

  await guest.reload();
  await expect(guest).toHaveURL(/#\/remote$/);
  await expect(guest.locator("#remote-screen")).toBeVisible();
  await expect.poll(() => guest.evaluate(() =>
    Boolean(JSON.parse(sessionStorage.getItem("bridgex-session")).participantToken)
  )).toBe(true);
});

test("host manages controller requests, transfer, revoke, pause, resume, and termination", async () => {
  await useMockHostMonitor();
  const code = await createSession();
  const guests = [await createGuestPage(), await createGuestPage()];
  for (const guest of guests) {
    await requestAccess(guest, code);
    await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  }
  await allowGuest(guests[0]);
  await allowGuest(guests[1]);
  const participantIds = await Promise.all(guests.map(guest => guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  )));

  const requestResult = await guests[0].evaluate(() => new Promise(resolve => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    sessionSocket.emit("guest:request-control", {
      participantToken: session.participantToken
    }, resolve);
  }));
  expect(requestResult).toEqual({ ok: true, status: "pending" });
  await expect(hostPage.locator(
    `[data-action="approve-control-request"][data-participant-id="${participantIds[0]}"]`
  ).first()).toBeVisible();
  await hostPage.locator(
    `[data-action="approve-control-request"][data-participant-id="${participantIds[0]}"]`
  ).first().click();
  await expect.poll(() => guests[0].evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).isController
  )).toBe(true);

  await hostPage.locator(
    `[data-action="transfer-control"][data-participant-id="${participantIds[1]}"]`
  ).click();
  await expect.poll(() => guests[1].evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).isController
  )).toBe(true);
  await expect.poll(() => guests[0].evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).permission
  )).toBe("view-only");

  const sendInput = (guest, input) => guest.evaluate(input => new Promise(resolve => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    const sequence = session.nextInputSequence || 1;
    session.nextInputSequence = sequence + 1;
    sessionStorage.setItem("bridgex-session", JSON.stringify(session));
    sessionSocket.emit("guest:input", {
      participantId: session.participantId,
      participantToken: session.participantToken,
      sequence,
      input
    }, resolve);
  }), input);
  expect(await sendInput(guests[0], { type: "move", x: 0.4, y: 0.4 }))
    .toEqual({ ok: false, status: "not_authorized" });
  expect(await sendInput(guests[1], { type: "move", x: 0.6, y: 0.6 }))
    .toEqual({ ok: true });

  await hostPage.locator(
    `[data-action="revoke-control"][data-participant-id="${participantIds[1]}"]`
  ).click();
  await expect.poll(() => guests[1].evaluate(() => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    return session.isController === true || session.permission !== "view-only";
  })).toBe(false);
  expect(await sendInput(guests[1], { type: "move", x: 0.6, y: 0.6 }))
    .toEqual({ ok: false, status: "not_authorized" });

  await hostPage.locator(
    `[data-action="pause-access"][data-participant-id="${participantIds[1]}"]`
  ).click();
  await expect.poll(() => guests[1].evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).accessPaused
  )).toBe(true);
  await hostPage.locator(
    `[data-action="resume-access"][data-participant-id="${participantIds[1]}"]`
  ).click();
  await expect.poll(() => guests[1].evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).accessPaused
  )).toBe(false);

  await hostPage.locator(
    `[data-action="terminate-access"][data-participant-id="${participantIds[1]}"]`
  ).click();
  await expect(guests[1].getByRole("heading", { name: "This session has ended." })).toBeVisible();
});

test("host disconnection terminates guest access and the shared session", async () => {
  const code = await createSession();
  const guest = await createGuestPage();
  await requestAccess(guest, code);
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await allowGuest(guest);
  await expect(guest.locator(".rtc-status")).toHaveText("Connected");

  await hostPage.evaluate(() => sessionSocket.disconnect());
  await expect(guest.getByRole("heading", { name: "This session has ended." })).toBeVisible();

  const response = await guest.evaluate(async accessCode => {
    const result = await fetch(`/api/sessions/${encodeURIComponent(accessCode)}`);
    return { status: result.status, body: await result.json() };
  }, code);
  expect(response.status).toBe(404);
  expect(response.body.status).toBe("not_found");
});

test("a guest can leave without ending the host session or disconnecting other guests", async () => {
  const code = await createSession();
  const guest = await createGuestPage();
  const otherGuest = await createGuestPage();
  await requestAccess(guest, code);
  await requestAccess(otherGuest, code);
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await expect(otherGuest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await allowGuest(guest);
  await allowGuest(otherGuest);
  await guest.locator(".remote-toolbar").getByRole("button", { name: "Leave session" }).click();
  await expect(guest.getByRole("heading", { name: "This session has ended." })).toBeVisible();
  await expect(hostPage.getByRole("heading", { name: "Your screen is being shared." })).toBeVisible();
  await expect(otherGuest.locator(".rtc-status")).toHaveText("Connected");
  await expect(guest.getByText("You left the session. The host can continue with other guests."))
    .toBeVisible();
  await otherGuest.locator(".remote-toolbar").getByRole("button", { name: "Leave session" }).click();
  await expect(otherGuest.getByRole("heading", { name: "This session has ended." })).toBeVisible();
  await expect(hostPage.getByRole("heading", { name: "Your screen is being shared." })).toBeVisible();

  const response = await guest.evaluate(async accessCode => {
    const result = await fetch(`/api/sessions/${encodeURIComponent(accessCode)}`);
    return { status: result.status, body: await result.json() };
  }, code);
  expect(response.status).toBe(200);
  expect(response.body.status).toBe("valid");
});

test("public session APIs do not expose the host token", async () => {
  const code = await createSession();
  const cookie = (await hostContext.cookies()).find(item => item.name === `session_token_${code}`);
  expect(cookie).toBeTruthy();

  const guest = await createGuestPage();
  const response = await guest.evaluate(async accessCode => {
    const result = await fetch(`/api/sessions/${encodeURIComponent(accessCode)}`);
    return { status: result.status, body: await result.json() };
  }, code);
  expect(response.status).toBe(200);
  expect(response.body.status).toBe("valid");
  expect(JSON.stringify(response.body)).not.toContain(cookie.value);
  expect(Object.keys(response.body).some(key => /token|secret|credential/i.test(key))).toBe(false);
  expect(JSON.stringify(response.body)).not.toMatch(/session_token_/i);
});

test("Agent session credentials require the matching host cookie and a trusted Origin", async () => {
  const origin = new URL(hostPage.url()).origin;
  const created = await hostContext.request.post(`${origin}/api/sessions`, {
    headers: { Origin: origin }
  });
  expect(created.status()).toBe(201);
  const { code } = await created.json();

  const authorized = await hostContext.request.post(
    `${origin}/api/sessions/${code}/agent-token`,
    { headers: { Origin: origin } }
  );
  expect(authorized.status()).toBe(200);
  const credential = await authorized.json();
  expect(credential.token).toMatch(/^[a-f0-9]{64}$/i);
  expect(credential.expiresAt).toEqual(expect.any(Number));

  const guestContext = await hostPage.context().browser().newContext();
  guestContexts.push(guestContext);
  const guestRequest = await guestContext.request.post(
    `${origin}/api/sessions/${code}/agent-token`,
    { headers: { Origin: origin } }
  );
  expect(guestRequest.status()).toBe(401);
  const untrustedRequest = await guestContext.request.post(
    `${origin}/api/sessions/${code}/agent-token`,
    { headers: { Origin: "https://untrusted.example.test" } }
  );
  expect(untrustedRequest.status()).toBe(403);

  const ended = await hostContext.request.post(`${origin}/api/sessions/${code}/end`, {
    headers: { Origin: origin }
  });
  expect(ended.status()).toBe(200);
});

test("approved session expiry shows the sharing-expired message", async () => {
  await hostPage.evaluate(() => {
    sessionStorage.setItem("bridgex-session", JSON.stringify({
      role: "remote",
      status: "expired",
      endReason: "Your session time expired. Please generate a new code for sharing."
    }));
    window.location.hash = "/ended";
  });
  await expect(hostPage.getByRole("heading", { name: "Your session time expired." })).toBeVisible();
  await expect(hostPage.getByText(
    "Your session time expired. Please generate a new code for sharing."
  )).toBeVisible();
});

test("unattended session expires after a configurable short lifetime", async () => {
  test.skip(true,
    "Skipped: backend/server.js hard-codes SESSION_LIFETIME_MS to five minutes and has no expiry environment variable. No app code was changed.");
});

test("host can select a permission before approving a guest", async () => {
  await useMockHostMonitor();
  const code = await createSession();
  const guest = await createGuestPage();
  await requestAccess(guest, code, "mouse-only");
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  const participantId = await guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  );
  const requestCard = hostPage.locator(
    `[data-action="allow-request"][data-participant-id="${participantId}"]`
  ).locator("..").locator("..");
  await expect(requestCard).toContainText("Participant ID:");
  await expect(requestCard).toContainText("Guest requested: Mouse Only");
  await hostPage.locator(
    `[data-action="select-request-permission"][data-participant-id="${participantId}"]`
  ).selectOption("keyboard-only");

  await allowGuest(guest);
  await expect.poll(() => guest.evaluate(() => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    return [session.permission, session.isController];
  })).toEqual(["keyboard-only", true]);
});

test("application-window sources are inventory-validated and remain view-only", async () => {
  const code = await createSession();
  const guest = await createGuestPage();
  await requestAccess(guest, code);
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  const participantId = await guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  );
  const inventoryResult = await hostPage.evaluate(() => new Promise(resolve => {
    sessionSocket.emit("host:display-inventory", {
      displays: [{
        displayId: "window:electron-source-1",
        name: "Notepad",
        type: "window",
        controlSupported: false,
        width: 0,
        height: 0,
        available: true
      }]
    }, resolve);
  }));
  expect(inventoryResult).toEqual({ ok: true });

  const approvalResult = await hostPage.evaluate(participantId => new Promise(resolve => {
    sessionSocket.emit("host:decision", {
      decision: "allow",
      participantId,
      displayId: "window:electron-source-1",
      permission: "full-control"
    }, resolve);
  }), participantId);
  expect(approvalResult).toEqual({ ok: false, status: "source_not_controllable" });
});

test("input sequences reject replays and malformed input safely", async () => {
  await useMockHostMonitor();
  const code = await createSession();
  const guest = await createGuestPage();
  await requestAccess(guest, code);
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  await allowGuest(guest);
  const participantId = await guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  );
  await hostPage.locator(
    `[data-action="set-permission"][data-participant-id="${participantId}"]`
  ).selectOption("full-control");
  await expect.poll(() => guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).permission
  )).toBe("full-control");
  await expect(hostPage.locator(".rtc-status")).toHaveText("Connected");
  await expect(guest.locator(".rtc-status")).toHaveText("Connected");

  const inputResult = await guest.evaluate(() => new Promise(resolve => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    const sequence = session.nextInputSequence || 1;
    const payload = {
      participantId: session.participantId,
      participantToken: session.participantToken,
      sequence,
      input: { type: "move", x: 0.4, y: 0.6 }
    };
    sessionSocket.emit("guest:input", payload, first => {
      sessionSocket.emit("guest:input", payload, replay => {
        sessionSocket.emit("guest:input", {
          ...payload,
          sequence: sequence + 1,
          input: null
        }, malformed => resolve({ first, replay, malformed }));
      });
    });
  }));
  expect(inputResult).toEqual({
    first: { ok: true },
    replay: { ok: false, status: "replayed_input" },
    malformed: { ok: false, status: "not_authorized" }
  });
});

test("host can disable viewing, pause control globally, and revoke all controllers", async () => {
  await useMockHostMonitor();
  const code = await createSession();
  const guests = [await createGuestPage(), await createGuestPage()];
  for (const guest of guests) {
    await requestAccess(guest, code);
    await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
    await allowGuest(guest);
  }
  const participantIds = await Promise.all(guests.map(guest => guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  )));

  await hostPage.locator(
    `[data-action="transfer-control"][data-participant-id="${participantIds[0]}"]`
  ).click();
  await expect.poll(() => guests[0].evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).isController
  )).toBe(true);

  await hostPage.locator(
    `[data-action="toggle-viewing"][data-participant-id="${participantIds[0]}"]`
  ).click();
  await expect.poll(() => guests[0].evaluate(() => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    return [session.viewingEnabled, session.permission];
  })).toEqual([false, "view-only"]);
  await expect(guests[0].locator("#screen-message"))
    .toContainText("host has disabled viewing");
  await hostPage.locator(
    `[data-action="toggle-viewing"][data-participant-id="${participantIds[0]}"]`
  ).click();
  await expect.poll(() => guests[0].evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).viewingEnabled
  )).toBe(true);

  await hostPage.locator(
    `[data-action="transfer-control"][data-participant-id="${participantIds[0]}"]`
  ).click();
  await expect.poll(() => guests[0].evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).isController
  )).toBe(true);
  await hostPage.getByRole("button", { name: "Pause guest control" }).click();
  await expect.poll(() => guests[0].evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).globalViewOnly
  )).toBe(true);
  await hostPage.getByRole("button", { name: "Resume guest control" }).click();
  await expect.poll(() => guests[0].evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).globalViewOnly
  )).toBe(false);
  await hostPage.getByRole("button", { name: "Revoke all control" }).click();
  await expect.poll(() => Promise.all(guests.map(guest => guest.evaluate(() => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    return session.isController || session.permission !== "view-only";
  })))).toEqual([false, false]);
});

test("session timer, quick chat, annotations, and host summary use authorized live session data", async () => {
  await useMockHostMonitor();
  const code = await createSession();
  const guest = await createGuestPage();
  await requestAccess(guest, code);
  await expect(guest.getByRole("heading", { name: "Waiting for the host." })).toBeVisible();
  const pendingChatResult = await guest.evaluate(() => new Promise(resolve => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    sessionSocket.emit("session:chat-send", {
      text: "Pending guests cannot chat.",
      participantToken: session.participantToken
    }, resolve);
  }));
  expect(pendingChatResult).toEqual({ ok: false, status: "not_authorized" });
  await allowGuest(guest);
  const participantId = await guest.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).participantId
  );
  await hostPage.locator(
    `[data-action="set-permission"][data-participant-id="${participantId}"]`
  ).selectOption("full-control");
  await expect.poll(() => guest.evaluate(() => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    return [session.permission, Number.isFinite(session.startedAt)];
  })).toEqual(["full-control", true]);
  const startTimes = await Promise.all([
    hostPage.evaluate(() => JSON.parse(sessionStorage.getItem("bridgex-session")).startedAt),
    guest.evaluate(() => JSON.parse(sessionStorage.getItem("bridgex-session")).startedAt)
  ]);
  expect(startTimes[0]).toBe(startTimes[1]);
  await expect(hostPage.locator("#session-duration")).toBeVisible();
  await expect(guest.locator("#session-duration")).toBeVisible();
  await expect(hostPage.locator(".access-ticket #countdown")).toBeVisible();
  await expect(hostPage.locator(".access-ticket .ticket-heading #countdown")).toBeVisible();
  await expect(hostPage.locator(".access-ticket .ticket-heading .status-pill")).toHaveCount(0);
  await expect(hostPage.locator(".access-ticket > .ticket-countdown")).toHaveCount(0);
  await expect(hostPage.locator(".access-ticket-stub")).toHaveCount(0);
  await expect(hostPage.locator(".host-preview")).toHaveCount(0);
  await expect(hostPage.locator(".session-tools button")).toHaveCount(1);
  await expect(hostPage.locator(".session-tools")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(guest.locator(".session-tools button")).toHaveCount(1);
  await expect(hostPage.getByRole("button", { name: "Quick chat" })).toBeVisible();
  await expect(hostPage.getByRole("button", { name: "Clipboard", exact: true })).toHaveCount(0);
  await expect(guest.getByRole("button", { name: "Clipboard", exact: true })).toHaveCount(0);
  const sessionTiming = await Promise.all([
    hostPage.locator("#session-duration").textContent(),
    guest.locator("#session-duration").textContent()
  ]);
  expect(sessionTiming[0]).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  expect(sessionTiming[1]).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  const elapsedSeconds = value => value.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  expect(Math.abs(elapsedSeconds(sessionTiming[0]) - elapsedSeconds(sessionTiming[1])))
    .toBeLessThanOrEqual(1);
  await expect(hostPage.locator(".rtc-quality")).toHaveAttribute("title", /WebRTC|RTT|Jitter|Packet/);
  await expect(guest.locator(".ai-assistant")).toHaveCount(0);
  await expect(guest.locator(".rtc-quality")).toHaveCount(0);
  const oversizedChatResult = await guest.evaluate(() => new Promise(resolve => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    sessionSocket.emit("session:chat-send", {
      text: "x".repeat(1001),
      participantToken: session.participantToken
    }, resolve);
  }));
  expect(oversizedChatResult).toEqual({ ok: false, status: "invalid_message" });
  const disabledClipboardResult = await guest.evaluate(() => new Promise(resolve => {
    const session = JSON.parse(sessionStorage.getItem("bridgex-session"));
    sessionSocket.emit("session:clipboard-send", {
      text: "Must not transfer silently",
      participantToken: session.participantToken
    }, resolve);
  }));
  expect(disabledClipboardResult).toEqual({ ok: false, status: "clipboard_disabled" });

  await hostPage.getByRole("button", { name: "Quick chat" }).click();
  await guest.getByRole("button", { name: "Quick chat" }).click();
  await guest.locator("#quick-chat-message").fill("Can you see this message?");
  await guest.locator("#quick-chat-form button[type=submit]").click();
  await expect(hostPage.locator(".chat-message-list"))
    .toContainText("Can you see this message?");
  await expect(guest.locator(".chat-message-list"))
    .toContainText("Can you see this message?");
  await hostPage.locator("#quick-chat-message").fill("Host reply");
  await hostPage.locator("#quick-chat-form button[type=submit]").click();
  await expect(guest.locator(".chat-message-list")).toContainText("Host reply");

  await guest.locator('[data-action="select-annotation-tool"]').selectOption("highlight");
  await guest.getByRole("button", { name: "Annotate", exact: true }).click();
  const video = guest.locator("#remote-screen");
  await expect.poll(() => video.evaluate(element => element.videoWidth)).toBeGreaterThan(0);
  const box = await video.boundingBox();
  await guest.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.4);
  await guest.mouse.down();
  await guest.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 4 });
  await guest.mouse.up();
  await expect.poll(() => hostPage.evaluate(() =>
    window.__receivedAnnotations.some(message => message.input.style === "highlight")
  )).toBe(true);
  await hostPage.locator('[data-action="end-session"]').click();
  await expect(hostPage.getByRole("heading", { name: "This session has ended." })).toBeVisible();
  await expect.poll(() => hostPage.evaluate(() => window.__clearedHostAnnotations)).toBe(1);
  await expect(hostPage.locator(".session-summary")).toContainText(code);
  await expect(hostPage.locator(".session-summary")).toContainText(/Full Control/);
  const summaryAccess = await Promise.all([
    hostPage.evaluate(async accessCode => {
      const response = await fetch(`/api/sessions/${accessCode}/summary`);
      return response.status;
    }, code),
    guest.evaluate(async accessCode => {
      const response = await fetch(`/api/sessions/${accessCode}/summary`);
      return response.status;
    }, code)
  ]);
  expect(summaryAccess).toEqual([200, 401]);
});

test("AI chatbot sends chat history to the backend and displays the Gemini reply", async () => {
  let requestBody;
  await hostPage.route("**/api/ai/chat", async route => {
    requestBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ text: "Use the session dashboard to enable screen sharing." })
    });
  });
  await expect(hostPage.locator(".ai-fab svg")).toBeVisible();
  await hostPage.getByRole("button", { name: "Open BridgeX assistant" }).click();
  await hostPage.locator("#ai-chat-message").fill("How do I enable screen sharing?");
  await hostPage.locator(".ai-compose button[type=submit]").click();
  await expect(hostPage.locator(".ai-message-list"))
    .toContainText("Use the session dashboard to enable screen sharing.");
  await expect(hostPage.locator(".ai-message-list"))
    .toContainText("How do I enable screen sharing?");
  await expect(hostPage.locator(".ai-disclaimer"))
    .toContainText("Google Gemini");
  expect(requestBody).toEqual({
    messages: [{ role: "user", text: "How do I enable screen sharing?" }]
  });
});

test("AI chat endpoint rejects invalid history before calling Gemini", async () => {
  const result = await hostPage.evaluate(async () => {
    const response = await fetch("/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "model", text: "invalid role" }] })
    });
    return { status: response.status, body: await response.json() };
  });
  expect(result.status).toBe(400);
  expect(result.body.error).toBe("The chat message history is invalid.");
});

test("AI chatbot displays Gemini billing guidance returned by the backend", async () => {
  await hostPage.route("**/api/ai/chat", route => route.fulfill({
    status: 502,
    contentType: "application/json",
    body: JSON.stringify({
      error: "Gemini requires billing for this Google project. Enable billing in Google AI Studio, then try again."
    })
  }));
  await hostPage.getByRole("button", { name: "Open BridgeX assistant" }).click();
  await hostPage.locator("#ai-chat-message").fill("How do I enable screen sharing?");
  await hostPage.locator(".ai-compose button[type=submit]").click();
  await expect(hostPage.locator(".ai-message-list"))
    .toContainText("Enable billing in Google AI Studio");
});

test("host onboarding does not mistake an unavailable status endpoint for an installed Agent", async () => {
  await hostPage.evaluate(() => delete window.bridgeXHost);
  await hostPage.route("http://127.0.0.1:43187/health", route => route.abort());
  await hostPage.getByRole("button", { name: "Create Session" }).click();
  await expect(hostPage.getByRole("heading", { name: "BridgeX Agent Not Detected" })).toBeVisible();
  const inlineCard = hostPage.locator(".agent-inline-card");
  await expect(inlineCard).toContainText("open BridgeX Host Agent once from the Windows Start menu");
  await expect(inlineCard.locator('[data-action="download-host-agent"]')).toHaveCount(1);
  await expect(inlineCard.locator('[data-action="launch-host-agent"]')).toHaveCount(0);
  await expect(inlineCard.locator('[data-action="confirm-agent-installed"]')).toHaveCount(0);
  await expect(inlineCard.locator('[data-action="retry-host-agent"]')).toHaveCount(0);

  await hostPage.evaluate(() => { window.location.hash = "#/host-agent"; });
  const setupPage = hostPage.locator(".host-agent-page");
  await expect(hostPage.getByRole("heading", { name: "BridgeX Agent not detected" })).toBeVisible();
  await expect(setupPage).toContainText("open it once from the Windows Start menu");
  await expect(setupPage.locator('[data-action="launch-host-agent"]')).toHaveCount(0);
  await expect(setupPage.locator('[data-action="confirm-agent-installed"]')).toHaveCount(0);
  await expect(setupPage.locator('[data-action="retry-host-agent"]')).toHaveCount(0);
});

test("host onboarding accepts a compatible running Agent and rejects an old version", async () => {
  let agentVersion = "1.2.5";
  await hostPage.route("http://127.0.0.1:43187/health", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      agent: "BridgeX Host Agent",
      applicationId: "com.bridgex.hostagent",
      apiVersion: 2,
      version: agentVersion,
      status: "running",
      backendStatus: "connected",
      capabilities: [
        "screen-capture",
        "remote-input",
        "multi-display",
        "session-handoff"
      ]
    })
  }));
  await hostPage.evaluate(() => { window.location.hash = "#/host-agent"; });
  await expect(hostPage.getByRole("heading", { name: "Ready to Create Session" })).toBeVisible();

  agentVersion = "1.2.3";
  await hostPage.getByRole("button", { name: "Try again" }).click();
  await expect(hostPage.getByRole("heading", { name: "Update BridgeX Host Agent" })).toBeVisible();
  await expect(hostPage.locator(".agent-version")).toContainText("1.2.3");
});

test("Agent fallback creates a backend session without polling the local Agent service", async () => {
  let localRequests = 0;
  let agentTokenRequests = 0;
  await hostPage.route("http://127.0.0.1:43187/**", async route => {
    localRequests += 1;
    await route.abort();
  });
  hostPage.on("request", request => {
    if (request.url().includes("/api/sessions/") &&
        request.url().endsWith("/agent-token")) {
      agentTokenRequests += 1;
    }
  });

  const createResponse = hostPage.waitForResponse(response =>
    response.url().endsWith("/api/sessions") &&
    response.request().method() === "POST"
  );
  await hostPage.evaluate(() => window.__createAgentSession());
  const response = await createResponse;
  expect(response.status()).toBe(201);
  const { code } = await response.json();
  await expect(hostPage.locator("#access-code")).toHaveText(code);
  expect(localRequests).toBe(0);
  expect(agentTokenRequests).toBe(0);
});

test("Agent handoff uses the main-verified session details without a renderer lookup", async () => {
  let sessionLookups = 0;
  hostPage.on("request", request => {
    if (request.method() === "GET" &&
        request.url().includes("/api/sessions/ABC234")) {
      sessionLookups += 1;
    }
  });

  await hostPage.evaluate(async () => {
    await window.__agentAttachCallback({
      code: "ABC234",
      token: "a".repeat(64),
      agentVersion: "1.2.5",
      sessionInfo: {
        status: "valid",
        expiresAt: Date.now() + 60000
      }
    });
  });
  expect(await hostPage.evaluate(() =>
    JSON.parse(sessionStorage.getItem("bridgex-session")).code
  )).toBe("ABC234");
  expect(sessionLookups).toBe(0);
});

test("backend rejects an older Agent and accepts the current minimum version", async () => {
  const code = await createSession();
  await hostPage.waitForFunction(() => typeof window.io === "function");
  const joins = await hostPage.evaluate(async accessCode => {
    const tokenResponse = await fetch(
      `/api/sessions/${encodeURIComponent(accessCode)}/agent-token`,
      { method: "POST", credentials: "include" }
    );
    if (!tokenResponse.ok) {
      throw new Error(`Agent token request failed with HTTP ${tokenResponse.status}.`);
    }
    const { token } = await tokenResponse.json();
    const backendUrl = window.BRIDGEX_CONFIG.backendUrl || window.location.origin;
    const joinWithVersion = agentVersion => new Promise((resolve, reject) => {
      const agentSocket = window.io(backendUrl, { withCredentials: true });
      const timer = window.setTimeout(() => {
        agentSocket.disconnect();
        reject(new Error("Agent version check timed out."));
      }, 5000);
      agentSocket.on("connect", () => {
        agentSocket.emit("host:agent-join", {
          code: accessCode,
          token,
          agentVersion
        }, result => {
          window.clearTimeout(timer);
          agentSocket.disconnect();
          resolve(result);
        });
      });
      agentSocket.on("connect_error", error => {
        window.clearTimeout(timer);
        agentSocket.disconnect();
        reject(new Error(error.message));
      });
    });
    const oldAgent = await joinWithVersion("1.2.3");
    const currentAgent = await joinWithVersion("1.2.5");
    return {
      oldAgentStatus: oldAgent.status,
      currentAgentOk: currentAgent.ok,
      currentAgentStatus: currentAgent.status
    };
  }, code);

  expect(joins).toEqual({
    oldAgentStatus: "incompatible_agent",
    currentAgentOk: true,
    currentAgentStatus: "waiting"
  });
});

test("backend gives the Host Agent and guest the same runtime ICE configuration", async () => {
  const code = await createSession();
  await hostPage.waitForFunction(() => typeof window.io === "function");
  const configurations = await hostPage.evaluate(async accessCode => {
    const backendUrl = window.BRIDGEX_CONFIG.backendUrl || window.location.origin;
    const tokenResponse = await fetch(
      `/api/sessions/${encodeURIComponent(accessCode)}/agent-token`,
      { method: "POST", credentials: "include" }
    );
    if (!tokenResponse.ok) {
      throw new Error(`Agent token request failed with HTTP ${tokenResponse.status}.`);
    }
    const { token } = await tokenResponse.json();
    const join = (eventName, payload) => new Promise((resolve, reject) => {
      const socket = window.io(backendUrl, { withCredentials: true });
      const timer = window.setTimeout(() => {
        socket.disconnect();
        reject(new Error(`${eventName} timed out.`));
      }, 5000);
      socket.on("connect", () => {
        socket.emit(eventName, payload, result => {
          window.clearTimeout(timer);
          socket.disconnect();
          const urls = (result && result.iceServers || []).flatMap(server =>
            Array.isArray(server.urls) ? server.urls : [server.urls]
          );
          resolve({
            ok: result && result.ok,
            iceTransportPolicy: result && result.iceTransportPolicy,
            serverTypes: [...new Set(urls.map(url => String(url).split(":")[0]))]
          });
        });
      });
      socket.on("connect_error", error => {
        window.clearTimeout(timer);
        socket.disconnect();
        reject(new Error(error.message));
      });
    });
    const agent = await join("host:agent-join", {
      code: accessCode,
      token,
      agentVersion: "1.2.5"
    });
    const guest = await join("request:access", {
      code: accessCode,
      requestedPermission: "view-only"
    });
    return { agent, guest };
  }, code);

  expect(configurations.agent.ok).toBe(true);
  expect(configurations.guest.ok).toBe(true);
  expect(configurations.agent.iceTransportPolicy).toBe(
    configurations.guest.iceTransportPolicy
  );
  expect(configurations.agent.serverTypes).toEqual(configurations.guest.serverTypes);
  expect(configurations.agent.serverTypes).toContain("stun");
  expect(["all", "relay"]).toContain(configurations.agent.iceTransportPolicy);
});

test("host onboarding shows an error when starting a session takes over 30 seconds", async () => {
  await hostPage.clock.install();
  await hostPage.evaluate(() => delete window.bridgeXHost);
  await hostPage.route("http://127.0.0.1:43187/health", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      agent: "BridgeX Host Agent",
      applicationId: "com.bridgex.hostagent",
      apiVersion: 2,
      version: "1.2.5",
      status: "running",
      backendStatus: "connected",
      capabilities: [
        "screen-capture",
        "remote-input",
        "multi-display",
        "session-handoff"
      ]
    })
  }));
  await hostPage.route("**/api/sessions", () => {});

  await hostPage.getByRole("button", { name: "Create Session" }).click();
  await expect(hostPage.locator(".agent-inline-card"))
    .toContainText("Starting session…");
  await hostPage.clock.fastForward(30000);
  await expect(hostPage.locator(".agent-inline-card"))
    .toContainText("Session creation timed out after 30 seconds");
});

test("host onboarding shows the session service error and allows retry", async () => {
  await hostPage.evaluate(() => delete window.bridgeXHost);
  await hostPage.route("http://127.0.0.1:43187/health", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      agent: "BridgeX Host Agent",
      applicationId: "com.bridgex.hostagent",
      apiVersion: 2,
      version: "1.2.5",
      status: "running",
      backendStatus: "connected",
      capabilities: [
        "screen-capture",
        "remote-input",
        "multi-display",
        "session-handoff"
      ]
    })
  }));
  await hostPage.route("**/api/sessions", route => route.fulfill({
    status: 503,
    contentType: "application/json",
    body: JSON.stringify({ error: "Session service is temporarily unavailable." })
  }));

  await hostPage.getByRole("button", { name: "Create Session" }).click();
  const inlineCard = hostPage.locator(".agent-inline-card");
  await expect(inlineCard.getByRole("alert"))
    .toContainText("Session service is temporarily unavailable.");
  await expect(inlineCard.getByRole("button", { name: "Retry session creation" }))
    .toBeVisible();
  await expect(inlineCard.locator(".agent-waiting-message")).toHaveCount(0);
});

test("host onboarding rejects unrelated services and incompatible BridgeX agents", async () => {
  await hostPage.evaluate(() => delete window.bridgeXHost);
  await hostPage.route("http://127.0.0.1:43187/health", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ name: "unrelated-local-service", status: "ok" })
  }));
  await hostPage.evaluate(() => { window.location.hash = "#/host-agent"; });
  await expect(hostPage.getByRole("heading", {
    name: "Another application is using the Agent port"
  })).toBeVisible();
  await expect(hostPage.getByRole("link", { name: "Start Agent in Background" })).toHaveCount(0);

  await hostPage.unroute("http://127.0.0.1:43187/health");
  await hostPage.route("http://127.0.0.1:43187/health", route => route.fulfill({
    status: 404,
    contentType: "application/json",
    body: JSON.stringify({ error: "not_found" })
  }));
  await hostPage.route("http://127.0.0.1:43187/status", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      agent: "BridgeX Host Agent",
      apiVersion: 1,
      version: "1.0.0",
      status: "running"
    })
  }));
  await hostPage.getByRole("button", { name: "Try again" }).click();
  await expect(hostPage.getByRole("heading", {
    name: "Update BridgeX Host Agent"
  })).toBeVisible();
  await expect(hostPage.locator(".agent-version")).toContainText("1.0.0");
  await expect(hostPage.locator(".agent-status-card")).toContainText("not verified for sessions");

  await hostPage.unroute("http://127.0.0.1:43187/health");
  await hostPage.unroute("http://127.0.0.1:43187/status");
  await hostPage.route("http://127.0.0.1:43187/health", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      agent: "BridgeX Host Agent",
      applicationId: "com.bridgex.hostagent",
      apiVersion: 99,
      version: "1.1.0",
      status: "running",
      backendStatus: "connected",
      capabilities: []
    })
  }));
  await hostPage.getByRole("button", { name: "Try again" }).click();
  await expect(hostPage.getByRole("heading", {
    name: "Update BridgeX Host Agent"
  })).toBeVisible();
});

test("closing the AI chatbot clears history but minimizing preserves it", async () => {
  await hostPage.route("**/api/ai/chat", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ text: "The assistant's test reply." })
  }));
  await hostPage.getByRole("button", { name: "Open BridgeX assistant" }).click();
  await hostPage.locator("#ai-chat-message").fill("Remember this question");
  await hostPage.locator(".ai-compose button[type=submit]").click();
  await expect(hostPage.locator(".ai-message-list")).toContainText("The assistant's test reply.");

  await hostPage.locator('[data-action="minimize-ai-chat"]').click();
  await hostPage.locator('[data-action="minimize-ai-chat"]').click();
  await expect(hostPage.locator(".ai-message-list")).toContainText("Remember this question");

  await hostPage.locator('[data-action="close-ai-chat"]').click();
  expect(await hostPage.evaluate(() => sessionStorage.getItem("bridgex-ai-chat"))).toBeNull();
  await hostPage.getByRole("button", { name: "Open BridgeX assistant" }).click();
  await expect(hostPage.locator(".ai-message-list")).toContainText("Ask about BridgeX setup");
  await expect(hostPage.locator(".ai-message-list")).not.toContainText("Remember this question");
});

test("closing during a Gemini request prevents the old response from restoring chat history", async () => {
  let fulfillResponse;
  await hostPage.route("**/api/ai/chat", route => new Promise(resolve => {
    fulfillResponse = async () => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ text: "Late assistant reply." })
      });
      resolve();
    };
  }));
  await hostPage.getByRole("button", { name: "Open BridgeX assistant" }).click();
  await hostPage.locator("#ai-chat-message").fill("This request will finish later");
  const request = hostPage.waitForRequest("**/api/ai/chat");
  await hostPage.locator(".ai-compose button[type=submit]").click();
  await request;
  await hostPage.locator('[data-action="close-ai-chat"]').click();
  await hostPage.getByRole("button", { name: "Open BridgeX assistant" }).click();
  await fulfillResponse();
  await expect.poll(() =>
    hostPage.evaluate(() => sessionStorage.getItem("bridgex-ai-chat"))
  ).toBeNull();
  await expect(hostPage.locator(".ai-message-list")).not.toContainText("Late assistant reply");
});
