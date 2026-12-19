const fs = require("node:fs");
const path = require("node:path");

const allowLoopbackHttp = process.argv.includes("--allow-loopback");
const DEFAULT_PRODUCTION_BACKEND_URL = "https://api.aabdullah.site";
const DEFAULT_PRODUCTION_WEB_ORIGINS = [
  "https://aabdullah.site",
  "https://www.aabdullah.site",
  "https://api.aabdullah.site"
];
const backendValue = (process.env.BRIDGEX_BACKEND_URL === undefined
  ? allowLoopbackHttp ? "http://localhost:3000" : DEFAULT_PRODUCTION_BACKEND_URL
  : process.env.BRIDGEX_BACKEND_URL).trim();
const originsValue = (process.env.BRIDGEX_WEB_ORIGINS === undefined
  ? allowLoopbackHttp ? "http://localhost:3000" : DEFAULT_PRODUCTION_WEB_ORIGINS.join(",")
  : process.env.BRIDGEX_WEB_ORIGINS).trim();

if (!backendValue) {
  throw new Error(
    allowLoopbackHttp
      ? "BRIDGEX_BACKEND_URL cannot be empty for a development Host Agent build."
      : "Production BRIDGEX_BACKEND_URL is missing. Set it to the production HTTPS origin."
  );
}
if (/REPLACE-WITH/i.test(backendValue)) {
  throw new Error("BRIDGEX_BACKEND_URL still contains a REPLACE-WITH placeholder.");
}
if (!allowLoopbackHttp && /localhost/i.test(backendValue)) {
  throw new Error("Production BRIDGEX_BACKEND_URL must not contain localhost.");
}
if (!originsValue) {
  throw new Error("BRIDGEX_WEB_ORIGINS cannot be empty for a Host Agent build.");
}

function requireOrigin(value, name) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid origin.`);
  }
  const isLoopback = ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
  const isLoopbackHttp = allowLoopbackHttp &&
    parsed.protocol === "http:" && isLoopback;
  if ((!allowLoopbackHttp && (parsed.protocol !== "https:" || isLoopback)) ||
      (allowLoopbackHttp && parsed.protocol !== "https:" && !isLoopbackHttp) ||
      parsed.origin !== value.replace(/\/+$/, "") ||
      parsed.username || parsed.password) {
    const protocolRequirement = allowLoopbackHttp
      ? "HTTPS or loopback HTTP origins"
      : "non-loopback HTTPS origins";
    throw new Error(`${name} must contain ${protocolRequirement}, without credentials or paths.`);
  }
  return parsed.origin;
}

const backendUrl = requireOrigin(backendValue, "BRIDGEX_BACKEND_URL");
const webOrigins = [...new Set(originsValue.split(",").map(value => {
  const origin = value.trim();
  if (!origin) {
    throw new Error("BRIDGEX_WEB_ORIGINS cannot contain empty entries.");
  }
  return requireOrigin(origin, "BRIDGEX_WEB_ORIGINS");
}))];
if (!allowLoopbackHttp &&
    DEFAULT_PRODUCTION_WEB_ORIGINS.some(origin => !webOrigins.includes(origin))) {
  throw new Error(
    "Production BRIDGEX_WEB_ORIGINS must include the BridgeX website origins and backend origin."
  );
}

const configPath = path.resolve(__dirname, "..", "host-agent", "deployment-config.json");
fs.writeFileSync(configPath, `${JSON.stringify({
  environment: allowLoopbackHttp ? "development" : "production",
  backendUrl,
  webOrigins
}, null, 2)}\n`, "utf8");
console.log(`Wrote ${allowLoopbackHttp ? "development" : "production"} Host Agent configuration for ${backendUrl}.`);
