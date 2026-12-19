const { test, expect } = require("@playwright/test");
const { isParticipantInputAllowed } = require("../host-agent/input-permissions");

const mouseInput = { type: "move", x: 0.5, y: 0.5 };
const keyboardInput = { type: "key", code: "KeyA", action: "down" };
const annotationInput = { type: "annotation", action: "clear" };

test("Host Agent restricts each input category to its assigned permission", () => {
  const participant = {
    status: "approved",
    connected: true,
    displayId: "display-1",
    isController: true,
    accessPaused: false
  };
  const permissions = {
    "view-only": [false, false, false],
    "full-control": [true, true, true],
    "mouse-only": [true, false, false],
    "keyboard-only": [false, true, false],
    "annotation-only": [false, false, true]
  };

  for (const [permission, allowed] of Object.entries(permissions)) {
    const assignedParticipant = { ...participant, permission };
    expect([
      isParticipantInputAllowed(assignedParticipant, mouseInput),
      isParticipantInputAllowed(assignedParticipant, keyboardInput),
      isParticipantInputAllowed(assignedParticipant, annotationInput)
    ]).toEqual(allowed);
  }
});

test("Host Agent rejects input for disconnected participants and while control is paused", () => {
  const participant = {
    status: "approved",
    connected: true,
    displayId: "display-1",
    permission: "full-control",
    isController: true,
    accessPaused: false
  };
  expect(isParticipantInputAllowed({ ...participant, connected: false }, mouseInput)).toBe(false);
  expect(isParticipantInputAllowed({ ...participant, status: "pending" }, mouseInput)).toBe(false);
  expect(isParticipantInputAllowed(participant, mouseInput, true)).toBe(false);
  expect(isParticipantInputAllowed({ ...participant, controlSupported: false }, mouseInput)).toBe(false);
});

test("Host Agent rejects paused guests and guests who are not the screen controller", () => {
  const participant = {
    status: "approved",
    connected: true,
    displayId: "display-1",
    permission: "full-control",
    isController: true,
    accessPaused: false
  };
  expect(isParticipantInputAllowed({ ...participant, isController: false }, mouseInput)).toBe(false);
  expect(isParticipantInputAllowed({ ...participant, accessPaused: true }, mouseInput)).toBe(false);
  expect(isParticipantInputAllowed({ ...participant, viewingEnabled: false }, mouseInput)).toBe(false);
});
