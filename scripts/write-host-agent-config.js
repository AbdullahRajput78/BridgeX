const fs = require("node:fs");
const path = require("node:path");

const backendValue = (process.env.BRIDGEX_BACKEND_URL || "").trim();
const originsValue = (process.env.BRIDGEX_WEB_ORIGINS || "").trim();
const allowLoopbackHttp = process.argv.includes("--allow-loopback");
if (!backendValue || !originsValue) {
  throw new Error("Set BRIDGEX_BACKEND_URL and BRIDGEX_WEB_ORIGINS before building the Host Agent.");
}

function requireOrigin(value, name) {
  const parsed = new URL(value);
  const isLoopbackHttp = allowLoopbackHttp &&
    parsed.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(parsed.hostname);
  if ((!isLoopbackHttp && parsed.protocol !== "https:") ||
      parsed.origin !== value.replace(/\/+$/, "") ||
      parsed.username || parsed.password) {
    const protocolRequirement = allowLoopbackHttp
      ? "HTTPS or loopback HTTP origins"
      : "HTTPS origins";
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

const configPath = path.resolve(__dirname, "..", "host-agent", "deployment-config.json");
fs.writeFileSync(configPath, `${JSON.stringify({
  environment: allowLoopbackHttp ? "development" : "production",
  backendUrl,
  webOrigins
}, null, 2)}\n`, "utf8");
console.log(`Wrote ${allowLoopbackHttp ? "development" : "production"} Host Agent configuration for ${backendUrl}.`);
