import * as THREE from "three";
import { mergeGeometries, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** The gear train: the wheel turns a pinion, four planets carry it to a ring, and slots in the ring move the bolts. */
export const SUN = 12, PLANET = 24, RING = 60, BOLTS = 12;
const M = 1.12 * 2 / RING; // size of a tooth
export const PLANET_AT = (M * (SUN + PLANET)) / 2;
/** How far the ring turns to free the bolts, and how the bolts move with it. */
export const THROW = THREE.MathUtils.degToRad(24), OUT = 1.5, IN = 1.28;

/** Where a planet has to stand so that its teeth fall between those of the pinion. */
export const planetPhase = (at: number, sun: number) => at + Math.PI - (Math.PI - SUN * (at - sun)) / PLANET;

const polar = (r: number, a: number) => new THREE.Vector2(r * Math.cos(a), r * Math.sin(a));

/** The outline of a gear. Inside out, it is the hole of a ring gear. */
function teeth(n: number, inside = false): THREE.Vector2[] {
  const r = (M * n) / 2, step = (Math.PI * 2) / n, out: THREE.Vector2[] = [], tip = inside ? 1.15 : 0.92, root = inside ? 0.92 : 1.15;
  for (let i = 0; i < n; i++) for (const [k, w] of [[-root, -0.33], [0, -0.245], [tip, -0.13], [tip, 0.13], [0, 0.245], [-root, 0.33]]) out.push(polar(r + k * M, (i + w) * step));
  return out;
}
const solid = (shape: THREE.Shape, depth: number, bevel: number, curve = 48) => {
  const g = new THREE.ExtrudeGeometry(shape, { depth: depth - 2 * bevel, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 2, curveSegments: curve });
  g.translate(0, 0, bevel);
  return g;
};
const circle = (r: number) => new THREE.Path().absarc(0, 0, r, 0, Math.PI * 2, true);

export function gear(n: number, depth: number, bore: number, windows = 0): THREE.BufferGeometry {
  const s = new THREE.Shape(teeth(n));
  s.holes.push(circle(bore));
  const r = (M * n) / 2;
  for (let i = 0; i < windows; i++) { const p = polar(r * 0.58, ((i + 0.5) / windows) * Math.PI * 2); s.holes.push(new THREE.Path().absarc(p.x, p.y, r * 0.19, 0, Math.PI * 2, true)); }
  return solid(s, depth, 0.006);
}
/** Teeth inside, and one spiral slot for every bolt. */
export function ring(depth: number): THREE.BufferGeometry {
  const s = new THREE.Shape().absarc(0, 0, 1.62, 0, Math.PI * 2, false);
  // The teeth of a ring stand between those of the outline: turned by half a tooth.
  // And at rest they have to stand in the gaps of the planets, of which the first is at 45 degrees.
  const at0 = Math.PI / 4, rest = at0 - (PLANET * (at0 - planetPhase(at0, 0)) + Math.PI) / RING;
  s.holes.push(new THREE.Path(teeth(RING, true).map((p) => p.clone().rotateAround(new THREE.Vector2(), Math.PI / RING + rest)).reverse()));
  for (let b = 0; b < BOLTS; b++) {
    const at = (b / BOLTS) * Math.PI * 2, a: THREE.Vector2[] = [], z: THREE.Vector2[] = [], half = 0.034;
    for (let k = 0; k <= 14; k++) { const t = -0.06 + (k / 14) * 1.12, r = OUT + (IN - OUT) * t, q = at - THROW * t; a.push(polar(r + half, q)); z.push(polar(r - half, q)); }
    s.holes.push(new THREE.Path([...a, ...z.reverse()]));
  }
  return solid(s, depth, 0.006, 96);
}
export function sector(r0: number, r1: number, from: number, to: number, depth: number, bevel = 0.012): THREE.BufferGeometry {
  const gap = 0.007, s = new THREE.Shape();
  s.absarc(0, 0, r1, from + gap / r1, to - gap / r1, false);
  s.absarc(0, 0, r0, to - gap / r0, from + gap / r0, true);
  return solid(s, depth, bevel, 40);
}
export function plate(r1: number, r0: number, depth: number, bevel = 0.012): THREE.BufferGeometry {
  const s = new THREE.Shape().absarc(0, 0, r1, 0, Math.PI * 2, false);
  if (r0) s.holes.push(circle(r0));
  return solid(s, depth, bevel, 80);
}
/** A turned part: a profile of [radius, z], spun round the z axis. */
export function turned(profile: [number, number][], segments = 128): THREE.BufferGeometry {
  const g = new THREE.LatheGeometry(profile.map(([r, z]) => new THREE.Vector2(r, z)), segments);
  g.rotateX(Math.PI / 2);
  const out = toCreasedNormals(g, 0.5);
  g.dispose();
  return out;
}
export const merge = (list: THREE.BufferGeometry[]) => { const flat = list.map((g) => (g.index ? g.toNonIndexed() : g)); const out = mergeGeometries(flat)!; for (const g of [...list, ...flat]) g.dispose(); return out; };

/** Texture coordinates straight from the front, so that brushing runs round the middle. */
export function front(g: THREE.BufferGeometry, radius: number): THREE.BufferGeometry {
  const p = g.attributes.position, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { uv[i * 2] = p.getX(i) / radius / 2 + 0.5; uv[i * 2 + 1] = p.getY(i) / radius / 2 + 0.5; }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return g;
}

const seeded = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
/** Marks of the lathe: thin rings of slightly different roughness, and the direction in which they run. */
export function brushing(size: number): { rough: THREE.Texture; way: THREE.Texture } {
  const make = () => { const c = document.createElement("canvas"); c.width = c.height = size; return { c, g: c.getContext("2d")! }; };
  const r = seeded(11), a = make(), b = make(), half = size / 2;
  a.g.fillStyle = "#8c8c8c"; a.g.fillRect(0, 0, size, size);
  for (let k = half * 1.42; k > 0; k -= 0.8) { const v = 118 + Math.floor(r() * 74); a.g.strokeStyle = `rgba(${v},${v},${v},.62)`; a.g.lineWidth = 0.5 + r() * 1.3; a.g.beginPath(); const from = r() * 6.28; a.g.arc(half, half, k, from, from + 3 + r() * 3.3); a.g.stroke(); }
  const n = 256, d = new ImageData(n, n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const q = Math.atan2(n / 2 - y, x - n / 2) + Math.PI / 2, i = (y * n + x) * 4; d.data[i] = 127.5 + 127.5 * Math.cos(q); d.data[i + 1] = 127.5 + 127.5 * Math.sin(q); d.data[i + 2] = 255; d.data[i + 3] = 255; }
  b.c.width = b.c.height = n;
  b.g.putImageData(d, 0, 0);
  const rough = new THREE.CanvasTexture(a.c), way = new THREE.CanvasTexture(b.c);
  rough.anisotropy = 8;
  return { rough, way };
}
/** The scale round the hub, engraved. */
export function scale(size: number): THREE.Texture {
  const c = document.createElement("canvas"), g = c.getContext("2d")!, half = size / 2;
  c.width = c.height = size;
  g.fillStyle = "#fff"; g.fillRect(0, 0, size, size);
  g.translate(half, half); g.fillStyle = g.strokeStyle = "#1b1d1c"; g.textAlign = "center"; g.textBaseline = "middle";
  g.font = `500 ${size * 0.041}px "Manrope Variable", sans-serif`;
  for (let i = 0; i < 100; i++) {
    g.save(); g.rotate((i / 100) * Math.PI * 2);
    const long = i % 10 === 0 ? 0.075 : i % 5 === 0 ? 0.052 : 0.032;
    g.fillRect(-size * (i % 10 ? 0.0016 : 0.0026), -half * 0.965, size * (i % 10 ? 0.0032 : 0.0052), half * long * 2);
    if (i % 10 === 0) g.fillText(String(i), 0, -half * 0.755);
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
export function glow(stops: [number, string][], size = 256): THREE.Texture {
  const c = document.createElement("canvas"), g = c.getContext("2d")!, f = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  c.width = c.height = size;
  for (const [at, colour] of stops) f.addColorStop(at, colour);
  g.fillStyle = f; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
/** Fine grain for plaster and stone. */
export function grain(size: number, seed: number, low: number, high: number): THREE.Texture {
  const d = new ImageData(size, size), r = seeded(seed), c = document.createElement("canvas");
  for (let i = 0; i < size * size; i++) { const v = low + r() * (high - low); d.data.set([v, v, v, 255], i * 4); }
  c.width = c.height = size;
  c.getContext("2d")!.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
