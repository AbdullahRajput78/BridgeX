const BACKEND_URL = "https://api.aabdullah.site";
const TRUSTED_CREATION_ORIGIN = "https://aabdullah.site";
const origins = [
  null,
  "null",
  "file://",
  "app://bridgex",
  "https://aabdullah.site",
  "https://api.aabdullah.site"
];

function headerOrAbsent(response, name) {
  return response.headers.get(name) || "<absent>";
}

async function printResult(label, response) {
  const body = (await response.text()).replace(/[\r\n\t]/g, " ").slice(0, 200);
  console.log(
    `${label} | HTTP ${response.status} | ` +
    `Access-Control-Allow-Origin: ${headerOrAbsent(response, "access-control-allow-origin")} | ` +
    `Access-Control-Allow-Credentials: ${headerOrAbsent(response, "access-control-allow-credentials")} | ` +
    `Body: ${body || "<empty>"}`
  );
}

async function run() {
  let code = null;
  let ownerCookie = null;
  try {
    const createResponse = await fetch(`${BACKEND_URL}/api/sessions`, {
      method: "POST",
      headers: { Origin: TRUSTED_CREATION_ORIGIN },
      credentials: "include",
      cache: "no-store"
    });
    if (!createResponse.ok) {
      throw new Error(`Could not create a temporary diagnostic session (HTTP ${createResponse.status}).`);
    }
    const created = await createResponse.json();
    if (typeof created.code !== "string" ||
        !/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(created.code)) {
      throw new Error("The backend returned an invalid diagnostic session.");
    }
    code = created.code;
    const setCookie = createResponse.headers.get("set-cookie");
    ownerCookie = setCookie ? setCookie.split(";")[0] : null;

    const sessionUrl = `${BACKEND_URL}/api/sessions/${encodeURIComponent(code)}`;
    for (const origin of origins) {
      const label = origin === null ? "GET Origin: <none>" : `GET Origin: ${origin}`;
      const headers = origin === null ? {} : { Origin: origin };
      const response = await fetch(sessionUrl, {
        method: "GET",
        headers,
        credentials: "include",
        cache: "no-store"
      });
      await printResult(label, response);
    }

    for (const origin of origins) {
      const label = origin === null
        ? "OPTIONS Origin: <none>"
        : `OPTIONS Origin: ${origin}`;
      const headers = {
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "content-type"
      };
      if (origin !== null) {
        headers.Origin = origin;
      }
      const response = await fetch(sessionUrl, {
        method: "OPTIONS",
        headers,
        credentials: "include",
        cache: "no-store"
      });
      await printResult(label, response);
    }
  } finally {
    if (code && ownerCookie) {
      const cleanupResponse = await fetch(
        `${BACKEND_URL}/api/sessions/${encodeURIComponent(code)}/end`,
        {
          method: "POST",
          headers: {
            Origin: TRUSTED_CREATION_ORIGIN,
            Cookie: ownerCookie
          },
          credentials: "include",
          cache: "no-store"
        }
      );
      if (!cleanupResponse.ok) {
        console.warn(
          `Temporary diagnostic session cleanup returned HTTP ${cleanupResponse.status}; it will expire automatically.`
        );
      }
    } else if (code) {
      console.warn("Temporary diagnostic session could not be explicitly cleaned up; it will expire automatically.");
    }
  }
}

run().catch(error => {
  console.error(`Session diagnostic failed: ${error.message}`);
  process.exitCode = 1;
});
