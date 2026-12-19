const socketBackend = window.BRIDGEX_CONFIG && window.BRIDGEX_CONFIG.backendUrl ||
  window.location.origin;
const socketClientScript = document.createElement("script");
socketClientScript.src = new URL("/socket.io/socket.io.js", socketBackend).href;
socketClientScript.crossOrigin = "anonymous";
window.BRIDGEX_SOCKET_CLIENT_READY = new Promise((resolve, reject) => {
  socketClientScript.addEventListener("load", resolve, { once: true });
  socketClientScript.addEventListener("error", () => {
    reject(new Error("The BridgeX realtime client could not be loaded."));
  }, { once: true });
});
document.head.appendChild(socketClientScript);
