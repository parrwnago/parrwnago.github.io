import { createJoystick } from './joystick.mjs';
import { createDriveState, stepDrive } from './drive-model.mjs';

const pad = document.querySelector('#drive-pad');
const stick = document.querySelector('#drive-stick');
const canvas = document.querySelector('#mars-scene');
const minimap = document.querySelector('#mars-minimap');
const status = document.querySelector('#drive-status');
const fallback = document.querySelector('#mars-fallback');
const speed = document.querySelector('#drive-speed');
const distance = document.querySelector('#drive-distance');
const contact = document.querySelector('#drive-contact');
const reset = document.querySelector('#drive-reset');
const view = document.querySelector('#drive-view');
let command = { x: 0, y: 0 };

function showStatus(state, message) {
  if (status.dataset.state === state && status.textContent === message) return;
  status.dataset.state = state;
  status.textContent = message;
}

function setReadout(state, support) {
  speed.textContent = state.speed.toFixed(2) + ' m/s';
  distance.textContent = state.distance.toFixed(1) + ' m';
  contact.textContent = support;
}

try {
  const { createMarsScene, SPAWN } = await import('./mars-scene.mjs');
  const scene = await createMarsScene(canvas, minimap);
  let state = createDriveState(SPAWN);
  let previousTime = 0;
  let overhead = false;
  let nextReadout = 0;
  let stalledSince = 0;
  let frameId = 0;

  const joystick = createJoystick({ pad, stick, onInput: value => { command = value; } });
  function frame(now) {
    const dt = previousTime ? (now - previousTime) / 1000 : 0;
    previousTime = now;
    stepDrive(state, command, scene.environment, dt);
    const support = scene.draw(state, Math.min(dt, .05));
    if (now >= nextReadout) {
      setReadout(state, support);
      nextReadout = now + 120;
    }

    const active = Math.hypot(command.x, command.y) > .19;
    if (active && state.speed < .024) stalledSince ||= now;
    else stalledSince = 0;
    if (stalledSince && now - stalledSince > 350) {
      const message = scene.environment.nearEdge(state.x, state.z) ? 'Yard boundary' : 'Rock ahead';
      showStatus('blocked', message + ' · steer around');
    } else if (active || state.speed > .025) {
      showStatus('moving', 'Driving');
    } else {
      showStatus('ready', 'Ready');
    }
    frameId = window.requestAnimationFrame(frame);
  }

  reset.addEventListener('click', () => {
    joystick.release();
    state = createDriveState(SPAWN);
    scene.reset();
    previousTime = 0;
    stalledSince = 0;
    const support = scene.draw(state, 0);
    setReadout(state, support);
    showStatus('ready', 'Ready');
  });

  view.addEventListener('click', () => {
    overhead = !overhead;
    scene.setOverhead(overhead);
    view.setAttribute('aria-pressed', String(overhead));
  });

  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    window.cancelAnimationFrame(frameId);
    joystick.disconnect();
    canvas.hidden = true;
    minimap.closest('figure').hidden = true;
    fallback.hidden = false;
    reset.disabled = view.disabled = true;
    pad.setAttribute('aria-disabled', 'true');
    pad.tabIndex = -1;
    showStatus('unavailable', 'Graphics interrupted · reload to drive');
  }, { once: true });

  setReadout(state, scene.draw(state, 0));
  canvas.hidden = false;
  minimap.closest('figure').hidden = false;
  fallback.hidden = true;
  pad.removeAttribute('aria-disabled');
  pad.tabIndex = 0;
  reset.disabled = view.disabled = false;
  showStatus('ready', 'Ready');
  frameId = window.requestAnimationFrame(frame);
} catch (error) {
  console.warn('Mars driving demo:', error);
  canvas.hidden = true;
  fallback.hidden = false;
  showStatus('unavailable', '3D unavailable · reload or try a WebGL 2 browser');
}
