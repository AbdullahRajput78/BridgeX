const layers = new Map();
const pointerTimers = new Map();

function createLayer(participantId) {
  const canvas = document.createElement("canvas");
  canvas.className = "annotation-layer";
  canvas.width = Math.round(window.innerWidth * window.devicePixelRatio);
  canvas.height = Math.round(window.innerHeight * window.devicePixelRatio);
  document.body.appendChild(canvas);
  const context = canvas.getContext("2d");
  context.scale(window.devicePixelRatio, window.devicePixelRatio);
  layers.set(participantId, { canvas, context });
  return layers.get(participantId);
}

function handleAnnotation(annotation) {
  if (!annotation || typeof annotation.participantId !== "string") {
    return;
  }
  if (annotation.action === "clearAll") {
    for (const timer of pointerTimers.values()) {
      clearTimeout(timer);
    }
    pointerTimers.clear();
    for (const layer of layers.values()) {
      layer.canvas.remove();
    }
    layers.clear();
    return;
  }
  if (annotation.action === "clear") {
    for (const [pointerId, timer] of pointerTimers) {
      if (pointerId.startsWith(`${annotation.participantId}:pointer`)) {
        clearTimeout(timer);
        pointerTimers.delete(pointerId);
      }
    }
    for (const [layerId, layer] of layers) {
      if (layerId === annotation.participantId ||
          layerId.startsWith(`${annotation.participantId}:pointer`)) {
        layer.canvas.remove();
        layers.delete(layerId);
      }
    }
    return;
  }
  if (!["start", "move", "end"].includes(annotation.action) ||
      !Number.isFinite(annotation.x) || !Number.isFinite(annotation.y) ||
      !["#ff3b30", "#ffd60a", "#00c7be", "#0a84ff", "#30d158", "#ffffff"].includes(annotation.color) ||
      !["draw", "highlight", "pointer"].includes(annotation.style || "draw") ||
      !Number.isFinite(annotation.width)) {
    return;
  }
  if (annotation.style === "pointer") {
    const pointerId = `${annotation.participantId}:pointer`;
    const layer = layers.get(pointerId) || createLayer(pointerId);
    const { context } = layer;
    context.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
    const x = annotation.x * window.innerWidth;
    const y = annotation.y * window.innerHeight;
    context.beginPath();
    context.arc(x, y, Math.max(6, annotation.width), 0, Math.PI * 2);
    context.fillStyle = annotation.color;
    context.globalAlpha = 0.8;
    context.fill();
    context.globalAlpha = 1;
    clearTimeout(pointerTimers.get(pointerId));
    pointerTimers.set(pointerId, setTimeout(() => {
      layer.canvas.remove();
      layers.delete(pointerId);
      pointerTimers.delete(pointerId);
    }, 900));
    return;
  }
  const layer = layers.get(annotation.participantId) || createLayer(annotation.participantId);
  const { context } = layer;
  const x = annotation.x * window.innerWidth;
  const y = annotation.y * window.innerHeight;
  if (annotation.action === "start") {
    context.beginPath();
    context.moveTo(x, y);
  } else {
    context.lineTo(x, y);
  }
  context.strokeStyle = annotation.color;
  context.lineWidth = annotation.style === "highlight"
    ? Math.max(annotation.width, 24) : annotation.width;
  context.globalAlpha = annotation.style === "highlight" ? 0.32 : 1;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.stroke();
  if (annotation.action === "end") {
    context.closePath();
  }
  context.globalAlpha = 1;
}

if (window.bridgeXAnnotations) {
  window.bridgeXAnnotations.onDraw(handleAnnotation);
}
