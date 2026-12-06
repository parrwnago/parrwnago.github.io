import * as THREE from '../../assets/mars-drive/vendor/three.mjs';

const GRID = 500;
const YARD = 47;
const CHUNK = 48;
const BUFFER_MS = 90;
const MAX_PACKETS = 40;
const BASIS = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const BASIS_INVERSE = BASIS.clone().invert();
const SUN = new THREE.Vector3(-.61, .76, -.26);
const CAMERA_OFFSET = new THREE.Vector3(1.37, .76, .93);
const LOOK_OFFSET = new THREE.Vector3(0, .063, 0);
const SHADOW_RADIUS = .165;

const position = (out, xyz) => out.set(xyz[0], xyz[2], -xyz[1]);

async function asset(name) {
  const response = await fetch(new URL('./web-assets/' + name + '.bin', import.meta.url));
  if (!response.ok) throw new Error('Native visual asset could not load: ' + name);
  return response.arrayBuffer();
}

function meshGeometry(buffer) {
  const header = new DataView(buffer);
  const vertices = header.getUint32(0, true);
  const count = header.getUint32(4, true);
  if (8 + vertices * 12 + count * 4 !== buffer.byteLength || count % 3 !== 0) {
    throw new Error('Invalid native mesh length');
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buffer, 8, vertices * 3), 3));
  const indices = new Uint32Array(buffer, 8 + vertices * 12, count);
  geo.setIndex(new THREE.BufferAttribute(vertices <= 65535 ? Uint16Array.from(indices) : indices, 1));
  geo.rotateX(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function addTerrain(scene, buffer) {
  const heights = new Float32Array(buffer);
  if (heights.length !== GRID * GRID) throw new Error('Unexpected Mars Yard height grid');
  const half = YARD / 2;
  const cell = YARD / (GRID - 1);
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const dark = new THREE.Color('#985b3f');
  const light = new THREE.Color('#bd7853');
  const shade = new THREE.Color();
  for (let firstRow = 0; firstRow < GRID - 1; firstRow += CHUNK) {
    for (let firstCol = 0; firstCol < GRID - 1; firstCol += CHUNK) {
      const rows = Math.min(GRID - firstRow, CHUNK + 1);
      const cols = Math.min(GRID - firstCol, CHUNK + 1);
      const coords = new Float32Array(rows * cols * 3);
      const colors = new Float32Array(coords.length);
      const indices = new Uint16Array((rows - 1) * (cols - 1) * 6);
      for (let row = 0; row < rows; row++) {
        const worldRow = firstRow + row;
        for (let col = 0; col < cols; col++) {
          const worldCol = firstCol + col;
          const offset = 3 * (row * cols + col);
          const y = heights[worldRow * GRID + worldCol];
          const x = worldCol * cell - half;
          const z = worldRow * cell - half;
          coords.set([x, y, z], offset);
          const pattern = .46 + .19 * Math.sin(x * 3.1 + z * 1.9) * Math.cos(z * 2.4);
          shade.copy(dark).lerp(light, THREE.MathUtils.clamp(pattern + y * .07, 0, 1)).toArray(colors, offset);
          if (row < rows - 1 && col < cols - 1) {
            const a = row * cols + col;
            const b = a + 1;
            const d = a + cols;
            const c = d + 1;
            const at = 6 * (row * (cols - 1) + col);
            // Same a–c split as the Gazebo Mars Yard triangle collision mesh.
            indices.set([a, c, b, a, d, c], at);
          }
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(coords, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geometry.setIndex(new THREE.BufferAttribute(indices, 1));
      geometry.computeVertexNormals();
      const patch = new THREE.Mesh(geometry, material);
      scene.add(patch);
    }
  }
}

function createWheel(scene, assetMeshes) {
  const fork = new THREE.Group();
  const carrier = new THREE.Group();
  const shellA = new THREE.Group();
  const shellB = new THREE.Group();
  fork.name = 'fork';
  carrier.name = 'carrier / shaft joint';
  shellA.name = 'shell_A_joint';
  shellB.name = 'shell_B_joint';
  scene.add(fork);
  fork.add(carrier);
  carrier.add(shellA, shellB);
  const steel = new THREE.MeshPhongMaterial({ color: '#a0a5ad', shininess: 32 });
  const dark = new THREE.MeshLambertMaterial({ color: '#333a40' });
  const shellMaterial = color => new THREE.MeshPhongMaterial({ color, shininess: 37, side: THREE.DoubleSide });
  function mesh(parent, geometry, material) {
    const part = new THREE.Mesh(geometry, material);
    parent.add(part);
    return part;
  }
  function box(parent, size, at) {
    const part = mesh(parent, new THREE.BoxGeometry(...size), steel);
    part.position.set(...at);
  }
  for (const side of [-1, 1]) {
    box(fork, [.022, .185, .018], [0, .0925, side * .145]);
    const bearing = mesh(fork, new THREE.CylinderGeometry(.018, .018, .016, 20), dark);
    bearing.rotation.x = Math.PI / 2;
    bearing.position.z = side * .145;
  }
  box(fork, [.032, .024, .308], [0, .18, 0]);
  box(fork, [.18, .02, .24], [0, .20, 0]);
  const rod = mesh(carrier, new THREE.CylinderGeometry(.008, .008, .308, 20), steel);
  rod.rotation.x = Math.PI / 2;
  mesh(carrier, assetMeshes.carrier, new THREE.MeshLambertMaterial({ color: '#a39d8e', side: THREE.DoubleSide }));
  mesh(carrier, assetMeshes['belt-A'], dark);
  mesh(carrier, assetMeshes['belt-B'], dark);
  mesh(shellA, assetMeshes['shell-positive'], shellMaterial('#367da9'));
  mesh(shellB, assetMeshes['shell-negative'], shellMaterial('#2b648c'));
  return { fork, carrier, shellA, shellB };
}

function drawGlyph(kind) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.strokeStyle = '#17211e';
  ctx.lineWidth = 9;
  if (kind === 'contact' || kind === 'estimate') {
    ctx.beginPath();
    ctx.arc(32, 32, kind === 'contact' ? 12 : 17, 0, Math.PI * 2);
    ctx.stroke();
    if (kind === 'contact') {
      ctx.fillStyle = '#86edaf';
      ctx.fill();
    } else {
      ctx.strokeStyle = '#fa7be8';
      ctx.lineWidth = 5;
      ctx.stroke();
    }
  } else {
    ctx.beginPath();
    ctx.moveTo(32, 11);
    ctx.lineTo(53, 32);
    ctx.lineTo(32, 53);
    ctx.lineTo(11, 32);
    ctx.closePath();
    if (kind === 'edge') ctx.setLineDash([12, 8]);
    ctx.stroke();
    ctx.strokeStyle = '#ffc56c';
    ctx.lineWidth = 5;
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return new THREE.SpriteMaterial({ map: texture, depthTest: false, depthWrite: false, toneMapped: false });
}

function addOverlays(scene) {
  const materials = Object.fromEntries(['contact', 'estimate', 'candidate', 'edge'].map(key => [key, drawGlyph(key)]));
  const sprites = [];
  let currentState;
  return state => {
    if (!state || currentState === state) return;
    currentState = state;
    let used = 0;
    const add = (xyz, kind) => {
      if (!xyz || xyz.length !== 3) return;
      let sprite = sprites[used];
      if (!sprite) {
        sprite = new THREE.Sprite(materials[kind]);
        scene.add(sprite);
        sprites.push(sprite);
      }
      sprite.material = materials[kind];
      sprite.renderOrder = kind === 'estimate' ? 22 : kind === 'contact' ? 21 : 20;
      sprite.scale.setScalar(.087);
      position(sprite.position, xyz);
      sprite.visible = true;
      used++;
    };
    for (const point of state.preview_details ?? []) {
      add(point.position_m, point.predicted_exposed === false ? 'edge' : 'candidate');
    }
    for (const contact of state.contacts ?? []) {
      if (contact.normal_force_N > .05) add(contact.position_m, 'contact');
    }
    add(state.estimated, 'estimate');
    for (let i = used; i < sprites.length; i++) sprites[i].visible = false;
  };
}

function addGroundShadow(scene) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(32, 32, 1, 32, 32, 31);
  gradient.addColorStop(0, 'rgba(20, 12, 10, .67)');
  gradient.addColorStop(1, 'rgba(20, 12, 10, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  const map = new THREE.CanvasTexture(canvas);
  const radius = 2 * SHADOW_RADIUS;
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(radius, radius).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false }),
  );
  scene.add(shadow);
  return shadow;
}

function nativeQuaternion(out, q) {
  out.set(q[4], q[5], q[6], q[3]).normalize();
  return out.premultiply(BASIS).multiply(BASIS_INVERSE);
}

function angleBetween(a, b, weight) {
  return a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * weight;
}

export function interpolatePose(a, b, weight, result) {
  const t = THREE.MathUtils.clamp(weight, 0, 1);
  for (let axis = 0; axis < 3; axis++) result[axis] = THREE.MathUtils.lerp(a[axis], b[axis], t);
  for (let joint = 7; joint < 10; joint++) result[joint] = angleBetween(a[joint], b[joint], t);
}

export async function createBrowserView(canvas, onContextLost, onFrameRate) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL 2 unavailable');
  const renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const names = ['carrier', 'shell-positive', 'shell-negative', 'belt-A', 'belt-B', 'rocks_big', 'rocks_medium', 'lava'];
  let buffers;
  try {
    buffers = await Promise.all([asset('yard-height'), ...names.map(asset)]);
  } catch (error) {
    renderer.dispose();
    throw error;
  }

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#d19a78');
  scene.fog = new THREE.FogExp2('#d19a78', .095);
  const camera = new THREE.PerspectiveCamera(44, 1, .025, 16.0);
  const fill = new THREE.HemisphereLight('#fff0df', '#977963', 1.60);
  const sun = new THREE.DirectionalLight('#ffe6c9', 2.1);
  sun.position.copy(SUN);
  scene.add(fill, sun);

  addTerrain(scene, buffers[0]);
  const geometry = Object.fromEntries(names.map((name, i) => [name, meshGeometry(buffers[i + 1])]));
  for (const [name, color] of [['rocks_big', '#74584a'], ['rocks_medium', '#8c6754'], ['lava', '#5f4940']]) {
    scene.add(new THREE.Mesh(geometry[name], new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide })));
  }
  const wheel = createWheel(scene, geometry);
  const setOverlays = addOverlays(scene);
  const shadow = addGroundShadow(scene);
  const look = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const normal = new THREE.Vector3();
  const nextQuat = new THREE.Quaternion();
  const fadingPose = new Float64Array(10);
  const packets = [];
  let offsetMs;
  let epoch;
  let lastSequence;
  let frame;
  let lastTime = performance.now();
  let frames = 0;
  let width = 0;
  let height = 0;

  function push(packet) {
    const { state, sequence, reset_epoch: resetEpoch, server_time_ms: stamp } = packet;
    if (!state?.qpos || state.qpos.length !== 10 || !Number.isFinite(stamp)) return;
    if (epoch !== resetEpoch || sequence < lastSequence || (packets.length && stamp < packets.at(-1).stamp)) {
      packets.length = 0;
      offsetMs = undefined;
    }
    if (packets.length && sequence === lastSequence) return;
    epoch = resetEpoch;
    lastSequence = sequence;
    const observed = performance.now() - stamp;
    const difference = observed - (offsetMs ?? observed);
    offsetMs = offsetMs === undefined || difference < -25 ? observed : offsetMs + Math.min(.5, difference * .035);
    packets.push({ state, stamp });
    if (packets.length > MAX_PACKETS) packets.shift();
  }

  function draw(now) {
    frame = window.requestAnimationFrame(draw);
    if (!packets.length || canvas.hidden) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    if (w !== width || h !== height) {
      width = w;
      height = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    }
    const drawTime = now - offsetMs - BUFFER_MS;
    while (packets.length > 2 && packets[1].stamp <= drawTime) packets.shift();
    const a = packets[0];
    const b = packets[1] ?? a;
    const span = b.stamp - a.stamp;
    // Hold the newest native pose if the stream is delayed. Never extrapolate contacts or motion.
    const t = span > 0 ? THREE.MathUtils.clamp((drawTime - a.stamp) / span, 0, 1) : 0;
    interpolatePose(a.state.qpos, b.state.qpos, t, fadingPose);
    position(wheel.fork.position, fadingPose);
    nativeQuaternion(wheel.fork.quaternion, a.state.qpos).slerp(nativeQuaternion(nextQuat, b.state.qpos), t);
    wheel.carrier.rotation.z = -fadingPose[7];
    wheel.shellA.rotation.x = fadingPose[8];
    wheel.shellB.rotation.x = fadingPose[9];

    const contacts = t < .5 ? a.state : b.state;
    setOverlays(contacts);
    const first = contacts.contacts?.find(point => point.normal_force_N > .05);
    shadow.visible = Boolean(first);
    if (first) {
      position(shadow.position, first.position_m);
      position(normal, first.normal).normalize();
      shadow.quaternion.setFromUnitVectors(up, normal);
      shadow.position.addScaledVector(normal, .006);
    }
    camera.position.copy(wheel.fork.position).add(CAMERA_OFFSET);
    camera.lookAt(look.copy(wheel.fork.position).add(LOOK_OFFSET));

    renderer.render(scene, camera);
    frames++;
    if (now - lastTime >= 1000) {
      const fps = Math.round(1000 * frames / (now - lastTime));
      canvas.dataset.frameRate = String(fps);
      onFrameRate(fps);
      lastTime = now;
      frames = 0;
    }
  }

  function dispose() {
    window.cancelAnimationFrame(frame);
    canvas.removeEventListener('webglcontextlost', lostContext);
    renderer.dispose();
  }
  function lostContext(event) {
    event.preventDefault();
    dispose();
    onContextLost();
  }

  canvas.addEventListener('webglcontextlost', lostContext);
  frame = window.requestAnimationFrame(draw);
  return { push, dispose };
}
