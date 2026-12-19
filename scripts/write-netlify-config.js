const fs = require("node:fs");
const path = require("node:path");

const configuredUrl = (process.env.BRIDGEX_BACKEND_URL || "").trim();
if (!configuredUrl) {
  throw new Error("Set BRIDGEX_BACKEND_URL in Netlify to the public Render backend origin.");
}

const backendUrl = new URL(configuredUrl);
if (backendUrl.protocol !== "https:" || backendUrl.origin !== configuredUrl.replace(/\/+$/, "") ||
    backendUrl.username || backendUrl.password) {
  throw new Error("BRIDGEX_BACKEND_URL must be an HTTPS origin without credentials or a path.");
}

const configPath = path.resolve(__dirname, "..", "website", "runtime-config.js");
fs.writeFileSync(configPath,
  `window.BRIDGEX_CONFIG=${JSON.stringify({ backendUrl: backendUrl.origin })};\n`,
  "utf8");
console.log(`Wrote BridgeX runtime configuration for ${backendUrl.origin}.`);
