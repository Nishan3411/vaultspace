import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { front as flat, brushing, glow, turned } from "./parts";
import { gallery, stage } from "./stage";

export type Fate = "shut" | "partly" | "open";
export interface Boxes {
  set(fates: Fate[], broken: boolean): void;
  pointer(x: number, y: number): void;
  dispose(): void;
}
const { damp, degToRad, smoothstep } = THREE.MathUtils;
const VIEW = 26, WIDE = 2.1, HIGH = 2.6, DEEP = 1.7, GAP = 0.62;

/** What lies in the three boxes: pictures and papers, name plates, and a list of times. */
function contents(kind: number): HTMLCanvasElement {
  const c = document.createElement("canvas"), g = c.getContext("2d")!;
  c.width = 380;
  c.height = 480;
  g.fillStyle = "#f7f4ee";
  g.fillRect(0, 0, 380, 480);
  const line = (x: number, y: number, w: number, h = 9, colour = "#9a978f") => { g.fillStyle = colour; g.fillRect(x, y, w, h); };
  if (kind === 0) {
    const sky = g.createLinearGradient(0, 30, 0, 270);
    sky.addColorStop(0, "#c8d5d8"); sky.addColorStop(0.62, "#eadcc4"); sky.addColorStop(0.63, "#61808a"); sky.addColorStop(1, "#2d4a55");
    g.fillStyle = sky; g.fillRect(30, 30, 320, 240);
    g.fillStyle = "#e9b872"; g.beginPath(); g.arc(238, 150, 22, 0, 7); g.fill();
    g.fillStyle = "#2b3532"; g.beginPath(); g.moveTo(30, 200); g.lineTo(120, 120); g.lineTo(196, 182); g.lineTo(196, 200); g.fill();
    for (let i = 0; i < 7; i++) line(30, 306 + i * 21, [320, 300, 320, 250, 320, 310, 160][i]);
  } else if (kind === 1) {
    g.font = '600 27px "Manrope Variable", sans-serif';
    ["Passport.pdf", "Lease 2031.pdf", "Letters", "Harbour.jpg", "Budget.csv", "Will.pdf", "Garden", "Voice note.m4a"].forEach((t, i) => { g.fillStyle = i % 3 === 2 ? "#ba9865" : "#6f7572"; g.fillRect(30, 36 + i * 54, 26, 26); g.fillStyle = "#171a18"; g.fillText(t, 74, 58 + i * 54); });
  } else {
    g.font = '500 23px "IBM Plex Mono", monospace';
    ["2.4 MB  09:14", "118 KB  09:15", "40 B    11:02", "7.9 MB  18:40", "2 people", "1 link", "3.1 MB  22:07", "64 B    22:08"].forEach((t, i) => { g.fillStyle = "#171a18"; g.fillText(t, 34, 62 + i * 54); line(30, 78 + i * 54, 320, 2, "#d9d3c8"); });
  }
  return c;
}

/** Three deposit boxes in a wall. Each door does what happens to that part of the vault. */
export async function boxes(canvas: HTMLCanvasElement, first: [Fate[], boolean], o: { still: boolean; onLost(): void }): Promise<Boxes> {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(VIEW, 1, 1, 100);
  const world = stage(canvas, { shadows: true, onLost: o.onLost, frame: (dt) => frame(dt), size: (w, h) => { camera.aspect = w / h; } }), keep = world.keep;
  world.renderer.setClearColor(0xf5f3ef);
  scene.environment = keep(gallery(world.renderer)).texture;
  scene.environmentIntensity = 0.9;
  await document.fonts.load('600 27px "Manrope Variable"').catch(() => {});
  const sun = new THREE.DirectionalLight(0xfffaf3, 2.4);
  sun.position.set(-4, 6.5, 9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 4, bottom: -4, near: 1, far: 24 });
  sun.shadow.normalBias = 0.02;
  sun.shadow.radius = 4;
  scene.add(sun);
  const lathe = brushing(512);
  keep(lathe.rough); keep(lathe.way);
  const metal = (color: number, roughness: number) => keep(new THREE.MeshStandardMaterial({ color, roughness, metalness: 1 }));
  const titanium = keep(new THREE.MeshPhysicalMaterial({ color: 0xb9bcbb, metalness: 1, roughness: 0.66, roughnessMap: lathe.rough, anisotropy: 0.8, anisotropyMap: lathe.way })), steel = metal(0x7d8385, 0.42), dark = metal(0x2b302d, 0.5), polished = metal(0xdadcd9, 0.16), brass = metal(0xc89f63, 0.24);
  const add = (to: THREE.Object3D, g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) => { const mesh = new THREE.Mesh(g, m); mesh.position.set(x, y, z); mesh.castShadow = mesh.receiveShadow = true; to.add(mesh); return mesh; };

  // The wall is ivory, as at the big door. The boxes are let into it.
  const three = [0, 1, 2], total = 3 * WIDE + 2 * GAP, wall = new THREE.Shape([new THREE.Vector2(-20, -9), new THREE.Vector2(20, -9), new THREE.Vector2(20, 9), new THREE.Vector2(-20, 9)]);
  const mids = three.map((i) => -total / 2 + WIDE / 2 + i * (WIDE + GAP));
  for (const x of mids) wall.holes.push(new THREE.Path([new THREE.Vector2(x - WIDE / 2, -HIGH / 2), new THREE.Vector2(x - WIDE / 2, HIGH / 2), new THREE.Vector2(x + WIDE / 2, HIGH / 2), new THREE.Vector2(x + WIDE / 2, -HIGH / 2)]));
  add(scene, keep(new THREE.ShapeGeometry(wall)), keep(new THREE.MeshStandardMaterial({ color: 0xeae8e4, roughness: 0.94 }))).castShadow = false;
  const beam = (w: number, h: number, d: number, r = 0.02) => keep(new RoundedBoxGeometry(w, h, d, 3, r));
  const upright = beam(0.12, HIGH + 0.12, 0.2), across = beam(WIDE + 0.12, 0.12, 0.2), leaf = beam(WIDE - 0.14, HIGH - 0.14, 0.2, 0.035), panel = keep(flat(new THREE.PlaneGeometry(WIDE - 0.42, HIGH - 0.42), 1.4));
  const rim = keep(turned([[0.36, 0.05], [0.4, 0.09], [0.44, 0.05], [0.4, 0.01], [0.36, 0.05]], 64)), hub = keep(turned([[0, 0.2], [0.07, 0.2], [0.1, 0.17], [0.1, 0.02], [0.15, 0]], 32)), spoke = keep(new THREE.CylinderGeometry(0.022, 0.03, 0.34, 16).translate(0, 0.22, 0)), bolt = keep(turned([[0, 0.2], [0.05, 0.2], [0.065, 0.18], [0.065, -0.2]], 24).rotateY(Math.PI / 2)), pin = keep(new THREE.CylinderGeometry(0.07, 0.07, 0.42, 24));
  const side = keep(new THREE.PlaneGeometry(1, 1)), lining = keep(new THREE.MeshStandardMaterial({ color: 0x1b1f1d, roughness: 0.7, metalness: 0.4, side: THREE.DoubleSide })), halo = keep(glow([[0, "rgba(255,226,180,.95)"], [0.5, "rgba(255,206,150,.32)"], [1, "rgba(255,200,140,0)"]])), sheet = keep(new THREE.PlaneGeometry(1.24, 1.56)), lamp = keep(new THREE.SphereGeometry(0.05, 20, 14));
  const list = three.map((i) => {
    const root = new THREE.Group(), swing = new THREE.Group(), wheel = new THREE.Group(), x = mids[i];
    root.position.x = x;
    scene.add(root);
    for (const s of [-1, 1]) { add(root, upright, steel, (s * WIDE) / 2, 0, 0.05); add(root, across, steel, 0, (s * HIGH) / 2, 0.05); }
    const face = (w: number, h: number, px: number, py: number, pz: number, rx: number, ry: number) => { const m = add(root, side, lining, px, py, pz); m.scale.set(w, h, 1); m.rotation.set(rx, ry, 0); m.castShadow = false; };
    face(WIDE, HIGH, 0, 0, -DEEP, 0, 0);
    for (const s of [-1, 1]) { face(DEEP, HIGH, (s * WIDE) / 2, 0, -DEEP / 2, 0, Math.PI / 2); face(WIDE, DEEP, 0, (s * HIGH) / 2, -DEEP / 2, Math.PI / 2, 0); }
    const light = keep(new THREE.MeshBasicMaterial({ map: halo, transparent: true, depthWrite: false, opacity: 0, toneMapped: false })), shine = add(root, side, light, 0, 0.1, -DEEP + 0.02);
    shine.scale.set(WIDE * 1.7, HIGH * 1.5, 1);
    shine.castShadow = shine.receiveShadow = false;
    const map = keep(new THREE.CanvasTexture(contents(i)));
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    const papers = new THREE.Group(), paper = keep(new THREE.MeshStandardMaterial({ map, roughness: 0.85, side: THREE.DoubleSide })), blank = keep(new THREE.MeshStandardMaterial({ color: 0xece7dd, roughness: 0.9, side: THREE.DoubleSide }));
    for (let k = 2; k >= 0; k--) { const m = add(papers, sheet, k ? blank : paper, k * 0.05, k * 0.045, -k * 0.09); m.rotation.z = (k - 1) * -0.03; }
    papers.position.z = -1.1;
    root.add(papers);
    // The door hangs on the left. Its bolts stand out to the right.
    swing.position.set(-WIDE / 2 + 0.07, 0, 0.12);
    root.add(swing);
    const w = WIDE - 0.14, body = new THREE.Group();
    body.position.x = w / 2;
    swing.add(body);
    add(body, leaf, steel);
    add(body, panel, titanium, 0, 0, 0.102).castShadow = false;
    add(body, panel, dark, 0, 0, -0.102).rotation.y = Math.PI;
    for (const y of [-0.85, 0.85]) add(swing, pin, dark, 0, y, 0.08);
    wheel.position.set(0.1, 0, 0.12);
    add(wheel, rim, polished);
    add(wheel, hub, brass);
    for (const a of [-28, 28, 180]) add(wheel, spoke, polished, 0, 0, 0.05).rotation.z = degToRad(a);
    body.add(wheel);
    const bolts = [-0.75, 0, 0.75].map((y) => add(body, bolt, polished, w / 2, y, 0));
    const signal = keep(new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.4, emissive: 0x000000 }));
    add(root, lamp, signal, 0, HIGH / 2 + 0.2, 0.04);
    return { root, swing, wheel, bolts, light, papers, signal, open: 0, speed: 0, out: 0, turn: 0 };
  });
  const COLOUR = { shut: new THREE.Color(0x3f8a72), partly: new THREE.Color(0xd9952b), open: new THREE.Color(0xc8322a) }, OPEN = { shut: 0, partly: 0.3, open: 1 };
  let [fates, broken] = first, sx = 0, sy = 0, px = 0, py = 0, age = 0;
  const frame = (dt: number): boolean => {
    age += dt;
    sx = damp(sx, px, 4, dt);
    sy = damp(sy, py, 4, dt);
    let moving = Math.abs(sx - px) + Math.abs(sy - py) > 0.004 || age < 1;
    list.forEach((b, i) => {
      const goal = age < 0.4 + i * 0.16 && !o.still ? b.open : OPEN[fates[i]];
      // First the wheel draws the bolts, then the door moves. To close, the other way round.
      const wheel = goal > 0.01 || b.open > 0.03 ? 1 : 0;
      b.turn = o.still ? wheel : damp(b.turn, wheel, 7, dt);
      const free = o.still || b.turn > 0.72 || goal < b.open ? goal : b.open;
      if (o.still) b.open = free; else { b.speed += ((free - b.open) * 34 - b.speed * 8.5) * dt; b.open += b.speed * dt; if (b.open < 0) { b.open = 0; b.speed *= -0.25; } }
      const slide = smoothstep(b.open, 0.55, 1);
      b.out = o.still ? slide : damp(b.out, slide, 5, dt);
      if (Math.abs(b.turn - wheel) + Math.abs(b.open - goal) + Math.abs(b.speed) + Math.abs(b.out - slide) > 0.004) moving = true;
      b.swing.rotation.y = -degToRad(107) * b.open;
      b.wheel.rotation.z = -degToRad(200) * b.turn;
      for (const s of b.bolts) s.position.x = (WIDE - 0.14) / 2 - 0.13 * b.turn;
      b.light.opacity = Math.min(1, b.open * 2.4);
      b.papers.position.set(0.14 * b.out, -0.06 * b.out, -1.1 + 1.6 * b.out);
      b.papers.rotation.set(-0.06 * b.out, -0.14 * b.out, 0);
      b.papers.visible = b.open > 0.01;
      b.signal.color.copy(COLOUR[fates[i]]).multiplyScalar(0.4);
      b.signal.emissive.copy(COLOUR[fates[i]]);
      // Whoever changes the app does not need the doors: the whole block comes out of the wall.
      const push = broken ? 0.5 : 0;
      b.root.position.z = o.still ? push : damp(b.root.position.z, push, 5, dt);
      if (Math.abs(b.root.position.z - push) > 0.004) moving = true;
    });
    const tan = Math.tan(degToRad(VIEW / 2)), d = Math.max((total + 1.5) / 2 / (tan * camera.aspect), (HIGH + 1.1) / 2 / tan) + 0.7, az = degToRad(5 + sx * 9), el = degToRad(9 - sy * 6);
    camera.position.set(Math.sin(az) * Math.cos(el) * d, Math.sin(el) * d, Math.cos(az) * Math.cos(el) * d);
    camera.lookAt(-0.16, -0.12, 0.2);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    world.renderer.render(scene, camera);
    return !o.still && moving;
  };
  await world.open(scene, camera);
  return {
    set(next, all) { fates = next; broken = all; world.wake(); },
    pointer(x, y) { if (o.still) return; px = x; py = y; world.wake(); },
    dispose: () => world.dispose(),
  };
}
