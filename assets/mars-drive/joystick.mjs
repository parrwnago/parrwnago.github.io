const TRAVEL = 0.4;
const DEAD_ZONE = 0.11;
const GRID_STEP = 0.5;
const SNAP_RADIUS = 0.14;

const ARROWS = new Map([
  ['arrowup', 'forward'],
  ['arrowdown', 'backward'],
  ['arrowleft', 'left'],
  ['arrowright', 'right'],
]);

const LETTERS = new Map([
  ['w', 'forward'],
  ['s', 'backward'],
  ['a', 'left'],
  ['d', 'right'],
]);

const OCTANTS = [
  'right', 'forward-right', 'forward', 'forward-left',
  'left', 'backward-left', 'backward', 'backward-right',
];

const OTHER_CONTROLS =
  'a, button, input, select, textarea, [contenteditable], [role="button"], ' +
  '[role="slider"], [role="textbox"], [role="combobox"]';

function clampToCircle(x, y) {
  const scale = Math.max(1, Math.hypot(x, y));
  return { x: x / scale, y: y / scale };
}

function snapToGrid(x, y) {
  const nearestX = Math.round(x / GRID_STEP) * GRID_STEP;
  const nearestY = Math.round(y / GRID_STEP) * GRID_STEP;
  if (nearestX === 0 && nearestY === 0) return { x, y };

  const distance = Math.hypot(nearestX - x, nearestY - y);
  const weight = Math.max(0, 1 - distance / SNAP_RADIUS) ** 2;
  return clampToCircle(
    x + (nearestX - x) * weight,
    y + (nearestY - y) * weight,
  );
}

export function createJoystick({ pad, stick, onInput }) {
  const document = pad.ownerDocument;
  const window = document.defaultView;
  const controller = new AbortController();
  const listeners = { signal: controller.signal };
  const heldKeys = new Map();
  let pointer = null;
  let current = { x: 0, y: 0 };

  pad.style.setProperty('--stick-x', '0%');
  pad.style.setProperty('--stick-y', '0%');
  pad.dataset.direction = 'center';
  stick.setAttribute('aria-hidden', 'true');

  function update(x, y) {
    if (current.x === x && current.y === y) return;
    current = { x, y };
    const { width, height } = pad.getBoundingClientRect();
    const radius = TRAVEL * Math.min(width, height);
    pad.style.setProperty('--stick-x', width ? `${100 * x * radius / width}%` : '0%');
    pad.style.setProperty('--stick-y', height ? `${-100 * y * radius / height}%` : '0%');

    let direction = 'center';
    if (x !== 0 || y !== 0) {
      const sector = Math.round(Math.atan2(y, x) / (Math.PI / 4));
      direction = OCTANTS[(sector + OCTANTS.length) % OCTANTS.length];
    }
    if (direction !== pad.dataset.direction) pad.dataset.direction = direction;
    onInput({ x, y });
  }

  function release() {
    const activePointer = pointer;
    pointer = null;
    heldKeys.clear();
    if (activePointer !== null && pad.hasPointerCapture(activePointer)) {
      pad.releasePointerCapture(activePointer);
    }
    update(0, 0);
  }

  function updateFromPointer(event) {
    const { left, top, width, height } = pad.getBoundingClientRect();
    const radius = TRAVEL * Math.min(width, height);
    if (radius <= 0) return;

    const rawX = (event.clientX - left - width / 2) / radius;
    const rawY = (top + height / 2 - event.clientY) / radius;
    const distance = Math.hypot(rawX, rawY);
    if (distance <= DEAD_ZONE) {
      update(0, 0);
      return;
    }

    const { x, y } = clampToCircle(rawX, rawY);
    const strength = Math.min(1, (distance - DEAD_ZONE) / DEAD_ZONE);
    const snapped = snapToGrid(x * strength, y * strength);
    update(snapped.x, snapped.y);
  }

  function stopPointer(event) {
    if (event.pointerId === pointer) release();
  }

  function updateFromKeyboard() {
    const directions = new Set(heldKeys.values());
    const vector = clampToCircle(
      Number(directions.has('right')) - Number(directions.has('left')),
      Number(directions.has('forward')) - Number(directions.has('backward')),
    );
    update(vector.x, vector.y);
  }

  function acceptsGlobalLetters(target) {
    return target === document.body || target === document.documentElement ||
      Boolean(target?.closest?.('[data-drive-keyboard]') && !target.closest(OTHER_CONTROLS));
  }

  function onKeyDown(event) {
    if (pad.getAttribute('aria-disabled') === 'true') return;
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) {
      return;
    }
    const key = event.key.toLowerCase();
    const focused = pad.contains(event.target);
    const direction = focused ? ARROWS.get(key) || LETTERS.get(key) :
      acceptsGlobalLetters(event.target) && LETTERS.get(key);
    if (!direction) return;

    event.preventDefault();
    if (pointer !== null || event.repeat) return;
    heldKeys.set(event.code || key, direction);
    updateFromKeyboard();
  }

  function onKeyUp(event) {
    if (heldKeys.delete(event.code || event.key.toLowerCase())) updateFromKeyboard();
  }

  pad.addEventListener('pointerdown', event => {
    if (pad.getAttribute('aria-disabled') === 'true') return;
    if (pointer !== null || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    pointer = event.pointerId;
    heldKeys.clear();
    pad.focus({ preventScroll: true });
    pad.setPointerCapture(pointer);
    updateFromPointer(event);
  }, listeners);
  pad.addEventListener('pointermove', event => {
    if (event.pointerId === pointer) updateFromPointer(event);
  }, listeners);
  pad.addEventListener('pointerup', stopPointer, listeners);
  pad.addEventListener('pointercancel', stopPointer, listeners);
  pad.addEventListener('lostpointercapture', stopPointer, listeners);
  pad.addEventListener('blur', release, listeners);

  document.addEventListener('keydown', onKeyDown, listeners);
  document.addEventListener('keyup', onKeyUp, listeners);
  document.addEventListener('focusin', event => {
    if (!pad.contains(event.target) && !acceptsGlobalLetters(event.target)) release();
  }, listeners);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) release();
  }, listeners);
  window.addEventListener('blur', release, listeners);

  return {
    release,
    disconnect() {
      controller.abort();
      release();
    },
  };
}
