function inputCategory(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return null;
  }
  if (["move", "click", "doubleClick", "scroll"].includes(input.type)) {
    return "mouse";
  }
  if (input.type === "key") {
    return "keyboard";
  }
  if (input.type === "annotation") {
    return "annotation";
  }
  return input.type === "releaseAll" ? "releaseAll" : null;
}

function isParticipantInputAllowed(participant, input, globalViewOnly = false) {
  const category = inputCategory(input);
  if (globalViewOnly || !participant || participant.status !== "approved" ||
      participant.accessPaused === true || participant.isController !== true ||
      participant.viewingEnabled === false ||
      participant.controlSupported === false ||
      participant.connected !== true || typeof participant.displayId !== "string" ||
      !participant.displayId || !category) {
    return false;
  }
  if (category === "releaseAll" || participant.permission === "full-control") {
    return true;
  }
  return (participant.permission === "mouse-only" && category === "mouse") ||
    (participant.permission === "keyboard-only" && category === "keyboard") ||
    (participant.permission === "annotation-only" && category === "annotation");
}

module.exports = { isParticipantInputAllowed };
