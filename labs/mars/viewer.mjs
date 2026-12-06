import { createJoystick } from '../../assets/mars-drive/joystick.mjs';

const runtimeLive = document.querySelector('meta[name="native-gazebo-mode"]')?.content === 'live';
document.documentElement.dataset.viewMode = runtimeLive ? 'live' : 'recorded';
const play = document.querySelector('#play');
const replayTime = document.querySelector('#replay-time');

const pad = document.querySelector('#pad');
const reset = document.querySelector('#reset');
const speedTarget = document.querySelector('#speed-target');
const stream = document.querySelector('#stream');
const canvas = document.querySelector('#native-view');
const fps = document.querySelector('#view-fps');
const status = document.querySelector('#status');
const previewKey = document.querySelector('#preview-key');
const telemetry = Object.fromEntries(['speed', 'tilt', 'patches', 'simtime'].map(id => [id, document.getElementById(id)]));
let command = { x: 0, y: 0 };
let enabled = false;
let streaming = false;
let browserView = null;
let viewMode = 'loading';
let latestPacket;
let lastPacketAt = 0;
let nextHud = 0;
let retryVideoAt = 0;
let previousCommand = '0,0';
let updatingSpeed = false;
let inflight = false;

const input = createJoystick({ pad, stick: document.querySelector('#stick'), onInput(value) {
  command = value;
  void sendDrive();
} });

function text(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

function setAvailable(value) {
  if (enabled === value) return;
  enabled = value;
  if (value) pad.removeAttribute('aria-disabled');
  else {
    pad.setAttribute('aria-disabled', 'true');
    input.release();
  }
  pad.tabIndex = value ? 0 : -1;
}

async function post(path, payload) {
  const response = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(900),
  });
  if (!response.ok) throw new Error('Native command rejected');
}

async function sendDrive() {
  if (!runtimeLive || !enabled || inflight) return;
  const sample = command;
  const key = sample.x + "," + sample.y;
  if (sample.x === 0 && sample.y === 0 && key === previousCommand) return;
  inflight = true;
  try {
    await post('./api/drive', sample);
    previousCommand = key;
  } catch {
    setAvailable(false);
  } finally {
    inflight = false;
  }
}

function contactNames(contacts) {
  const loads = new Map();
  for (const record of contacts ?? []) {
    const match = /^(shell|belt)_([AB])/.exec(record.tag || "");
    if (!match || record.normal_force_N <= .05) continue;
    const name = (match[1] === "shell" ? "Shell " : "Belt ") + match[2];
    loads.set(name, (loads.get(name) || 0) + record.normal_force_N);
  }
  return [...loads].map(([name, load]) => name + " · " + load.toFixed(1) + " N").join(", ") || "—";
}

const number = (value, digits, unit) => Number.isFinite(value) ? value.toFixed(digits) + unit : '—';

function stopStream() {
  if (!streaming) return;
  streaming = false;
  stream.removeAttribute("src");
  stream.hidden = true;
}

stream.addEventListener("error", () => {
  retryVideoAt = performance.now() + 1200;
  stopStream();
});

function disableDrive(error) {
  stopStream();
  setAvailable(false);
  reset.disabled = speedTarget.disabled = true;
  status.dataset.state = error ? 'error' : 'waiting';
  text(status, error ? 'Waiting for the native simulator' : 'Starting the full simulator…');
}

function updateView(packet) {
  latestPacket = packet;
  lastPacketAt = performance.now();
  const state = packet.state;
  if (!packet.ready || !state || packet.error) {
    disableDrive(Boolean(packet.error));
    return;
  }

  if (viewMode === 'loading') {
    status.dataset.state = 'waiting';
    text(status, 'Loading native Mars geometry…');
    return;
  }
  if (viewMode === 'browser') browserView.push(packet);
  else if (runtimeLive && !streaming && lastPacketAt >= retryVideoAt) {
    stream.hidden = false;
    streaming = true;
    stream.src = './stream.mjpg';
  }

  setAvailable(runtimeLive && !state.fallen);
  reset.disabled = !runtimeLive;
  if (runtimeLive && !updatingSpeed) {
    speedTarget.disabled = false;
    if (Number(speedTarget.value) !== state.drive_target_mps) speedTarget.value = String(state.drive_target_mps);
  }
  status.dataset.state = state.fallen ? 'error' : 'ready';
  const message = runtimeLive ? (state.fallen ? 'Balance lost · reset to drive' : 'Native Gazebo connected')
    : viewMode === 'video' ? 'WebGL 2 required for playback' : 'Recorded Gazebo run';
  text(status, message);
  if (lastPacketAt < nextHud) return;
  nextHud = lastPacketAt + 110;
  previewKey.hidden = !state.preview?.length;
  text(telemetry.speed, number(state.speed_mps, 2, ' m/s'));
  text(telemetry.tilt, number(state.tilt_deg, 1, '°'));
  text(telemetry.patches, contactNames(state.contacts));
  text(telemetry.simtime, number(state.time_s, 1, ' s'));
}

function useVideo() {
  browserView = null;
  viewMode = 'video';
  canvas.hidden = fps.hidden = true;
  if (!runtimeLive) {
    pausePlayback();
    stream.src = '../../assets/images/active-wheel-mars-contact.png';
    stream.hidden = false;
    text(status, 'WebGL 2 required for playback');
  }
  if (latestPacket && (!runtimeLive || performance.now() - lastPacketAt < 850)) updateView(latestPacket);
}

async function openView() {
  try {
    const { createBrowserView } = await import('./browser-view.mjs');
    browserView = await createBrowserView(canvas, useVideo, rendered => {
      fps.hidden = false;
      text(fps, rendered + ' FPS');
    });
    viewMode = 'browser';
    canvas.hidden = false;
    updatePlaybackControls();
    if (latestPacket && (!runtimeLive || performance.now() - lastPacketAt < 850)) updateView(latestPacket);
  } catch (error) {
    console.warn('WebGL view unavailable. Using the native video fallback.', error);
    useVideo();
  }
}


speedTarget.addEventListener('change', async () => {
  if (!runtimeLive) return;
  input.release();
  updatingSpeed = true;
  speedTarget.disabled = true;
  try {
    await post('./api/speed', { target_mps: Number(speedTarget.value) });
  } catch {
    text(status, 'Speed change could not reach Gazebo');
  } finally {
    updatingSpeed = false;
  }
});

reset.addEventListener('click', async () => {
  if (!runtimeLive) return;
  input.release();
  reset.disabled = true;
  try {
    await post('./api/reset', {});
    nextHud = 0;
  } catch {
    text(status, 'Reset could not reach Gazebo');
  }
});

let recording = [];
let firstTime = 0;
let duration = 0;
let playbackIndex = 0;
let shownIndex = -1;
let playbackEpoch = 0;
let playbackSequence = 0;
let playing = false;
let playbackFrame = 0;
let startedAt = 0;

function updatePlaybackControls() {
  const available = viewMode === 'browser' && recording.length > 1;
  play.disabled = replayTime.disabled = !available;
  text(play, playing ? 'Pause' : playbackIndex === recording.length - 1 ? 'Play again' : 'Play');
}

function publishFrame(index, seek = false) {
  if (seek) playbackEpoch++;
  if (shownIndex === index && !seek) return;
  playbackIndex = shownIndex = index;
  const frame = recording[index];
  const elapsed = frame.time_s - firstTime;
  replayTime.value = String(elapsed);
  replayTime.setAttribute('aria-valuetext', elapsed.toFixed(2) + ' seconds');
  updateView({
    ready: true,
    state: frame,
    sequence: ++playbackSequence,
    reset_epoch: playbackEpoch,
    server_time_ms: performance.now(),
  });
}

function pausePlayback() {
  playing = false;
  window.cancelAnimationFrame(playbackFrame);
  updatePlaybackControls();
}

function advancePlayback(now) {
  const elapsed = Math.min(duration, (now - startedAt) / 1000);
  let next = playbackIndex;
  while (next + 1 < recording.length && recording[next + 1].time_s - firstTime <= elapsed) next++;
  publishFrame(next);
  if (next === recording.length - 1) pausePlayback();
  else playbackFrame = window.requestAnimationFrame(advancePlayback);
}

function openPlayback() {
  if (play.disabled) return;
  if (playing) {
    pausePlayback();
    return;
  }
  if (playbackIndex === recording.length - 1) publishFrame(0, true);
  else publishFrame(playbackIndex, true);
  startedAt = performance.now() - (recording[playbackIndex].time_s - firstTime) * 1000;
  playing = true;
  updatePlaybackControls();
  playbackFrame = window.requestAnimationFrame(advancePlayback);
}

async function startRecording() {
  try {
    const response = await fetch('./web-assets/native-run.json');
    if (!response.ok) throw new Error('Recorded run unavailable');
    const replay = await response.json();
    if (!Array.isArray(replay.frames) || replay.frames.length < 2 ||
        !replay.frames.every((frame, i, frames) => Number.isFinite(frame.time_s) &&
          (i === 0 || frame.time_s > frames[i - 1].time_s) && frame.qpos?.length === 10)) {
      throw new Error('Recorded run is incomplete');
    }
    recording = replay.frames;
    firstTime = recording[0].time_s;
    duration = recording.at(-1).time_s - firstTime;
    replayTime.max = String(duration);
    publishFrame(0, true);
    updatePlaybackControls();
  } catch (error) {
    console.warn('Could not load the recorded Gazebo run.', error);
    status.dataset.state = 'error';
    text(status, 'The recorded Gazebo run could not load.');
  }
}

play.addEventListener('click', openPlayback);
replayTime.addEventListener('input', () => {
  if (replayTime.disabled) return;
  const elapsed = replayTime.valueAsNumber;
  pausePlayback();
  const next = recording.findIndex(frame => frame.time_s - firstTime >= elapsed);
  publishFrame(next < 0 ? recording.length - 1 : next, true);
  updatePlaybackControls();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && playing) pausePlayback();
});

if (runtimeLive) {
  window.setInterval(sendDrive, 100);
  window.setInterval(() => {
    if (lastPacketAt && performance.now() - lastPacketAt > 1200 && enabled) disableDrive(true);
  }, 250);

  if ('EventSource' in window) {
    const events = new EventSource('./api/events');
    events.addEventListener('message', event => {
      try {
        updateView(JSON.parse(event.data));
      } catch (error) {
        console.warn('Could not read native simulator state.', error);
      }
    });
    events.addEventListener('error', () => disableDrive(true));
  } else {
    async function poll() {
      try {
        const response = await fetch('./api/state', { cache: 'no-store', signal: AbortSignal.timeout(1200) });
        if (!response.ok) throw new Error('Native simulator unavailable');
        updateView(await response.json());
      } catch {
        disableDrive(true);
      }
      window.setTimeout(poll, 100);
    }
    void poll();
  }
} else {
  void startRecording();
}
void openView();
