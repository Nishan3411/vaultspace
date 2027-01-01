import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { glow, merge } from "./parts";
import { gallery, stage } from "./stage";

/** One small door: its middle and size in pixels of the canvas, and what it says about its file. */
export interface Place { x: number; y: number; w: number; h: number; tint: string; shared: boolean; link: boolean }
export interface Wall {
  /** The door under the pointer, or -1. */
  point(i: number): void;
  pointer(x: number, y: number): void;
  /** The page has moved the doors. */
  fit(): void;
  dispose(): void;
}
const { damp, degToRad } = THREE.MathUtils;
/** The eye is this many pixels in front of the wall. The front of the wall keeps the measure of the page. */
const EYE = 1450, GAP = 6, SWING = 101;

/** The face of a small door: steel brushed across, brighter where the lamp is, four screws and a keyhole. */
function face(wide: number, high: number): HTMLCanvasElement {
  const c = document.createElement("canvas"), g = c.getContext("2d")!, k = 6, w = (c.width = Math.round(wide * k)), h = (c.height = Math.round(high * k));
  const light = g.createLinearGradient(0, 0, w * 0.8, h * 1.2);
  light.addColorStop(0, "#f4f5f2"); light.addColorStop(0.32, "#c3c8c4"); light.addColorStop(0.5, "#dfe2de"); light.addColorStop(0.72, "#9da39f"); light.addColorStop(1, "#737a76");
  g.fillStyle = light; g.fillRect(0, 0, w, h);
  let seed = 23;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < h * 2.2; i++) { g.fillStyle = chance() > 0.5 ? `rgba(255,255,255,${chance() * 0.13})` : `rgba(20,26,23,${chance() * 0.13})`; g.fillRect(chance() * w - w * 0.3, chance() * h, w * (0.2 + chance() * 0.8), 1); }
  // The raised middle throws a soft edge.
  g.strokeStyle = "rgba(18,24,21,.5)"; g.lineWidth = k * 0.9; g.strokeRect(9.4 * k, 4.4 * k, w - 14.8 * k, h - 8.8 * k);
  g.strokeStyle = "rgba(255,255,255,.55)"; g.lineWidth = k * 0.4; g.strokeRect(10.4 * k, 5.4 * k, w - 16.8 * k, h - 10.8 * k);
  const dot = (x: number, y: number, r: number, colour: string) => { g.fillStyle = colour; g.beginPath(); g.arc(x * k, y * k, r * k, 0, 7); g.fill(); };
  if (wide > 40) for (const x of [13.4, wide - 8.6]) for (const y of [8.4, high - 8.4]) { dot(x, y, 1.15, "rgba(20,26,23,.6)"); dot(x - 0.2, y - 0.25, 0.75, "rgba(255,255,255,.55)"); }
  const kx = wide - 9, ky = high / 2 + Math.min(9, high * 0.23);
  dot(kx, ky, 1.1, "#101412"); g.fillRect((kx - 0.45) * k, ky * k, 0.9 * k, 2.6 * k);
  return c;
}

/**
 * Many deposit boxes, one per file. The page lays them out, and `read` says where they are.
 * The picture moves like a window: whatever lies in the plane of the wall stays under its text, and only depth shifts.
 */
export async function wall(canvas: HTMLCanvasElement, read: () => Place[], ground: string, o: { still: boolean; arrive: boolean; onLost(): void }): Promise<Wall> {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(30, 1, 40, 3000);
  const world = stage(canvas, { shadows: true, onLost: o.onLost, frame: (dt) => frame(dt), size: (w, h) => lay(w, h) }), keep = world.keep;
  world.renderer.setClearColor(ground);
  scene.environment = keep(gallery(world.renderer)).texture;
  scene.environmentIntensity = 0.8;
  const sun = new THREE.DirectionalLight(0xfff6ea, 2.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.normalBias = 0.7;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);

  let places = read();
  const n = places.length, dark = new THREE.Color("#14181a"), white = new THREE.Color("#f1efea"), plain = new THREE.Color("#4a514e"), c = new THREE.Color();
  const metal = (color: number, roughness: number, metalness = 1) => keep(new THREE.MeshStandardMaterial({ color, roughness, metalness }));
  const blank = new THREE.BufferGeometry();
  const many = (m: THREE.Material, shadow = true) => { const mesh = new THREE.InstancedMesh(blank, m, n); mesh.frustumCulled = false; mesh.castShadow = mesh.receiveShadow = shadow; scene.add(mesh); return keep(mesh); };
  const shine = keep(glow([[0, "#fff"], [0.55, "#8d8d8d"], [1, "#2a2a2a"]]));
  const cells = many(metal(0x3c4341, 0.62, 0.75)), backs = many(keep(new THREE.MeshBasicMaterial({ map: shine, toneMapped: false })), false), rims = many(metal(0xffffff, 0.45, 0.35));
  const skin = keep(new THREE.MeshStandardMaterial({ roughness: 0.38, metalness: 0.82 })), leaves = many(skin), stripes = many(metal(0xffffff, 0.42, 0.12)), knobs = many(metal(0xffffff, 0.22)), papers = many(metal(0xf2ece0, 0.85, 0));
  cells.castShadow = false;
  const tint = places.map((p) => new THREE.Color(p.tint));
  let seed = 7;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  places.forEach((p, i) => {
    rims.setColorAt(i, p.shared ? white : plain);
    leaves.setColorAt(i, c.set("#bcc3bf").multiplyScalar(0.84 + chance() * 0.26)); // no two doors have aged alike
    stripes.setColorAt(i, tint[i]!);
    knobs.setColorAt(i, c.set(p.link ? "#e0b469" : "#c9cdca"));
  });

  // -- shapes, made for the size the page gives a box ---------------------------------------------------------------------
  let w = 0, h = 0, wide = 1, high = 1, deep = 30, built: THREE.BufferGeometry[] = [];
  const ring = (ow: number, oh: number, iw: number, ih: number, depth: number, z: number) => {
    const s = new THREE.Shape([[-ow, -oh], [ow, -oh], [ow, oh], [-ow, oh]].map(([x, y]) => new THREE.Vector2(x! / 2, y! / 2)));
    s.holes.push(new THREE.Path([[-iw, -ih], [-iw, ih], [iw, ih], [iw, -ih]].map(([x, y]) => new THREE.Vector2(x! / 2, y! / 2))));
    return new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: 1 }).translate(0, 0, z);
  };
  const shape = () => {
    for (const g of built) g.dispose();
    deep = h * 1.5;
    const lw = w - 1.4, lh = h - 1.4;
    const leaf = merge([new RoundedBoxGeometry(lw, lh, 3.4, 2, 0.9).translate(lw / 2, 0, 0.4), new RoundedBoxGeometry(lw - 14, lh - 8, 1.6, 2, 0.7).translate(lw / 2 + 3, 0, 2.2)]);
    const p = leaf.attributes.position!, uv = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) { uv[i * 2] = p.getX(i) / lw; uv[i * 2 + 1] = p.getY(i) / lh + 0.5; }
    leaf.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    skin.map?.dispose();
    skin.map = new THREE.CanvasTexture(face(lw, lh));
    skin.map.colorSpace = THREE.SRGBColorSpace;
    skin.map.anisotropy = 8;
    built = [
      (cells.geometry = ring(w + GAP, h + GAP, w, h, deep, -deep)),
      (backs.geometry = new THREE.PlaneGeometry(w, h).translate(0, 0, -deep + 0.5)),
      (rims.geometry = ring(w + 2.6, h + 2.6, w - 0.4, h - 0.4, 1.8, 0)),
      (leaves.geometry = leaf),
      (stripes.geometry = new RoundedBoxGeometry(4, lh - 5, 1.8, 2, 0.6).translate(4.6, 0, 2.4)),
      (knobs.geometry = new THREE.CylinderGeometry(1.9, 2.5, 3.4, 20).rotateX(Math.PI / 2).translate(0, 0, 4.4)),
      (papers.geometry = new THREE.PlaneGeometry(w * 0.62, h * 0.74)),
    ];
  };
  const m = new THREE.Matrix4(), part = new THREE.Matrix4(), pos = new THREE.Vector3(), turn = new THREE.Quaternion(), size = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0), tilt = new THREE.Euler();
  const open = new Float32Array(n), speed = new Float32Array(n), out = new Float32Array(n), wait = new Float32Array(n), near = new Float32Array(n);
  const flat = [cells, rims, backs], moved = [leaves, stripes, knobs, papers];
  let at = -1, px = 0, py = 0, sx = 0, sy = 0, age = o.arrive && !o.still ? 0 : 9;
  if (age === 0) open.fill(0.92);

  const pose = (i: number) => {
    const p = places[i]!, x = p.x - wide / 2, y = high / 2 - p.y;
    m.compose(pos.set(x - w / 2 + 0.7, y, 0.6), turn.setFromAxisAngle(up, -degToRad(SWING) * open[i]!), size.set(1, 1, 1));
    leaves.setMatrixAt(i, m);
    stripes.setMatrixAt(i, m);
    const k = p.link ? 1.6 : 1;
    knobs.setMatrixAt(i, part.makeScale(k, k, 1).setPosition(w - 9, 0, 0).premultiply(m));
    papers.setMatrixAt(i, m.compose(pos.set(x + 2, y - 1 + out[i]! * 2, -deep * 0.55 + out[i]! * (deep * 0.55 + 9)), turn.setFromEuler(tilt.set(-0.1 * out[i]!, -0.16 * out[i]!, 0.03)), size.setScalar(open[i]! > 0.01 ? 1 : 0)));
    backs.setColorAt(i, c.copy(dark).lerp(tint[i]!, Math.min(1, open[i]! * 1.7)));
  };
  /** The page has been laid out anew. */
  const lay = (cw: number, ch: number) => {
    wide = cw;
    high = ch;
    places = read();
    const first = places[0];
    if (!first || places.length !== n) return;
    if (first.w !== w || first.h !== h) { w = first.w; h = first.h; shape(); }
    places.forEach((p, i) => {
      m.makeTranslation(p.x - wide / 2, high / 2 - p.y, 0);
      for (const f of flat) f.setMatrixAt(i, m);
      wait[i] = 0.35 + (p.x / wide) * 0.75 + (p.y / high) * 0.3 + (i * 0.618 % 1) * 0.14;
      pose(i);
    });
    for (const f of [...flat, ...moved]) f.instanceMatrix.needsUpdate = true;
    if (backs.instanceColor) backs.instanceColor.needsUpdate = true;
    sun.position.set(-wide * 0.18 - 160, high * 0.3 + 330, 620);
    Object.assign(sun.shadow.camera, { left: -wide * 0.62, right: wide * 0.62, top: high * 0.72, bottom: -high * 0.72, near: 10, far: 2600 });
    sun.shadow.camera.updateProjectionMatrix();
    aim();
  };
  /** Whom the pointer moves: the door under it, and its neighbours a little. */
  const aim = () => {
    const p = places[at];
    for (let i = 0; i < n; i++) {
      const q = places[i]!;
      near[i] = !p ? 0 : i === at ? 1 : 0.3 * Math.exp(-(((q.x - p.x) / (w * 1.5)) ** 2) - ((q.y - p.y) / (h * 1.9)) ** 2);
      if (near[i]! < 0.015) near[i] = 0;
    }
  };
  const frame = (dt: number): boolean => {
    age += dt;
    sx = damp(sx, px, 4, dt);
    sy = damp(sy, py, 4, dt);
    let moving = Math.abs(sx - px) + Math.abs(sy - py) > 0.004 || age < 1.7, touched = false;
    for (let i = 0; i < n; i++) {
      const goal = age < wait[i]! ? Math.max(0.92, near[i]!) : near[i]!, slip = i === at ? Math.max(0, (open[i]! - 0.45) / 0.55) : 0;
      if (Math.abs(goal - open[i]!) + Math.abs(speed[i]!) + Math.abs(slip - out[i]!) < 0.002) continue;
      if (o.still) { open[i] = goal; out[i] = slip; }
      else {
        speed[i]! += ((goal - open[i]!) * 130 - speed[i]! * 15) * dt;
        open[i]! += speed[i]! * dt;
        if (open[i]! < 0) { open[i] = 0; speed[i]! *= -0.3; if (Math.abs(speed[i]!) < 0.06) speed[i] = 0; }
        out[i] = damp(out[i]!, slip, 9, dt);
      }
      pose(i);
      moving = touched = true;
    }
    if (touched) { for (const f of moved) f.instanceMatrix.needsUpdate = true; if (backs.instanceColor) backs.instanceColor.needsUpdate = true; }
    // A window, not a turntable: the edges of the picture stay where they are in the plane of the wall.
    const ex = sx * 210, ey = 60 - sy * 130, k = camera.near / EYE;
    camera.position.set(ex, ey, EYE);
    camera.projectionMatrix.makePerspective((-wide / 2 - ex) * k, (wide / 2 - ex) * k, (high / 2 - ey) * k, (-high / 2 - ey) * k, camera.near, camera.far);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    camera.updateMatrixWorld();
    world.renderer.render(scene, camera);
    return !o.still && moving;
  };
  keep({ dispose: () => { for (const g of built) g.dispose(); blank.dispose(); skin.map?.dispose(); } });
  lay(canvas.clientWidth, canvas.clientHeight);
  await world.open(scene, camera);
  return {
    point(i) { if (i === at) return; at = i; aim(); world.wake(); },
    pointer(x, y) { if (o.still) return; px = x; py = y; world.wake(); },
    fit: () => world.fit(),
    dispose: () => world.dispose(),
  };
}
