const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("bridgeXAnnotations", {
  onDraw(callback) {
    if (typeof callback !== "function") {
      return () => {};
    }
    const listener = (_event, annotation) => callback(annotation);
    ipcRenderer.on("annotation:draw", listener);
    return () => ipcRenderer.removeListener("annotation:draw", listener);
  }
});
