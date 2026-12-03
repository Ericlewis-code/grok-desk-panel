/*
 * Car Thing input map.
 *
 * Defaults follow common keyboard stand-ins used by yocto-superbird and
 * desk-panel projects: knob turn as arrow keys or wheel, knob press as
 * Enter, the four top buttons as 1-4, and back as Escape.
 *
 * Confirm the real codes on your unit with /keytest.html, then change
 * the values below. Each entry can be a key name (event.key), a code
 * (event.code), or a numeric keyCode.
 */
var KEYMAP = {
  knobPress: ["Enter"],
  knobCCW: ["ArrowLeft", "ArrowDown"],
  knobCW: ["ArrowRight", "ArrowUp"],
  back: ["Escape"],
  preset1: ["1", "Digit1", "Numpad1"],
  preset2: ["2", "Digit2", "Numpad2"],
  preset3: ["3", "Digit3", "Numpad3"],
  preset4: ["4", "Digit4", "Numpad4"],
  describe: ["5", "Digit5", "Numpad5"]
};

var WHEEL_SCROLL_STEP = 48;

function inputMatches(entry, event) {
  var list = Array.isArray(entry) ? entry : [entry];
  var i;
  for (i = 0; i < list.length; i++) {
    var item = list[i];
    if (typeof item === "number") {
      if (event.keyCode === item || event.which === item) {
        return true;
      }
    } else if (item === event.key || item === event.code) {
      return true;
    }
  }
  return false;
}

function handlePanelKey(event) {
  var panel = window.DeskPanel;
  if (!panel) {
    return;
  }
  if (event.target && (event.target.tagName === "INPUT" || event.target.tagName === "TEXTAREA")) {
    if (inputMatches(KEYMAP.back, event)) {
      event.target.blur();
      panel.goHome();
      event.preventDefault();
    }
    return;
  }
  if (inputMatches(KEYMAP.knobPress, event)) {
    event.preventDefault();
    panel.toggleTalk();
    return;
  }
  if (inputMatches(KEYMAP.knobCW, event)) {
    event.preventDefault();
    panel.scrollAnswer(WHEEL_SCROLL_STEP);
    return;
  }
  if (inputMatches(KEYMAP.knobCCW, event)) {
    event.preventDefault();
    panel.scrollAnswer(-WHEEL_SCROLL_STEP);
    return;
  }
  if (inputMatches(KEYMAP.back, event)) {
    event.preventDefault();
    panel.goHome();
    return;
  }
  if (inputMatches(KEYMAP.preset1, event)) {
    event.preventDefault();
    panel.runPreset("weather");
    return;
  }
  if (inputMatches(KEYMAP.preset2, event)) {
    event.preventDefault();
    panel.runPreset("news");
    return;
  }
  if (inputMatches(KEYMAP.preset3, event)) {
    event.preventDefault();
    panel.runPreset("repeat");
    return;
  }
  if (inputMatches(KEYMAP.preset4, event)) {
    event.preventDefault();
    panel.runPreset("stop");
    return;
  }
  if (inputMatches(KEYMAP.describe, event)) {
    event.preventDefault();
    panel.runPreset("describe");
  }
}

function handlePanelWheel(event) {
  var panel = window.DeskPanel;
  if (!panel) {
    return;
  }
  var delta = event.deltaY || event.deltaX || 0;
  if (event.deltaMode === 1) {
    delta = delta * 16;
  } else if (event.deltaMode === 2) {
    delta = delta * 480;
  }
  if (delta === 0) {
    return;
  }
  event.preventDefault();
  panel.scrollAnswer(delta);
}

document.addEventListener("keydown", handlePanelKey);
document.addEventListener("wheel", handlePanelWheel, { passive: false });
