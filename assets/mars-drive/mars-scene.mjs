import * as THREE from './vendor/three.mjs';

const GRID = 241;
const YARD_SIZE = 47;
const HALF = YARD_SIZE / 2;
const WHEEL_RADIUS = 0.12;
const MAX_DRIVE_AREA = 22;
const ROCK_SPACE = 0.19;
const UP = new THREE.Vector3(0, 1, 0);
const sunDirection = new THREE.Vector3(-0.55, 0.48, -0.68).normalize();

export const SPAWN = { x: 3.85, z: -1.85 };

function randomNumberGenerator(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

async function loadBytes(name) {
  const response = await fetch(new URL(name, import.meta.url));
  if (!response.ok) throw new Error('Could not load ' + name);
  return response.arrayBuffer();
}

function readShell(buffer) {
  const header = new DataView(buffer);
  const count = header.getUint32(0, true);
  const indexCount = header.getUint32(4, true);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buffer, 8, count * 3), 3));
  geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(buffer, 8 + count * 12, indexCount), 1));
  geometry.computeVertexNormals();
  return geometry;
}

function makeHeightModel(buffer) {
  const samples = new Int16Array(buffer);
  const last = GRID - 1;
  function heightAt(x, z) {
    const col = THREE.MathUtils.clamp((x + HALF) * last / YARD_SIZE, 0, last - 1e-6);
    const row = THREE.MathUtils.clamp((z + HALF) * last / YARD_SIZE, 0, last - 1e-6);
    const left = Math.floor(col);
    const top = Math.floor(row);
    const offset = top * GRID + left;
    const a = THREE.MathUtils.lerp(samples[offset], samples[offset + 1], col - left);
    const b = THREE.MathUtils.lerp(samples[offset + GRID], samples[offset + GRID + 1], col - left);
    return THREE.MathUtils.lerp(a, b, row - top) / 1000;
  }
  return heightAt;
}

function dustTexture(renderer) {
  const size = 256;
  const tile = document.createElement('canvas');
  tile.width = tile.height = size;
  const context = tile.getContext('2d');
  const pixels = context.createImageData(size, size);
  const random = randomNumberGenerator(27143);
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const i = (row * size + col) * 4;
      const waves = Math.sin(col * Math.PI / 16 + Math.sin(row * Math.PI / 32) * 2) * 9;
      const grain = 196 + waves + random() * 55 - (random() > 0.979 ? 45 : 0);
      pixels.data.set([grain, grain, grain, 255], i);
    }
  }
  context.putImageData(pixels, 0, 0);
  const texture = new THREE.CanvasTexture(tile);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(42, 42);
  texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return texture;
}

function addTerrain(scene, renderer, heightAt) {
  const geometry = new THREE.PlaneGeometry(YARD_SIZE, YARD_SIZE, GRID - 1, GRID - 1);
  geometry.rotateX(-Math.PI / 2);
  const positions = geometry.attributes.position;
  const colors = new Float32Array(positions.count * 3);
  const sand = new THREE.Color('#bd7450');
  const rust = new THREE.Color('#85503b');
  const pale = new THREE.Color('#d99164');
  const color = new THREE.Color();
  const random = randomNumberGenerator(9327);
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i);
    const z = positions.getZ(i);
    const y = heightAt(x, z);
    positions.setY(i, y);
    const striation = Math.sin(x * .47 + Math.cos(z * .37) * 2) * Math.cos(z * .51);
    color.copy(sand).lerp(striation >= 0 ? pale : rust, Math.abs(striation) * .47 + random() * .14);
    color.toArray(colors, 3 * i);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, map: dustTexture(renderer), roughness: 1 });
  scene.add(new THREE.Mesh(geometry, material));
}

function addSky(scene) {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      horizon: { value: new THREE.Color('#dca07a') },
      zenith: { value: new THREE.Color('#764941') },
      lightDirection: { value: sunDirection },
    },
    vertexShader: 'varying vec3 look; void main() { look = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: [
      'varying vec3 look;',
      'uniform vec3 horizon; uniform vec3 zenith; uniform vec3 lightDirection;',
      'void main() {',
      'vec3 direction = normalize(look);',
      'vec3 color = mix(horizon, zenith, smoothstep(-0.14, 0.85, direction.y));',
      'float sun = max(0.0, dot(direction, lightDirection));',
      'color += vec3(0.22, 0.11, 0.050) * pow(sun, 45.0);',
      'gl_FragColor = vec4(color, 1.0);',
      '#include <tonemapping_fragment>',
      '#include <colorspace_fragment>',
      '}',
    ].join('\n'),
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(64, 40, 24), material);
  sky.renderOrder = -1;
  scene.add(sky);
  return sky;
}

function addRocks(scene, heightAt) {
  const random = randomNumberGenerator(454831);
  const obstacles = [];
  const objects = [];
  for (let i = 0; i < 1350; i++) {
    const nearby = i < 380;
    const size = nearby ? 10 : HALF - 1.2;
    const x = (nearby ? SPAWN.x : 0) + (random() * 2 - 1) * size;
    const z = (nearby ? SPAWN.z : 0) + (random() * 2 - 1) * size;
    const fromStart = Math.hypot(x - SPAWN.x, z - SPAWN.z);
    if (Math.abs(x) > HALF || Math.abs(z) > HALF || fromStart < .67) continue;
    const radius = .023 + random() ** 5 * (nearby ? .24 : .39);
    const height = radius * (.6 + random() * .6);
    const stretch = .6 + random() * .75;
    objects.push({ x, z, radius, height, stretch });
    if (radius > .115) obstacles.push({ x, z, radius: radius * Math.max(1, stretch) * .76 + .085 });
  }
  for (const [dx, dz, radius] of [[-.63, -.34, .21], [.81, -.64, .16], [1.12, -1.65, .28], [-1.02, -1.9, .26]]) {
    const x = SPAWN.x + dx;
    const z = SPAWN.z + dz;
    objects.push({ x, z, radius, height: radius * .7, stretch: 1.05 });
    obstacles.push({ x, z, radius: radius * .84 + .085 });
  }
  const geometry = new THREE.IcosahedronGeometry(1, 0);
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshStandardMaterial({ roughness: 1, flatShading: true }), objects.length);
  const transform = new THREE.Object3D();
  const color = new THREE.Color();
  objects.forEach(({ x, z, radius, height, stretch }, i) => {
    transform.position.set(x, heightAt(x, z) + height * .28, z);
    transform.rotation.set(random() * .33, random() * Math.PI * 2, random() * .7);
    transform.scale.set(radius, height, radius * stretch);
    transform.updateMatrix();
    mesh.setMatrixAt(i, transform.matrix);
    color.setHSL(.038 + random() * .044, .26 + random() * .24, .22 + random() * .14);
    mesh.setColorAt(i, color);
  });
  scene.add(mesh);
  return obstacles;
}

function makeWheel(scene, positiveShell, negativeShell) {
  const location = new THREE.Group();
  scene.add(location);
  const spin = new THREE.Group();
  const platform = new THREE.Group();
  location.add(spin, platform);
  const steel = new THREE.MeshStandardMaterial({ color: '#afb9b6', metalness: .3, roughness: .43 });
  const dark = new THREE.MeshStandardMaterial({ color: '#20252c', metalness: .16, roughness: .74 });
  const belt = new THREE.MeshStandardMaterial({ color: '#a5a099', roughness: .83 });
  const accent = new THREE.MeshStandardMaterial({ color: '#d88d54', roughness: .55 });
  const blue = color => new THREE.MeshStandardMaterial({ color, roughness: .37, metalness: .16, side: THREE.DoubleSide });
  spin.add(new THREE.Mesh(positiveShell, blue('#387ea5')), new THREE.Mesh(negativeShell, blue('#30698e')));

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(.042, .042, .223, 20), dark);
  hub.rotation.z = Math.PI / 2;
  spin.add(hub);

  for (const side of [-1, 1]) {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(.119, 24, 8, 0, Math.PI * 2, 0, .28), belt);
    cap.rotation.z = -side * Math.PI / 2;
    spin.add(cap);
    for (const angle of [.11, .20, .27]) {
      const rib = new THREE.Mesh(new THREE.TorusGeometry(.119 * Math.sin(angle), .00185, 6, 24), dark);
      rib.rotation.y = Math.PI / 2;
      rib.position.x = side * .119 * Math.cos(angle);
      spin.add(rib);
    }
  }

  const box = (size, position, material) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
    mesh.position.set(...position);
    platform.add(mesh);
    return mesh;
  };
  for (const side of [-1, 1]) {
    const mount = box([.019, .187, .041], [side * .139, .083, 0], steel);
    mount.rotation.z = side * .14;
    const bearing = new THREE.Mesh(new THREE.CylinderGeometry(.028, .029, .018, 20), dark);
    bearing.rotation.z = Math.PI / 2;
    bearing.position.set(side * .154, 0, 0);
    platform.add(bearing);
    const fastener = new THREE.Mesh(new THREE.CylinderGeometry(.011, .011, .022, 8), accent);
    fastener.rotation.z = Math.PI / 2;
    fastener.position.set(side * .161, 0, 0);
    platform.add(fastener);
  }
  box([.343, .022, .189], [0, .183, 0], steel);
  box([.296, .028, .149], [0, .203, 0], dark);
  box([.204, .007, .11], [0, .221, 0], steel);
  for (const side of [-1, 1]) {
    box([.046, .01, .109], [side * .123, .224, 0], accent);
  }
  return { location, spin, platform };
}

function makeShadow(scene) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const context = canvas.getContext('2d');
  const gradient = context.createRadialGradient(32, 32, 2, 32, 32, 31);
  gradient.addColorStop(0, 'rgba(26, 10, 5, .66)');
  gradient.addColorStop(.47, 'rgba(30, 13, 7, .43)');
  gradient.addColorStop(1, 'rgba(35, 15, 9, 0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 64, 64);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(.54, .43).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 }),
  );
  scene.add(shadow);
  return shadow;
}

function makeMap(canvas, heightAt) {
  const context = canvas.getContext('2d');
  const texture = document.createElement('canvas');
  const size = canvas.width;
  texture.width = texture.height = size;
  const map = texture.getContext('2d');
  const image = map.createImageData(size, size);
  const spacing = YARD_SIZE / size;
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const x = col * spacing - HALF;
      const z = row * spacing - HALF;
      const y = heightAt(x, z);
      const contrast = 13 * (y - heightAt(x + spacing, z + spacing));
      const level = Math.min(1, Math.max(0, y / 4)) * 61 + contrast;
      image.data.set([48 + level, 35 + level, 29 + level * .8, 255], 4 * (row * size + col));
    }
  }
  map.putImageData(image, 0, 0);
  return ({ x, z, heading }) => {
    context.drawImage(texture, 0, 0);
    context.strokeStyle = 'rgba(253, 225, 197, .17)';
    context.lineWidth = 1;
    context.strokeRect(7, 7, size - 14, size - 14);
    context.save();
    context.translate((x + HALF) / YARD_SIZE * size, (z + HALF) / YARD_SIZE * size);
    context.rotate(heading);
    context.beginPath();
    context.moveTo(0, -10);
    context.lineTo(7, 6);
    context.lineTo(0, 3);
    context.lineTo(-7, 6);
    context.closePath();
    context.fillStyle = '#d9ffec';
    context.strokeStyle = '#182d28';
    context.lineWidth = 2;
    context.stroke();
    context.fill();
    context.restore();
  };
}

export async function createMarsScene(canvas, mapCanvas) {
  const [terrain, positive, negative] = await Promise.all([
    loadBytes('marsyard-height.bin'),
    loadBytes('shell-positive.bin'),
    loadBytes('shell-negative.bin'),
  ]);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(1.6, window.devicePixelRatio || 1));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.19;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#cb8b67');
  scene.fog = new THREE.FogExp2('#d49570', .045);
  const camera = new THREE.PerspectiveCamera(45, 1, .035, 80);
  const sky = addSky(scene);
  const ground = new THREE.HemisphereLight('#fce7d8', '#9c654b', 2.2);
  const sun = new THREE.DirectionalLight('#ffe4c2', 2.9);
  sun.position.copy(sunDirection);
  scene.add(ground, sun);

  const heightAt = makeHeightModel(terrain);
  addTerrain(scene, renderer, heightAt);
  const obstacles = addRocks(scene, heightAt);
  const wheel = makeWheel(scene, readShell(positive), readShell(negative));
  const shadow = makeShadow(scene);
  const updateMap = makeMap(mapCanvas, heightAt);
  const target = new THREE.Vector3();
  const follow = new THREE.Vector3();
  const wheelAxis = new THREE.Vector3();
  const groundNormal = new THREE.Vector3();
  const localContact = new THREE.Vector3();
  const stepRotation = new THREE.Quaternion();
  const inverse = new THREE.Quaternion();
  const initialRoll = new THREE.Euler(-.27, -1.2, 0);
  let lastX = SPAWN.x;
  let lastZ = SPAWN.z;
  let overhead = false;
  let initialized = false;
  let oldWidth = 0;
  let oldHeight = 0;

  const environment = {
    heightAt,
    isBlocked(x, z) {
      return Math.abs(x) >= MAX_DRIVE_AREA || Math.abs(z) >= MAX_DRIVE_AREA ||
        obstacles.some(rock => (x - rock.x) ** 2 + (z - rock.z) ** 2 < rock.radius ** 2);
    },
    nearEdge(x, z) {
      return Math.max(Math.abs(x), Math.abs(z)) > MAX_DRIVE_AREA - ROCK_SPACE;
    },
  };

  function draw(state, dt) {
    const { x, z } = state;
    const dx = x - lastX;
    const dz = z - lastZ;
    const travelled = Math.hypot(dx, dz);
    lastX = x;
    lastZ = z;
    if (travelled > 1e-6) {
      wheelAxis.set(dz, 0, -dx).multiplyScalar(1 / travelled);
      stepRotation.setFromAxisAngle(wheelAxis, travelled / WHEEL_RADIUS);
      wheel.spin.quaternion.premultiply(stepRotation).normalize();
    }
    const y = heightAt(x, z);
    wheel.location.position.set(x, y + WHEEL_RADIUS, z);
    wheel.platform.rotation.set(state.leanZ, -state.heading, -state.leanX, 'ZXY');
    const sample = .08;
    groundNormal.set(
      heightAt(x - sample, z) - heightAt(x + sample, z),
      sample * 2,
      heightAt(x, z - sample) - heightAt(x, z + sample),
    ).normalize();
    shadow.position.set(x + .02, y + .014, z + .025);
    shadow.quaternion.setFromUnitVectors(UP, groundNormal);
    inverse.copy(wheel.spin.quaternion).invert();
    localContact.copy(groundNormal).negate().applyQuaternion(inverse);
    const contactX = Math.abs(localContact.x);
    const side = localContact.x >= 0 ? 'A' : 'B';
    const contact = contactX > .961 ? 'Belt ' + side : contactX > .082 ? 'Shell ' + side : 'Shell rims';

    const far = overhead ? 3.15 : 1.36;
    const lift = overhead ? 3.15 : .61;
    follow.set(x, Math.max(y + lift, heightAt(x, z + far) + .28), z + far);
    if (!initialized) camera.position.copy(follow);
    else camera.position.lerp(follow, 1 - Math.exp(-8 * dt));
    target.set(x, y + (overhead ? .06 : .235), z - (overhead ? .08 : .23));
    camera.lookAt(target);
    sky.position.copy(camera.position);
    initialized = true;
    if (canvas.clientWidth !== oldWidth || canvas.clientHeight !== oldHeight) {
      oldWidth = Math.max(1, canvas.clientWidth);
      oldHeight = Math.max(1, canvas.clientHeight);
      camera.aspect = oldWidth / oldHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(oldWidth, oldHeight, false);
    }
    renderer.render(scene, camera);
    updateMap(state);
    return contact;
  }

  function reset() {
    lastX = SPAWN.x;
    lastZ = SPAWN.z;
    wheel.spin.quaternion.setFromEuler(initialRoll);
    initialized = false;
  }
  reset();

  return {
    environment, draw, reset,
    setOverhead(value) { overhead = value; },
  };
}
