import * as THREE from "three";
import { vaultDoor } from "./door";
import { gallery, stage } from "./stage";

/** Where the door is on its canvas: its middle and its radius, in pixels. */
export interface Spot { x: number; y: number; r: number }
export interface Entrance {
  /** Somebody typed: the works turn by a tooth. */
  nudge(): void;
  /** Keys are being derived: the wheel works. */
  busy(on: boolean): void;
  pointer(x: number, y: number): void;
  /** The door opens, and the view goes through it. The page behind the canvas shows in the opening. */
  enter(done: () => void): void;
  dispose(): void;
}
const { damp, degToRad, lerp, smootherstep, clamp } = THREE.MathUtils;
const FAR = 8.4, RIM = 2.38;

/** The working door on the entry pages. `spot` is asked again whenever the canvas changes its size. */
export async function entrance(canvas: HTMLCanvasElement, spot: () => Spot, o: { still: boolean; onLost(): void }): Promise<Entrance> {
  const small = innerWidth < 860, scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(40, 1, 0.05, 80);
  let wide = 1, high = 1, place: Spot = { x: 0, y: 0, r: 100 };
  const world = stage(canvas, { shadows: true, clear: true, onLost: o.onLost, frame: (dt) => frame(dt), size: (w, h) => { wide = w; high = h; if (!going) place = spot(); } }), keep = world.keep;
  world.renderer.setClearColor(0x000000, 0);
  scene.environment = keep(gallery(world.renderer)).texture;
  scene.environmentIntensity = 0.62;
  const sun = new THREE.DirectionalLight(0xfff4e4, 2.6);
  sun.position.set(-5, 6, 8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
  Object.assign(sun.shadow.camera, { left: -3.4, right: 3.4, top: 3.4, bottom: -3.4, near: 1, far: 24 });
  sun.shadow.normalBias = 0.02;
  sun.shadow.radius = 4;
  scene.add(sun);
  const vault = vaultDoor(keep, small);
  scene.add(vault.frame, vault.swing);
  // The wall round the door. It is only there while the door opens, so that the page behind shows through the opening alone.
  const around = new THREE.Shape([new THREE.Vector2(-40, -40), new THREE.Vector2(40, -40), new THREE.Vector2(40, 40), new THREE.Vector2(-40, 40)]);
  around.holes.push(new THREE.Path().absarc(0, 0, RIM - 0.02, 0, Math.PI * 2, true));
  const wall = new THREE.Mesh(keep(new THREE.ShapeGeometry(around, 64)), keep(new THREE.MeshBasicMaterial({ color: 0x1c1f1d, toneMapped: false })));
  wall.visible = false;
  scene.add(wall);

  let px = 0, py = 0, sx = 0, sy = 0, age = o.still ? 9 : 0, turn = o.still ? 0 : 1, kick = 0, works = false, phase = 0, going = 0, done: (() => void) | undefined;
  const from = { x: 0, y: 0, turn: 0, az: 0, el: 0 };
  let az = 0, el = 0;
  const frame = (dt: number): boolean => {
    age += dt;
    sx = damp(sx, px, 3.5, dt);
    sy = damp(sy, py, 3.5, dt);
    let far = FAR, x = place.x, y = place.y, open = 0, moving = Math.abs(sx - px) + Math.abs(sy - py) > 0.003 || age < 2.4;
    if (going) {
      going += dt;
      const t = going - 0.0001, fly = smootherstep(t, 0.5, 1.75);
      turn = lerp(from.turn, 1, smootherstep(t, 0, 0.5));
      open = smootherstep(t, 0.36, 1.3);
      far = lerp(FAR, -1.4, fly);
      x = lerp(from.x, wide / 2, smootherstep(t, 0.15, 1.15));
      y = lerp(from.y, high / 2, smootherstep(t, 0.15, 1.15));
      az = lerp(from.az, 0, smootherstep(t, 0.2, 1.2));
      el = lerp(from.el, 0, smootherstep(t, 0.2, 1.2));
      moving = true;
      if (t > 1.72) { const end = done; done = undefined; end?.(); moving = false; }
    } else {
      // Keys being derived, a typed letter, or rest: bolts out.
      if (works) phase += dt;
      kick = damp(kick, 0, 5, dt);
      const goal = works ? 0.5 - 0.5 * Math.cos(phase * 3.1) : age < 0.45 ? 1 : clamp(kick, 0, 0.42);
      turn = o.still ? 0 : damp(turn, goal, works ? 9 : 5.5, dt);
      if (Math.abs(turn - goal) > 0.001 || works || kick > 0.002) moving = true;
      const settle = 1 - smootherstep(age, 0, 2.2);
      az = degToRad(-21 + sx * 11 - settle * 34);
      el = degToRad(5 - sy * 7 + settle * 5);
    }
    vault.set(turn, open);
    // One unit is `r / RIM` pixels at the door. Going nearer keeps the lens as it is.
    const lens = (place.r / RIM) * FAR;
    camera.fov = (2 * Math.atan(high / 2 / lens) * 180) / Math.PI;
    camera.aspect = wide / high;
    camera.position.set(Math.sin(az) * Math.cos(el) * far, Math.sin(el) * far, Math.cos(az) * Math.cos(el) * far);
    camera.rotation.set(-el, az, 0, "YXZ");
    camera.setViewOffset(wide, high, wide / 2 - x, high / 2 - y, wide, high);
    camera.updateMatrixWorld();
    world.renderer.render(scene, camera);
    return !o.still && moving;
  };
  await world.open(scene, camera);
  return {
    nudge() { kick = Math.min(0.42, kick + 0.13); world.wake(); },
    busy(on) { if (works === on) return; works = on; phase = Math.acos(clamp(1 - 2 * turn, -1, 1)) / 3.1; world.wake(); },
    pointer(x, y) { if (o.still) return; px = x; py = y; world.wake(); },
    enter(end) {
      if (going) return;
      Object.assign(from, { x: place.x, y: place.y, turn, az, el });
      done = end;
      going = 0.0001;
      wall.visible = true;
      world.fit();
      world.wake();
    },
    dispose: () => world.dispose(),
  };
}
