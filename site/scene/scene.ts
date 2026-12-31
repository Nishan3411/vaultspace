import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { bars } from "./bars";
import { COLS, DOCS, ROWS, hidden, pages } from "./docs";
import { BOLTS, IN, OUT, PLANET, PLANET_AT, RING, SUN, THROW, brushing, front, gear, glow, grain, merge, planetPhase, plate, ring, scale, sector, turned } from "./parts";

export interface Label { text: string; x: number; y: number; show: number; tone: "clear" | "cipher"; width: number }
export interface Scene {
  set(s: number, now?: boolean): void;
  pointer(x: number, y: number): void;
  resize(): void;
  run(on: boolean): void;
  dispose(): void;
}
interface Options { still: boolean; small: boolean; onReady(): void; onFrame(labels: Label[]): void }

const { clamp, lerp, smoothstep, degToRad, damp } = THREE.MathUtils;
const between = (s: number, a: number, b: number, c = 99, d = 100) => smoothstep(s, a, b) * (1 - smoothstep(s, c, d));
const breathe = () => new Promise<void>((ok) => setTimeout(ok));
const PAGE = new THREE.Color("#f5f3ef"), DARK = new THREE.Color("#0c0e0d");

type Pose = { at: [number, number, number]; dist: number; around: number; above: number; fov: number };
const HALL = -27, GRID = -50;
const POSES: Pose[] = [
  { at: [0, 0, 0], dist: 9.3, around: 27, above: 5, fov: 34 },
  { at: [-0.1, 0.1, 0.25], dist: 6.5, around: 21, above: 12, fov: 34 },
  { at: [0, 0, 0.1], dist: 8.2, around: -14, above: 9, fov: 34 },
  { at: [0.62, 1.5, -0.15], dist: 2.45, around: 18, above: 4, fov: 38 },
  { at: [-0.5, 0, 0.3], dist: 9.4, around: 30, above: 6, fov: 36 },
  { at: [0, 0, -9], dist: 7.3, around: 0, above: 1, fov: 52 },
  { at: [0, 0.05, -14.5], dist: 5.6, around: 0, above: 0, fov: 50 },
  { at: [0, 0, GRID], dist: 15, around: 0, above: 0, fov: 30 },
];
const SHUT: [number, number][] = [[0.35, 0], [1.3, 0.22], [2.4, 0.55], [3.35, 1]];
const HINGE = new THREE.Vector3(-2.2, 0, 0.12);

export async function createScene(canvas: HTMLCanvasElement, o: Options): Promise<Scene> {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.setClearColor(PAGE);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.debug.checkShaderErrors = process.env.NODE_ENV !== "production";
  const junk: { dispose(): void }[] = [renderer];
  const keep = <T extends { dispose(): void }>(x: T): T => (junk.push(x), x);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(34, 1, 0.1, 200);
  const fog = (scene.fog = new THREE.FogExp2(DARK, 0));
  await Promise.all(['500 32px "Bodoni Moda Variable"', '500 32px "Manrope Variable"', '400 17px "IBM Plex Mono"'].map((f) => document.fonts.load(f))).catch(() => {});

  // -- light: a gallery with two soft windows and a dark floor, which is what polished metal has to show ----------------
  {
    const room = new THREE.Scene(), pmrem = new THREE.PMREMGenerator(renderer);
    room.background = new THREE.Color(0xb6babd); // neutral: the tone mapping makes any tint in a dark metal much stronger
    const lamp = (x: number, y: number, z: number, w: number, h: number, d: number, power: number, tint = 0xffffff) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(power) })); m.position.set(x, y, z); room.add(m); };
    lamp(-5, 5, 7, 6, 5, 0.2, 7, 0xfffdfa);
    lamp(-4.5, -0.5, 9, 4.6, 5, 0.2, 1.5, 0xf6f9ff);
    lamp(4, -3, 9, 5, 2.4, 0.2, 2.6, 0xf4f7ff);
    lamp(-9, -1, 3, 0.2, 5, 5, 2.4);
    lamp(8, 2, 4, 0.2, 7, 1.6, 6, 0xeef4ff);
    lamp(0, 9, 0, 7, 0.2, 2, 5);
    lamp(0, -7, 4, 18, 0.2, 14, 0.36, 0xd2d2d0);
    lamp(1.5, 1, 10, 1.4, 14, 0.2, 0.08);
    scene.environment = keep(pmrem.fromScene(room, 0.025)).texture;
    pmrem.dispose();
  }
  const sun = new THREE.DirectionalLight(0xfffaf3, 2.5), size = o.small ? 1024 : 2048;
  sun.position.set(-5.2, 7.4, 9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(size, size);
  Object.assign(sun.shadow.camera, { left: -5.4, right: 5.4, top: 5, bottom: -5, near: 2, far: 22 });
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.018;
  sun.shadow.radius = 4;
  scene.add(sun, sun.target);
  await breathe();

  // -- metals -------------------------------------------------------------------------------------------------------------
  const lathe = brushing(o.small ? 512 : 1024);
  keep(lathe.rough); keep(lathe.way);
  const metal = (color: number, roughness: number, more: Partial<THREE.MeshStandardMaterialParameters> = {}) => keep(new THREE.MeshStandardMaterial({ color, roughness, metalness: 1, ...more }));
  const titanium = keep(new THREE.MeshPhysicalMaterial({ color: 0xb9bcbb, metalness: 1, roughness: 0.66, roughnessMap: lathe.rough, anisotropy: 0.82, anisotropyMap: lathe.way, side: THREE.DoubleSide }));
  const graphite = metal(0x5f6265, 0.42, { side: THREE.DoubleSide }), inner = metal(0x232725, 0.55, { side: THREE.DoubleSide });
  const steel = metal(0xb5bab7, 0.34), polished = metal(0xdadcd9, 0.16), brass = metal(0xc89f63, 0.24), dark = metal(0x84888b, 0.4), side = metal(0x8b9092, 0.46);
  const add = (to: THREE.Object3D, g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, shadow = true) => { const mesh = new THREE.Mesh(keep(g), m); mesh.position.set(x, y, z); mesh.castShadow = mesh.receiveShadow = shadow; to.add(mesh); return mesh; };
  const cylinder = (r: number, h: number, n = 28) => new THREE.CylinderGeometry(r, r, h, n).rotateX(Math.PI / 2);

  // -- the wall, the floor, the frame --------------------------------------------------------------------------------------
  const outside = new THREE.Group(), rough = keep(grain(256, 5, 96, 160));
  rough.repeat.set(0.9, 0.9);
  const plaster = keep(new THREE.MeshStandardMaterial({ color: 0xefebe4, roughness: 0.94, bumpMap: rough, bumpScale: 0.35 }));
  const hole = new THREE.Shape([new THREE.Vector2(-26, -2.75), new THREE.Vector2(26, -2.75), new THREE.Vector2(26, 14), new THREE.Vector2(-26, 14)]);
  hole.holes.push(new THREE.Path().absarc(0, 0, 2.3, 0, Math.PI * 2, true));
  const wall = add(outside, new THREE.ShapeGeometry(hole, 96), plaster);
  wall.castShadow = false;
  const stone = keep(new THREE.MeshStandardMaterial({ color: 0xd9d3c8, roughness: 0.5, roughnessMap: rough }));
  const floor = add(outside, new THREE.PlaneGeometry(52, 26).rotateX(-Math.PI / 2), stone, 0, -2.75, 13);
  floor.castShadow = false;
  const near = keep(glow([[0, "rgba(40,34,26,.62)"], [0.74, "rgba(40,34,26,.6)"], [0.79, "rgba(40,34,26,.3)"], [0.88, "rgba(40,34,26,.09)"], [1, "rgba(40,34,26,0)"]], 512));
  add(outside, new THREE.RingGeometry(2.24, 3.15, 96), keep(new THREE.MeshBasicMaterial({ map: near, transparent: true, depthWrite: false })), 0.05, -0.12, 0.004, false);
  const foot = keep(glow([[0, "rgba(36,30,22,.55)"], [0.5, "rgba(36,30,22,.22)"], [1, "rgba(36,30,22,0)"]]));
  add(outside, new THREE.PlaneGeometry(7, 2.6).rotateX(-Math.PI / 2), keep(new THREE.MeshBasicMaterial({ map: foot, transparent: true, depthWrite: false })), 0, -2.744, 0.2, false);
  add(outside, turned([[2.0, -1.3], [2.0, -0.32], [1.9, -0.3], [1.9, 0.1], [1.93, 0.13], [2.06, 0.13], [2.08, 0.11], [2.08, 0.075], [2.12, 0.075], [2.12, 0.15], [2.15, 0.18], [2.33, 0.18], [2.38, 0.13], [2.38, 0]]), graphite);
  add(outside, turned([[1.985, -1.26], [1.93, -1.26], [1.93, -1.2], [1.985, -1.2]]), brass);
  const heads = new THREE.InstancedMesh(keep(cylinder(0.034, 0.03, 16)), dark, 36), m4 = new THREE.Matrix4();
  for (let i = 0; i < 36; i++) heads.setMatrixAt(i, m4.makeTranslation(2.235 * Math.cos((i / 36) * 6.2832), 2.235 * Math.sin((i / 36) * 6.2832), 0.19));
  outside.add(heads);
  const collar = keep(turned([[0.082, 0], [0.115, 0], [0.125, 0.012], [0.125, 0.12], [0.082, 0.12], [0.082, 0]], 32)), collars = new THREE.InstancedMesh(collar, brass, BOLTS);
  const dummy = new THREE.Object3D();
  /** A part that points outwards along its own z. */
  const spoke = (a: number, r: number, z: number) => { dummy.position.set(r * Math.cos(a), r * Math.sin(a), z); dummy.up.set(0, 0, 1); dummy.lookAt(2 * r * Math.cos(a), 2 * r * Math.sin(a), z); dummy.updateMatrix(); return dummy.matrix; };
  for (let i = 0; i < BOLTS; i++) collars.setMatrixAt(i, spoke((i / BOLTS) * Math.PI * 2, 1.875, -0.16));
  outside.add(collars);
  const night = add(outside, new THREE.CircleGeometry(2.1, 64), keep(new THREE.MeshBasicMaterial({ color: 0x0b0d0c })), 0, 0, -1.05, false); // behind the door while the hall is not drawn
  scene.add(outside);
  await breathe();

  // -- the door --------------------------------------------------------------------------------------------------------------
  const swing = new THREE.Group(), door = new THREE.Group();
  swing.position.copy(HINGE);
  door.position.copy(HINGE).negate();
  swing.add(door);
  scene.add(swing);
  add(door, front(turned([[0, -0.36], [1.7, -0.36], [1.7, -0.03], [1.715, 0], [1.8, 0], [1.82, -0.02], [1.82, -0.03]]), 1.82), titanium);
  add(door, turned([[1.82, -0.02], [1.82, -0.48], [1.8, -0.5], [1.8, -0.53], [1.815, -0.55], [1.79, -0.74], [1.74, -0.78], [1.5, -0.78]]), side);
  // The inside of the door, seen when it stands open.
  add(door, front(turned([[0, -0.8], [0.5, -0.8], [0.52, -0.83], [1.18, -0.83], [1.2, -0.8], [1.5, -0.8], [1.52, -0.77]]), 1.82), titanium);
  add(door, new THREE.TorusGeometry(1.36, 0.022, 10, 96), brass, 0, 0, -0.8);
  add(door, turned([[0, -0.94], [0.17, -0.94], [0.2, -0.91], [0.2, -0.8]], 48), brass);
  const studs = new THREE.InstancedMesh(keep(cylinder(0.045, 0.06, 20)), polished, 16);
  for (let i = 0; i < 16; i++) studs.setMatrixAt(i, m4.makeTranslation(0.86 * Math.cos((i / 16) * 6.2832), 0.86 * Math.sin((i / 16) * 6.2832), -0.84));
  door.add(studs);

  const cam = add(door, ring(0.07), dark, 0, 0, -0.3), pinion = add(door, gear(SUN, 0.1, 0.07), brass, 0, 0, -0.31);
  const planetShape = keep(gear(PLANET, 0.08, 0.09, 5)), planets = [0, 1, 2, 3].map((i) => {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4, m = new THREE.Mesh(planetShape, steel);
    m.position.set(PLANET_AT * Math.cos(a), PLANET_AT * Math.sin(a), -0.3);
    m.castShadow = m.receiveShadow = true;
    door.add(m);
    add(door, turned([[0, 0.05], [0.06, 0.05], [0.085, 0.03], [0.085, -0.1]], 32), brass, m.position.x, m.position.y, -0.22);
    return { m, a };
  });
  const bolt = keep(turned([[0, 0.25], [0.05, 0.25], [0.07, 0.225], [0.07, -0.2], [0.055, -0.21], [0.055, -0.24], [0, -0.24]], 32)), bolts = new THREE.InstancedMesh(bolt, polished, BOLTS);
  const pins = new THREE.InstancedMesh(keep(cylinder(0.03, 0.15, 20)), brass, BOLTS), guides = new THREE.InstancedMesh(keep(new THREE.BoxGeometry(0.2, 0.09, 0.08)), graphite, BOLTS);
  for (const x of [bolts, pins, guides, studs, heads, collars]) { x.castShadow = x.receiveShadow = true; x.frustumCulled = false; }
  for (let i = 0; i < BOLTS; i++) guides.setMatrixAt(i, spoke((i / BOLTS) * Math.PI * 2, 1.655, -0.075));
  door.add(bolts, pins, guides);

  // The cover: six plates that can be lifted off.
  const COVERS = 6, screw = keep(merge([cylinder(0.036, 0.022, 20), new THREE.BoxGeometry(0.052, 0.009, 0.026)])), covers = Array.from({ length: COVERS }, (_, i) => {
    const g = new THREE.Group(), from = (i / COVERS) * Math.PI * 2 + Math.PI / 6, to = from + (Math.PI * 2) / COVERS, mid = (from + to) / 2;
    add(g, front(sector(0.606, 1.69, from + 0.004, to - 0.004, 0.062), 1.82), titanium, 0, 0, -0.062);
    for (const [r, f] of [[1.6, 0.1], [1.6, 0.9], [0.72, 0.2], [0.72, 0.8]]) { const a = lerp(from, to, f), s = new THREE.Mesh(screw, dark); s.position.set(r * Math.cos(a), r * Math.sin(a), 0.006); s.rotation.z = a * 5; g.add(s); }
    door.add(g);
    return { g, mid };
  });
  add(door, front(plate(0.598, 0.1, 0.09), 0.6), titanium, 0, 0, -0.07);
  const dial = keep(new THREE.MeshPhysicalMaterial({ color: 0xc9cac5, map: keep(scale(o.small ? 512 : 1024)), metalness: 1, roughness: 0.42, anisotropy: 0.6, anisotropyMap: lathe.way }));
  const face = keep(new THREE.RingGeometry(0.2, 0.585, 96));
  add(door, front(face, 0.6), dial, 0, 0, 0.0215).castShadow = false;

  // The wheel is the mark of the product: a ring, a V and a hub of brass.
  const wheel = new THREE.Group();
  wheel.position.z = 0.34;
  add(wheel, new THREE.TorusGeometry(0.78, 0.058, 24, 128), polished);
  for (const side of [-1, 1]) {
    const arm = new THREE.CylinderGeometry(0.036, 0.052, 0.62, 24).translate(0, 0.47, 0).rotateZ(side * degToRad(-28));
    add(wheel, arm, polished);
  }
  add(wheel, turned([[0, 0.1], [0.075, 0.1], [0.085, 0.085], [0.105, 0.085], [0.115, 0.1], [0.17, 0.1], [0.2, 0.07], [0.2, -0.05], [0.12, -0.09], [0.12, -0.36], [0.17, -0.38], [0.17, -0.42]], 64), brass);
  door.add(wheel);

  // Hinges.
  for (const y of [-0.95, 0.95]) {
    add(swing, new THREE.CylinderGeometry(0.13, 0.13, 0.3, 32), steel, 0, y, 0.12);
    const strap = add(swing, new RoundedBoxGeometry(0.8, 0.27, 0.12, 4, 0.03), steel, 0.39, y, 0.01);
    strap.rotation.y = 0.16;
    for (const x of [-0.12, 0.08, 0.28]) { const nut = new THREE.Mesh(screw, dark); nut.position.set(x, 0, 0.066); nut.rotation.z = x * 9; strap.add(nut); }
    for (const d of [-0.31, 0.31]) add(outside, new THREE.CylinderGeometry(0.13, 0.13, 0.29, 32), graphite, HINGE.x, y + d, HINGE.z + 0.12);
    for (const d of [-0.48, 0.48]) add(outside, new THREE.SphereGeometry(0.075, 20, 14), brass, HINGE.x, y + d, HINGE.z + 0.12);
  }
  await breathe();

  // -- the hall: a wall of small doors on either side --------------------------------------------------------------------------
  const hall = new THREE.Group(), rows = 9, long = o.small ? 22 : 30, bw = -HALL / 30, bh = 4.4 / rows, X = 2.9, LOW = -2.05;
  const N = rows * long * 2, boxes = keep(bars(N, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, metalness: 0.85 }), { bevel: 0.022, segments: 2 }));
  const locks = keep(bars(N * 2, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3, metalness: 0.9 }), { bevel: 0.012, segments: 1 }));
  let q = 0, seed = 7;
  const dice = () => (seed = (seed * 16807) % 2147483647) / 2147483647, tone = new THREE.Color();
  for (const side of [-1, 1]) for (let i = 0; i < long; i++) for (let j = 0; j < rows; j++) {
    const z = -1.35 - (i + 0.5) * bw, y = LOW + (j + 0.5) * bh, k = q++;
    boxes.set(k, side * (X + 0.14 + dice() * 0.02), y, z, 0.14, bh / 2 - 0.012, bw / 2 - 0.012);
    tone.setScalar(0.17 + dice() * 0.1).toArray(boxes.tint.array, k * 3);
    locks.set(k * 2, side * (X - 0.012), y, z + side * bw * 0.3, 0.02, 0.03, 0.03);
    locks.set(k * 2 + 1, side * (X - 0.004), y + bh * 0.06, z - side * bw * 0.16, 0.008, 0.045, 0.15);
    tone.set(0xb8925b).toArray(locks.tint.array, k * 6);
    tone.setScalar(0.42).toArray(locks.tint.array, k * 6 + 3);
  }
  boxes.sent(); locks.sent();
  hall.add(boxes.mesh, locks.mesh);
  const strip = keep(new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff0d8).multiplyScalar(1.25) }));
  for (const x of [-1.9, 1.9]) add(hall, new THREE.BoxGeometry(0.07, 0.03, -HALL), strip, x, 2.33, HALL / 2 - 1.3, false);
  add(hall, new THREE.PlaneGeometry(6.4, -HALL).rotateX(Math.PI / 2), inner, 0, 2.35, HALL / 2 - 1.3, false);
  const under = new THREE.Group();
  under.scale.y = -1;
  under.position.y = LOW * 2;
  for (const b of [boxes, locks]) { const m = new THREE.Mesh(b.mesh.geometry, b.mesh.material); m.frustumCulled = false; under.add(m); }
  for (const x of [-1.9, 1.9]) { const m = new THREE.Mesh(keep(new THREE.BoxGeometry(0.07, 0.03, -HALL)), strip); m.position.set(x, 2.33, HALL / 2 - 1.3); under.add(m); }
  hall.add(under);
  add(hall, new THREE.PlaneGeometry(6.4, -HALL).rotateX(-Math.PI / 2), keep(new THREE.MeshStandardMaterial({ color: 0x141716, roughness: 0.3, metalness: 0.4, transparent: true, opacity: 0.84 })), 0, LOW, HALL / 2 - 1.3, false);
  scene.add(hall);
  const lamp = new THREE.PointLight(0xffe2b8, 0, 14, 1.4);
  scene.add(lamp);
  await breathe();

  // -- the files --------------------------------------------------------------------------------------------------------------
  const art = pages(o.small ? 0.7 : 1), tex = (c: HTMLCanvasElement) => { const t = keep(new THREE.CanvasTexture(c)); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
  const F = DOCS.length, sheet = keep(new THREE.PlaneGeometry(1, 1.25)), state = new THREE.InstancedBufferAttribute(new Float32Array(F * 4), 4);
  sheet.setAttribute("state", state); // which page, how far it is open, how visible it is, which noise
  const look = { clear: { value: tex(art.clear) }, cipher: { value: tex(art.cipher) }, light: { value: 1 }, air: { value: 0 }, dark: { value: DARK } };
  const card = keep(new THREE.ShaderMaterial({
    uniforms: look, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `attribute vec4 state; varying vec2 vUv; varying vec4 vS; varying float vFar;
      void main() { vUv = uv; vS = state; vec4 p = modelViewMatrix * instanceMatrix * vec4(position, 1.); vFar = -p.z; gl_Position = projectionMatrix * p; }`,
    fragmentShader: `uniform sampler2D clear, cipher; uniform float light, air; uniform vec3 dark; varying vec2 vUv; varying vec4 vS; varying float vFar;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      void main() {
        vec2 q = abs(vUv - .5) * vec2(1., 1.25) - vec2(.5, .625) + .028; float edge = length(max(q, 0.)) - .028, px = fwidth(edge);
        float cover = 1. - smoothstep(-px, px * .5, edge);
        vec2 page = vec2(mod(vS.x, ${COLS}.), floor(vS.x / ${COLS}.));
        vec3 a = texture2D(clear, vec2((page.x + vUv.x) / ${COLS}., 1. - (page.y + 1. - vUv.y) / ${ROWS}.)).rgb;
        vec3 b = texture2D(cipher, vec2((mod(vS.w, 2.) + vUv.x) / 2., 1. - (floor(vS.w / 2.) + 1. - vUv.y) / 2.)).rgb;
        // It opens from the top, one block at a time.
        vec2 cell = floor(vec2(vUv.x * 18., vUv.y * 23.)); float when = (1. - vUv.y) * .72 + hash(cell + vS.x) * .28, t = vS.y * 1.12 - when;
        float open = step(0., t), warm = exp(-max(t, 0.) * 13.) * open * step(.001, vS.y) * step(vS.y, .999);
        vec3 c = mix(b, a * light, open) + vec3(.9, .62, .3) * warm;
        c = mix(c, c * .72, smoothstep(-.016, -.004, edge) * .5);
        c = mix(dark, c, exp(-air * air * vFar * vFar));
        gl_FragColor = vec4(c, cover * vS.z);
        #include <colorspace_fragment>
      }`,
  }));
  const files = new THREE.InstancedMesh(sheet, card, F);
  files.frustumCulled = false;
  files.renderOrder = 3;
  const shade = keep(new THREE.MeshBasicMaterial({ map: keep(glow([[0, "rgba(50,42,30,.5)"], [0.45, "rgba(50,42,30,.3)"], [1, "rgba(50,42,30,0)"]])), transparent: true, depthWrite: false, opacity: 0 }));
  const shades = new THREE.InstancedMesh(keep(new THREE.PlaneGeometry(1.5, 1.75)), shade, F);
  shades.frustumCulled = false;
  shades.renderOrder = 2;
  scene.add(shades, files);
  const homes = DOCS.map((_, i) => {
    const side = i % 2 ? 1 : -1;
    return { x: side * (1.3 + dice() * 0.45), y: (side < 0 ? 0.42 : 0.12) + (dice() - 0.5) * 0.5, z: -5.2 - i * 1.08, turn: -side * (0.12 + dice() * 0.3), lean: (dice() - 0.5) * 0.14, beat: dice() * 6.28 };
  });

  // -- state ------------------------------------------------------------------------------------------------------------------
  let s = 0, goal = 0, W = 1, H = 1, ratio = 1, going = false, frame = 0, before = 0, clock = 0, ready = false, dead = false;
  let sx = 0, sy = 0, px = 0, py = 0, slow = 0, count = 0, cols = 6, shown = F, gap = 1.36, tall = 1.86, gridDist = 15, gridY = 0;
  const target = new THREE.Vector3(), eye = new THREE.Vector3(), p = new THREE.Vector3(), away = new THREE.Vector3(), spin = new THREE.Quaternion(), euler = new THREE.Euler();
  const portrait = () => W / H < 0.95;

  const along = (track: [number, number][], at: number) => { for (let i = 1; i < track.length; i++) if (at <= track[i][0]) return at <= track[i - 1][0] ? track[i - 1][1] : lerp(track[i - 1][1], track[i][1], (at - track[i - 1][0]) / (track[i][0] - track[i - 1][0])); return track[track.length - 1][1]; };
  const mechanism = () => {
    const k = along(SHUT, s), turn = THROW * k, sunTurn = (-turn * RING) / SUN;
    wheel.rotation.z = pinion.rotation.z = sunTurn;
    for (const { m, a } of planets) m.rotation.z = planetPhase(a, sunTurn);
    cam.rotation.z = turn;
    const r = OUT + (IN - OUT) * k;
    for (let i = 0; i < BOLTS; i++) {
      const at = (i / BOLTS) * Math.PI * 2;
      bolts.setMatrixAt(i, spoke(at, r + 0.2, -0.15));
      pins.setMatrixAt(i, m4.makeTranslation(r * Math.cos(at), r * Math.sin(at), -0.2)); // each pin sits in its slot
    }
    bolts.instanceMatrix.needsUpdate = pins.instanceMatrix.needsUpdate = true;
    covers.forEach(({ g, mid }, i) => {
      const t = between(s, 1.25 + (i % 3) * 0.07, 1.85 + (i % 3) * 0.07, 3.14 + (i % 3) * 0.05, 3.55 + (i % 3) * 0.05), out = 0.62 * t + 1.5 * between(s, 2.25, 2.8, 3.1, 3.4);
      g.position.set(Math.cos(mid) * out, Math.sin(mid) * out, 0.95 * Math.sin((t * Math.PI) / 2));
      g.rotation.set(-Math.sin(mid) * 0.2 * t, Math.cos(mid) * 0.2 * t, 0);
    });
    const open = smoothstep(s, 3.6, 4.5);
    swing.rotation.y = -degToRad(106) * open * open * (3 - 2 * open);
  };

  // The files are see-through while they come and go, so they are drawn from back to front.
  const depth = new Float32Array(F), order = DOCS.map((_, i) => i), moves = DOCS.map(() => new THREE.Matrix4()), states = DOCS.map(() => new THREE.Vector4());
  const arrange = () => {
    const fly = (i: number) => smoothstep(s, 6.22 + (i % 5) * 0.03, 6.86 + (i % 4) * 0.03), n = Math.ceil(shown / cols), high = portrait();
    for (let i = 0; i < F; i++) {
      const h = homes[i], t = fly(i), here = i < shown, c = i % cols, r = Math.floor(i / cols);
      const gx = (c - (cols - 1) / 2) * gap, gy = gridY + ((n - 1) / 2 - r) * tall, calm = 1 - t, wave = o.still ? 0 : clock;
      // The way to its place in the grid is worked out as the eye sees it (a direction and a depth), so that files never pile up in the middle.
      const past = camera.position.z - h.z, d0 = t > 0 ? Math.max(past, 2.4) : past, d1 = camera.position.z - GRID, d = t > 0 ? Math.exp(lerp(Math.log(d0), Math.log(d1), t)) : past;
      const hx = high ? h.x * 0.42 : h.x, hy = high ? h.y * 1.7 - 0.3 : h.y, f = high ? 0.9 : 0;
      p.set(lerp((hx - camera.position.x) / d0, (gx - camera.position.x) / d1, t) * d + camera.position.x, lerp((hy + Math.sin(wave * 0.5 + h.beat) * 0.07 * calm - camera.position.y) / d0, (gy - camera.position.y) / d1, t) * d + camera.position.y, camera.position.z - d);
      spin.setFromEuler(euler.set(h.lean * calm, (h.turn + Math.sin(wave * 0.31 + h.beat) * 0.07) * calm, h.lean * 0.4 * calm));
      m4.compose(p, spin, eye.setScalar(1));
      moves[i].copy(m4);
      depth[i] = camera.position.z - p.z;
      const open = smoothstep(s, 5.25 + i * 0.024, 5.62 + i * 0.024), seen = smoothstep(past, 1.7 + f, 2.7 + f), near = t > 0 ? Math.max(seen, smoothstep(t, 0.02, 0.16)) : seen;
      states[i].set(i, open, (here ? 1 : 1 - smoothstep(t, 0, 0.5)) * near * smoothstep(s, 3.4, 3.9), i % 4);
      p.y -= 0.07; p.z -= 0.02;
      shades.setMatrixAt(i, m4.compose(p, spin, eye.setScalar(here ? 1 : 0.0001)));
    }
    order.sort((a, b) => depth[b] - depth[a] || a - b).forEach((i, k) => { files.setMatrixAt(k, moves[i]); const v = states[i]; state.setXYZW(k, v.x, v.y, v.z, v.w); });
    shade.opacity = smoothstep(s, 6.75, 6.98) * 0.55;
    files.instanceMatrix.needsUpdate = shades.instanceMatrix.needsUpdate = state.needsUpdate = true;
    files.visible = s > 3.4;
    shades.visible = shade.opacity > 0.01;
  };

  const aim = () => {
    mechanism();
    const i = clamp(Math.floor(s), 0, POSES.length - 1), j = Math.min(i + 1, POSES.length - 1), t = smoothstep(s - i, i === 4 ? 0 : 0.1, i === 4 ? 1 : 0.94), a = POSES[i], b = POSES[j], high = portrait();
    const far = (x: Pose) => (x.at[2] === GRID ? gridDist : x.dist * (high ? (x === POSES[0] ? Math.max(1.42, 0.9 * (H / W)) : x.fov > 45 ? 1.12 : 1.42) : 1));
    const deep = (x: Pose) => (high && x === POSES[6] ? -9 : x.at[2]); // a narrow picture stays further from the bright end of the hall
    target.set(a.at[0], a.at[1], deep(a)).lerp(p.set(b.at[0], b.at[1], deep(b)), t);
    const inside = smoothstep(s, 4.4, 5), dist = Math.exp(lerp(Math.log(far(a)), Math.log(far(b)), t)), around = lerp(a.around, b.around, t), above = lerp(a.above, b.above, t);
    const free = 1 - smoothstep(s, 6.3, 6.9), az = degToRad(around + sx * 3.4 * free * (1 - inside * 0.5)), el = degToRad(above + sy * 2.4 * free * (1 - inside * 0.5));
    away.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(dist);
    camera.position.copy(target).add(away);
    camera.lookAt(target);
    camera.fov = lerp(a.fov, b.fov, t);
    // Room for the words: the picture moves aside.
    const last = smoothstep(s, 6.3, 6.95), hero = 1 - smoothstep(s, 0, 0.9);
    const toX = high ? 0 : lerp(lerp(-0.18, -0.21, hero), -0.09, inside) * (1 - last), toY = high ? lerp(0.16, 0.2, hero) * (1 - last) : 0;
    camera.setViewOffset(W, H, toX * W, toY * H, W, H);
    camera.updateProjectionMatrix();

    fog.density = 0.052 * inside * (1 - smoothstep(s, 6.55, 6.8));
    look.air.value = 0.05 * inside * (1 - smoothstep(s, 6.3, 6.6));
    look.light.value = lerp(0.93, 1, last);
    scene.environmentIntensity = lerp(0.92, 0.34, inside);
    if (!o.still) scene.environmentRotation.y = Math.sin(clock * 0.22) * 0.16 + sx * 0.12;
    sun.intensity = lerp(2.5, 0.25, inside);
    outside.visible = swing.visible = s < 5.6;
    hall.visible = s > 3.55 && s < 6.98;
    night.visible = !hall.visible;
    lamp.position.set(0.4, 1.1, camera.position.z - 3.2);
    lamp.intensity = 26 * inside * (1 - last);
    arrange();
  };

  const tell = () => {
    const out: Label[] = [], put = (i: number, show: number, tone: Label["tone"], text: string) => {
      if (show < 0.03) return;
      p.set(0, -0.7, 0).applyMatrix4(moves[i]);
      const deep = -eye.copy(p).applyMatrix4(camera.matrixWorldInverse).z;
      if (deep < 1.4) return;
      p.project(camera);
      if (Math.abs(p.x) > 1.1 || Math.abs(p.y) > 1.05) return;
      out.push({ text, x: ((p.x + 1) / 2) * W, y: ((1 - p.y) / 2) * H, show, tone, width: (H / 2 / Math.tan(degToRad(camera.fov / 2)) / deep) * 1.24 });
    };
    const names = smoothstep(s, 6.86, 7);
    if (names > 0.03) for (let i = 0; i < shown; i++) put(i, names, "clear", DOCS[i].name);
    else if (s > 4.7 && s < 6.35) for (let i = 0; i < F; i++) {
      const f = portrait() ? 0.9 : 0, d = camera.position.z - homes[i].z, show = between(d, 2.4 + f, 3 + f, 4.6 + f, 5.4 + f) * between(s, 4.75, 5, 6.15, 6.3);
      const open = states[i].y;
      if (f && open > 0.5) continue; // no room for them on a phone
      put(i, show, open > 0.5 ? "clear" : "cipher", open > 0.5 ? DOCS[i].name : hidden[i]);
    }
    o.onFrame(out);
  };

  const render = () => { aim(); renderer.render(scene, camera); tell(); };
  const tick = (now: number) => {
    if (!going) return;
    frame = requestAnimationFrame(tick);
    const step = Math.min(0.05, (now - before) / 1000 || 0.016);
    before = now;
    clock += step;
    s = damp(s, goal, 5.5, step);
    if (Math.abs(s - goal) < 0.0004) s = goal;
    sx = damp(sx, px, 3, step);
    sy = damp(sy, py, 3, step);
    if (step > 0.024) slow++;
    if (++count >= 90) { if (slow > 40 && ratio > 1) { ratio = Math.max(1, ratio - 0.35); resize(); } slow = count = 0; }
    render();
  };
  const resize = () => {
    const r = canvas.getBoundingClientRect();
    W = Math.max(1, r.width);
    H = Math.max(1, r.height);
    renderer.setPixelRatio(Math.min(devicePixelRatio, ratio));
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    // The files fill the room above the words, with their names below them.
    const high = portrait();
    cols = high ? 3 : W / H < 1.3 ? 5 : 6;
    shown = high ? 9 : cols * Math.min(3, Math.floor(F / cols));
    const n = shown / cols, wide = cols * gap, up = n * tall, upper = high ? 0.12 : 0.13, lower = high ? 0.66 : 0.76;
    const view = Math.max(up / (lower - upper), wide / 0.9 / (W / H)); // the height of the picture at the distance of the files
    gridDist = view / 2 / Math.tan(degToRad(15));
    gridY = (0.5 - (upper + lower) / 2) * view + 0.12;
    if (ready && !going && !dead) render();
  };
  ratio = Math.min(devicePixelRatio, 2);
  resize();
  aim();
  outside.visible = swing.visible = hall.visible = files.visible = shades.visible = true;
  await renderer.compileAsync(scene, camera);
  for (const t of [look.clear.value, look.cipher.value, lathe.rough]) { renderer.initTexture(t); await breathe(); }
  ready = true;
  render();
  o.onReady();
  return {
    set(v, now) { goal = v; if (now || o.still || !going) { s = v; if (ready) render(); } },
    pointer(x, y) { if (!o.still) [px, py] = [x, y]; },
    resize,
    run(on) {
      if (on === going) return;
      if (on && o.still) return render();
      going = on;
      if (on) { before = performance.now(); frame = requestAnimationFrame(tick); } else cancelAnimationFrame(frame);
    },
    dispose() { dead = true; going = false; cancelAnimationFrame(frame); for (const x of junk) x.dispose(); },
  };
}
