(() => {
  const isLocalhost = ["localhost", "127.0.0.1"].includes(location.hostname);
  // Edit this backendUrl before deploying the website to Netlify.
  const backendUrl = isLocalhost
    ? "http://localhost:3000"
    : "https://api.aabdullah.site";

  window.BRIDGEX_CONFIG = { backendUrl };

  if (!isLocalhost && backendUrl.includes("REPLACE")) {
    console.error("Set the production backend URL in website/runtime-config.js before deploying.");
  }
})();
