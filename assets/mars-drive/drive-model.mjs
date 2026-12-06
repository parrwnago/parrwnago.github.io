const MAX_SPEED = 0.6;
const DRIVE_ACCELERATION = 0.55;
const BRAKE_ACCELERATION = 0.9;
const MARS_GRAVITY = 3.71;
const TERRAIN_SAMPLE_DISTANCE = 0.12;
const MAX_LEAN = 0.35;
const LEAN_RESPONSE = 9;
const LEAN_DAMPING = 1.8 * LEAN_RESPONSE;
const MAX_FRAME_TIME = 0.05;
const MAX_SUBSTEP = 1 / 120;

export function createDriveState({ x, z }) {
  return {
    x,
    z,
    vx: 0,
    vz: 0,
    heading: 0,
    distance: 0,
    speed: 0,
    leanX: 0,
    leanZ: 0,
    leanVelocityX: 0,
    leanVelocityZ: 0,
  };
}

function move(state, environment, dt) {
  const nextX = state.x + state.vx * dt;
  const nextZ = state.z + state.vz * dt;
  if (!environment.isBlocked(nextX, nextZ)) {
    state.x = nextX;
    state.z = nextZ;
    return;
  }

  // At an obstacle, keep the component of motion that can still travel along it.
  const canMoveX = state.vx !== 0 && !environment.isBlocked(nextX, state.z);
  const canMoveZ = state.vz !== 0 && !environment.isBlocked(state.x, nextZ);
  if (canMoveX && (!canMoveZ || Math.abs(state.vx) >= Math.abs(state.vz))) {
    state.x = nextX;
    state.vz = 0;
  } else if (canMoveZ) {
    state.z = nextZ;
    state.vx = 0;
  } else {
    state.vx = 0;
    state.vz = 0;
  }
}

function stepLean(state, environment, accelerationX, accelerationZ, dt) {
  const { x, z } = state;
  const offset = TERRAIN_SAMPLE_DISTANCE;
  const slopeX = (environment.heightAt(x + offset, z) - environment.heightAt(x - offset, z)) / (2 * offset);
  const slopeZ = (environment.heightAt(x, z + offset) - environment.heightAt(x, z - offset)) / (2 * offset);
  const targetX = Math.atan(accelerationX / MARS_GRAVITY) - 0.65 * Math.atan(slopeX);
  const targetZ = Math.atan(accelerationZ / MARS_GRAVITY) - 0.65 * Math.atan(slopeZ);
  const scale = Math.min(1, MAX_LEAN / (Math.hypot(targetX, targetZ) || 1));
  const stiffness = LEAN_RESPONSE ** 2;

  state.leanVelocityX += (stiffness * (targetX * scale - state.leanX) - LEAN_DAMPING * state.leanVelocityX) * dt;
  state.leanVelocityZ += (stiffness * (targetZ * scale - state.leanZ) - LEAN_DAMPING * state.leanVelocityZ) * dt;
  state.leanX += state.leanVelocityX * dt;
  state.leanZ += state.leanVelocityZ * dt;
}

export function stepDrive(state, command, environment, dt) {
  if (!Number.isFinite(dt) || dt <= 0) return state;

  const inputX = Number.isFinite(command.x) ? command.x : 0;
  const inputY = Number.isFinite(command.y) ? command.y : 0;
  const inputScale = MAX_SPEED / Math.max(1, Math.hypot(inputX, inputY));
  const targetVx = inputX * inputScale;
  const targetVz = -inputY * inputScale;
  const accelerationLimit = inputX === 0 && inputY === 0 ? BRAKE_ACCELERATION : DRIVE_ACCELERATION;

  const frameTime = Math.min(dt, MAX_FRAME_TIME);
  const substeps = Math.ceil(frameTime / MAX_SUBSTEP);
  const stepTime = frameTime / substeps;

  for (let step = 0; step < substeps; step++) {
    const { x, z, vx, vz } = state;
    const changeX = targetVx - vx;
    const changeZ = targetVz - vz;
    const maxChange = accelerationLimit * stepTime;
    const changeScale = maxChange / Math.max(maxChange, Math.hypot(changeX, changeZ));
    state.vx += changeX * changeScale;
    state.vz += changeZ * changeScale;

    move(state, environment, stepTime);
    state.distance += Math.hypot(state.x - x, state.z - z);
    stepLean(state, environment, (state.vx - vx) / stepTime, (state.vz - vz) / stepTime, stepTime);
  }

  state.speed = Math.hypot(state.vx, state.vz);
  if (state.speed > 1e-5) state.heading = Math.atan2(state.vx, -state.vz);

  return state;
}
