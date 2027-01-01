import * as THREE from "three";
import { gallery, stage } from "./stage";

export interface Tiles {
  /** What stands on the front of the tiles, one sign each, and on their back. */
  write(front: string[], back: string[]): void;
  /** Turns the tiles so that their backs or their fronts can be read. */
  turn(locked: boolean): void;
  /** The one that was tampered with. */
  strike(i: number | null): void;
  /** They try to turn and cannot. */
  refuse(): void;
  over(x: number, y: number): number | null;
  pointer(x: number, y: number): void;
  dispose(): void;
}
const { clamp, damp, degToRad, smoothstep } = THREE.MathUtils;
const CELL = 64, VIEW = 24;

/** A board of metal tiles. One side is what a person reads, the other what the server keeps. */
export async function tiles(canvas: HTMLCanvasElement, columns: number, rows: number, o: { still: boolean; onLost(): void }): Promise<Tiles> {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(VIEW, 1, 1, 200), N = columns * rows;
  let W = 1, H = 1;
  const world = stage(canvas, { shadows: true, onLost: o.onLost, frame: (dt, clock) => frame(dt, clock), size: (w, h) => { W = w; H = h; camera.aspect = w / h; } });
  world.renderer.setClearColor(0x101211);
  scene.environment = world.keep(gallery(world.renderer)).texture;
  scene.environmentIntensity = 0.5;
  const sun = new THREE.DirectionalLight(0xfff6e8, 2.6), reach = Math.max(columns, rows) * 0.62;
  sun.position.set(-6, 9, 13);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 40 });
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = 3;
  scene.add(sun);

  await Promise.all(['600 32px "Manrope Variable"', '500 30px "IBM Plex Mono"'].map((f) => document.fonts.load(f))).catch(() => {});
  const sheet = () => {
    const c = document.createElement("canvas");
    c.width = columns * CELL;
    c.height = rows * CELL;
    const map = world.keep(new THREE.CanvasTexture(c));
    map.anisotropy = 8;
    return { g: c.getContext("2d")!, map, was: "" };
  };
  const front = sheet(), back = sheet();
  const draw = (s: ReturnType<typeof sheet>, signs: string[], font: string) => {
    const key = signs.join("\u0000");
    if (key === s.was) return;
    s.was = key;
    s.g.fillStyle = "#000";
    s.g.fillRect(0, 0, columns * CELL, rows * CELL);
    s.g.fillStyle = "#fff";
    s.g.font = font;
    s.g.textAlign = "center";
    s.g.textBaseline = "middle";
    for (let i = 0; i < N; i++) if (signs[i]?.trim()) s.g.fillText(signs[i], ((i % columns) + 0.5) * CELL, (Math.floor(i / columns) + 0.53) * CELL, CELL * 0.86);
    s.map.needsUpdate = true;
  };

  // One tile: a plate with a bevel. Every instance knows its cell, how far it has turned and whether it was struck.
  const half = 0.455, shape = new THREE.Shape(), r = 0.07;
  shape.moveTo(-half + r, -half).lineTo(half - r, -half).quadraticCurveTo(half, -half, half, -half + r).lineTo(half, half - r).quadraticCurveTo(half, half, half - r, half).lineTo(-half + r, half).quadraticCurveTo(-half, half, -half, half - r).lineTo(-half, -half + r).quadraticCurveTo(-half, -half, -half + r, -half);
  const plate = world.keep(new THREE.ExtrudeGeometry(shape, { depth: 0.1, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.025, bevelOffset: -0.025, bevelSegments: 2, curveSegments: 4 }).translate(0, 0, -0.05));
  const g = world.keep(new THREE.InstancedBufferGeometry());
  for (const k of ["position", "normal"]) g.setAttribute(k, plate.attributes[k]);
  g.instanceCount = N;
  const cell = new THREE.InstancedBufferAttribute(new Float32Array(N * 2), 2), state = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3);
  for (let i = 0; i < N; i++) cell.setXY(i, i % columns, Math.floor(i / columns));
  g.setAttribute("cell", cell);
  g.setAttribute("state", state); // angle, lift, struck
  const uniforms = { fronts: { value: front.map }, backs: { value: back.map }, grid: { value: new THREE.Vector2(columns, rows) } };
  const patch = (m: THREE.Material, paint: boolean) => {
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, uniforms);
      s.vertexShader = s.vertexShader
        .replace("#include <common>", `#include <common>
          attribute vec2 cell; attribute vec3 state; uniform vec2 grid; varying vec3 vLocal; varying vec2 vCell; varying float vHit;
          vec3 roll(vec3 p) { float c = cos(state.x), s = sin(state.x); return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z); }`)
        .replace("#include <beginnormal_vertex>", "vec3 objectNormal = roll(normal);")
        .replace("#include <begin_vertex>", "vLocal = position; vCell = cell; vHit = state.z; vec3 transformed = roll(position) + vec3(cell.x - (grid.x - 1.) * .5, (grid.y - 1.) * .5 - cell.y, state.y);");
      if (paint) s.fragmentShader = s.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform sampler2D fronts, backs; uniform vec2 grid; varying vec3 vLocal; varying vec2 vCell; varying float vHit;")
        .replace("#include <color_fragment>", `
          bool rear = vLocal.z < 0.; vec2 at = vec2(vLocal.x, rear ? -vLocal.y : vLocal.y) + .5;
          vec2 on = vec2((vCell.x + at.x) / grid.x, 1. - (vCell.y + 1. - at.y) / grid.y); float one = texture2D(fronts, on).r, two = texture2D(backs, on).r, ink = abs(vLocal.z) > .06 ? (rear ? two : one) : 0.;
          vec3 base = rear ? vec3(.085, .095, .09) : vec3(.86, .83, .77), mark = rear ? vec3(.62, .66, .64) : vec3(.02, .024, .02);
          base = mix(base, vec3(.62, .05, .04), vHit); mark = mix(mark, vec3(1.), vHit);
          diffuseColor.rgb = mix(base, mark, ink);`)
        .replace("#include <metalnessmap_fragment>", "float metalnessFactor = (rear ? .75 : .12) * (1. - ink) * (1. - vHit);")
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = rear ? .42 : .5;");
    };
    m.customProgramCacheKey = () => `tiles ${paint}`;
  };
  const body = world.keep(new THREE.MeshStandardMaterial({ color: 0xffffff })), shade = world.keep(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }));
  patch(body, true);
  patch(shade, false);
  const board = new THREE.Mesh(g, body);
  board.frustumCulled = false;
  board.customDepthMaterial = shade;
  board.castShadow = board.receiveShadow = true;
  // The rods on which the tiles turn, and the tray behind them.
  const rods = new THREE.InstancedMesh(world.keep(new THREE.CylinderGeometry(0.028, 0.028, columns + 0.5, 12).rotateZ(Math.PI / 2)), world.keep(new THREE.MeshStandardMaterial({ color: 0xc89f63, metalness: 1, roughness: 0.3 })), rows), m4 = new THREE.Matrix4();
  for (let j = 0; j < rows; j++) rods.setMatrixAt(j, m4.makeTranslation(0, (rows - 1) / 2 - j, 0));
  const steel = world.keep(new THREE.MeshStandardMaterial({ color: 0x3a403d, metalness: 0.9, roughness: 0.45 })), tray = new THREE.Mesh(world.keep(new THREE.PlaneGeometry(columns + 0.4, rows + 0.4)), world.keep(new THREE.MeshStandardMaterial({ color: 0x0c0e0d, metalness: 0.3, roughness: 0.8 })));
  tray.position.z = -0.62;
  tray.receiveShadow = true;
  scene.add(board, rods, tray);
  for (const [x, y, w, h] of [[0, rows / 2 + 0.3, columns + 1, 0.26], [0, -rows / 2 - 0.3, columns + 1, 0.26], [-columns / 2 - 0.37, 0, 0.26, rows + 0.86], [columns / 2 + 0.37, 0, 0.26, rows + 0.86]]) {
    const bar = new THREE.Mesh(world.keep(new THREE.BoxGeometry(w, h, 0.9)), steel);
    bar.position.set(x, y, -0.3);
    bar.castShadow = bar.receiveShadow = true;
    scene.add(bar);
  }

  const angle = new Float32Array(N), speed = new Float32Array(N), goal = new Float32Array(N), lift = new Float32Array(N), start = new Float32Array(N).fill(-1);
  let hit: number | null = null, near: number | null = null, jam = 9, sx = 0, sy = 0, px = 0, py = 0, now = 0, side = 0;
  const frame = (dt: number, clock: number): boolean => {
    now = clock;
    jam += dt;
    sx = damp(sx, px, 4, dt);
    sy = damp(sy, py, 4, dt);
    let moving = Math.abs(sx - px) + Math.abs(sy - py) > 0.004 || jam < 0.9;
    for (let i = 0; i < N; i++) {
      const to = clock >= start[i] ? goal[i] : angle[i];
      if (o.still) { angle[i] = goal[i]; speed[i] = 0; } else {
        // A spring that goes a little too far, as a plate on a rod does.
        speed[i] += ((to - angle[i]) * 90 - speed[i] * 11.5) * dt;
        angle[i] += speed[i] * dt;
        if (Math.abs(to - angle[i]) + Math.abs(speed[i]) < 0.004) { angle[i] = to; speed[i] = 0; } else moving = true;
        if (clock < start[i]) moving = true;
      }
      const c = i % columns, w = Math.floor(i / columns), up = i === hit ? 0.55 : i === near ? 0.3 : near === null ? 0 : 0.12 * Math.max(0, 1 - Math.hypot(c - (near % columns), w - Math.floor(near / columns)) / 2.6);
      lift[i] = o.still ? up : damp(lift[i], up, 12, dt);
      if (Math.abs(lift[i] - up) > 0.004) moving = true;
      const shake = jam < 0.9 ? Math.sin(jam * 46 + c * 0.6 + w) * 0.2 * (1 - smoothstep(jam, 0.1, 0.9)) : 0;
      state.setXYZ(i, angle[i] + shake + (i === hit ? 0.26 : 0), lift[i] + Math.abs(Math.sin(angle[i])) * 0.12, i === hit ? 1 : 0);
    }
    state.needsUpdate = true;
    const tan = Math.tan(degToRad(VIEW / 2)), d = Math.max((columns + 1.2) / 2 / (tan * camera.aspect), (rows + 1.3) / 2 / tan) + 0.9, az = degToRad(-7 + sx * 9), el = degToRad(-5 + sy * -7);
    camera.position.set(Math.sin(az) * Math.cos(el) * d, Math.sin(el) * d, Math.cos(az) * Math.cos(el) * d);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    world.renderer.render(scene, camera);
    return !o.still && moving;
  };
  const ray = new THREE.Raycaster(), at = new THREE.Vector2(), plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -0.08), out = new THREE.Vector3();
  await world.open(scene, camera);
  return {
    write(a, b) { draw(front, a, `600 ${CELL * 0.62}px "Manrope Variable", sans-serif`); draw(back, b, `500 ${CELL * 0.5}px "IBM Plex Mono", monospace`); world.wake(); if (o.still) world.wake(); },
    turn(locked) {
      const next = locked ? 1 : 0;
      if (next === side) return;
      side = next;
      for (let i = 0; i < N; i++) { goal[i] = locked ? Math.PI : 0; start[i] = now + ((i % columns) * 0.026 + Math.floor(i / columns) * 0.05) + ((i * 7919) % 13) * 0.006; }
      world.wake();
    },
    strike(i) { hit = i; world.wake(); },
    refuse() { jam = 0; world.wake(); },
    over(x, y) {
      ray.setFromCamera(at.set((x / W) * 2 - 1, 1 - (y / H) * 2), camera);
      const p = ray.ray.intersectPlane(plane, out), c = p ? Math.floor(p.x + columns / 2) : -1, w = p ? Math.floor(rows / 2 - p.y) : -1;
      const next = c >= 0 && c < columns && w >= 0 && w < rows ? w * columns + c : null;
      if (next !== near) { near = next; world.wake(); }
      return next;
    },
    pointer(x, y) { if (o.still) return; px = clamp(x, -1, 1); py = clamp(y, -1, 1); if (!x && !y) near = null; world.wake(); },
    dispose: () => world.dispose(),
  };
}
