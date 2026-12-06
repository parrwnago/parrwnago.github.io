import * as THREE from './vendor/three.mjs';

export const WHEEL_RADIUS = .12;
export const DEFAULT_SHAFT = .30;
const SHELL_RIM = .01 / WHEEL_RADIUS;
const BELT_EDGE = .11565465836 / WHEEL_RADIUS;
const TAU = 2 * Math.PI;

export function createJointPose() {
  return { shaft: DEFAULT_SHAFT, shellA: 0, shellB: 0 };
}

export function contactSurface(polarComponent) {
  const amount = Math.abs(polarComponent);
  const side = polarComponent >= 0 ? 'A' : 'B';
  if (amount >= BELT_EDGE) return 'Belt ' + side;
  if (amount <= SHELL_RIM) return 'Shell rims';
  return 'Shell ' + side;
}

export function advanceShaft(pose, dz) {
  // Native +X is world -Z at nominal heading. Roll forward about native fork +Y.
  pose.shaft = (pose.shaft - dz / WHEEL_RADIUS) % TAU;
}

export function advanceShells(pose, dx, contact) {
  if (contact === 'Belt A' || contact === 'Belt B') return;
  // The shell's transverse rolling leverage shrinks at each pole.
  const leverage = Math.cos(pose.shaft);
  const safeLeverage = Math.sign(leverage) * Math.max(Math.abs(leverage), .24);
  if (!safeLeverage) return;
  const angle = dx / (WHEEL_RADIUS * safeLeverage);
  if (contact === 'Shell A' || contact === 'Shell rims') pose.shellA = (pose.shellA + angle) % TAU;
  if (contact === 'Shell B' || contact === 'Shell rims') pose.shellB = (pose.shellB + angle) % TAU;
}

function box(parent, name, size, position, material) {
  const part = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  part.name = name;
  part.position.set(...position);
  parent.add(part);
  return part;
}

function cylinder(parent, name, radius, length, axis, position, material) {
  const part = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 20), material);
  part.name = name;
  if (axis === 'x') part.rotation.z = -Math.PI / 2;
  if (axis === 'z') part.rotation.x = Math.PI / 2;
  part.position.set(...position);
  parent.add(part);
  return part;
}

export function createWheelAssembly(scene, positiveShell, negativeShell) {
  const location = new THREE.Group();
  const fork = new THREE.Group();
  const forkAxes = new THREE.Group();
  const carrier = new THREE.Group();
  location.name = 'Wheel pose';
  fork.name = 'fork';
  carrier.name = 'carrier / shaft joint';
  scene.add(location);
  location.add(fork);
  fork.add(forkAxes);
  // Meshes use (native X, native Z, -native Y). Align native forward with scene -Z.
  forkAxes.rotation.y = Math.PI / 2;
  forkAxes.add(carrier);

  const steel = new THREE.MeshStandardMaterial({ color: '#b3bbba', metalness: .25, roughness: .42 });
  const dark = new THREE.MeshStandardMaterial({ color: '#222932', metalness: .12, roughness: .7 });
  const bronze = new THREE.MeshStandardMaterial({ color: '#c68d54', metalness: .27, roughness: .38 });
  const belt = new THREE.MeshStandardMaterial({ color: '#555c5b', roughness: .85 });
  const axisColor = new THREE.MeshBasicMaterial({ color: '#86e8f9', depthTest: false });
  const pinColor = new THREE.MeshBasicMaterial({ color: '#cceff8' });
  const shellMaterial = (color) => new THREE.MeshStandardMaterial({
    color, roughness: .42, metalness: .07, side: THREE.DoubleSide,
  });

  for (const side of [-1, 1]) {
    box(forkAxes, 'Fork arm', [.022, .185, .018], [0, .0925, side * .145], steel);
    cylinder(forkAxes, 'Fork bearing', .018, .016, 'z', [0, 0, side * .145], dark);
  }
  box(forkAxes, 'Fork bridge', [.032, .024, .308], [0, .18, 0], steel);
  box(forkAxes, 'Platform', [.18, .02, .24], [0, .20, 0], steel);

  // The generated MJCF supplies the through-shaft visual absent from the URDF.
  const shaft = cylinder(carrier, 'Through-shaft between fork bearings', .008, .308, 'z', [0, 0, 0], steel);
  box(carrier, 'Internal carrier', [.10, .08, .08], [0, 0, 0], dark);
  for (const side of [-1, 1]) {
    cylinder(carrier, 'Shell support', .033, .013, 'x', [side * .058, 0, 0], steel);
    const cap = new THREE.Mesh(new THREE.SphereGeometry(.119, 24, 8, 0, TAU, 0, Math.acos(BELT_EDGE)), belt);
    cap.name = side > 0 ? 'Belt A frame' : 'Belt B frame';
    cap.rotation.z = -side * Math.PI / 2;
    carrier.add(cap);
    for (const angle of [.11, .20, .267]) {
      const rib = new THREE.Mesh(new THREE.TorusGeometry(.119 * Math.sin(angle), .0016, 6, 24), dark);
      rib.rotation.y = Math.PI / 2;
      rib.position.x = side * .119 * Math.cos(angle);
      carrier.add(rib);
    }
  }

  const shellMeshes = [];
  const pins = [];
  const shells = [[positiveShell, 'A', 1, '#387ea5'], [negativeShell, 'B', -1, '#30698e']].map(
    ([geometry, name, side, color]) => {
      const joint = new THREE.Group();
      joint.name = 'shell_' + name + '_joint';
      const shell = new THREE.Mesh(geometry, shellMaterial(color));
      shell.name = 'Shell ' + name;
      joint.add(shell);
      carrier.add(joint);
      shellMeshes.push(shell);

      const pin = new THREE.Mesh(new THREE.SphereGeometry(.006, 12, 8), pinColor);
      pin.name = 'Shell ' + name + ' rotation mark';
      pin.position.set(side * .069, .098, 0);
      pin.visible = false;
      pin.renderOrder = 8;
      joint.add(pin);
      pins.push(pin);
      return joint;
    },
  );

  const shellAxis = cylinder(carrier, 'Shared shell axis guide', .002, .268, 'x', [0, 0, 0], axisColor);
  shellAxis.visible = false;
  shellAxis.renderOrder = 9;

  const inverseCarrier = new THREE.Quaternion();
  const localNormal = new THREE.Vector3();
  return {
    location,
    fork,
    carrier,
    shaft,
    shellA: shells[0],
    shellB: shells[1],
    shellAxis,
    applyPose(pose) {
      // URDF shaft +Y is local -Z; both shell joints are local +X.
      carrier.rotation.z = -pose.shaft;
      shells[0].rotation.x = pose.shellA;
      shells[1].rotation.x = pose.shellB;
    },
    setInspection(active) {
      shaft.material = active ? bronze : steel;
      shellAxis.visible = active;
      for (const pin of pins) pin.visible = active;
      for (const shell of shellMeshes) {
        shell.material.transparent = active;
        shell.material.opacity = active ? .28 : 1;
        shell.material.depthWrite = !active;
        shell.material.needsUpdate = true;
        shell.renderOrder = active ? 5 : 0;
      }
    },
    supportOn(groundNormal) {
      carrier.getWorldQuaternion(inverseCarrier).invert();
      localNormal.copy(groundNormal).negate().applyQuaternion(inverseCarrier);
      return contactSurface(localNormal.x);
    },
  };
}
