import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { BOLTS, IN, OUT, PLANET, PLANET_AT, RING, SUN, THROW, brushing, front, gear, merge, planetPhase, plate, ring, scale, sector, turned } from "./parts";

const HINGE = new THREE.Vector3(-2.2, 0, 0.12);
const { lerp, degToRad } = THREE.MathUtils;

export type Vault = ReturnType<typeof vaultDoor>;
/** The working door: a wheel, a pinion, four planets, a ring with spiral slots and twelve bolts. All of it follows from one number. */
export function vaultDoor(keep: <T extends { dispose(): void }>(x: T) => T, small: boolean) {
  const frame = new THREE.Group(), m4 = new THREE.Matrix4();
  // -- metals -------------------------------------------------------------------------------------------------------------
  const lathe = brushing(small ? 512 : 1024);
  keep(lathe.rough); keep(lathe.way);
  const metal = (color: number, roughness: number, more: Partial<THREE.MeshStandardMaterialParameters> = {}) => keep(new THREE.MeshStandardMaterial({ color, roughness, metalness: 1, ...more }));
  const titanium = keep(new THREE.MeshPhysicalMaterial({ color: 0xb9bcbb, metalness: 1, roughness: 0.66, roughnessMap: lathe.rough, anisotropy: 0.82, anisotropyMap: lathe.way, side: THREE.DoubleSide }));
  const graphite = metal(0x5f6265, 0.42, { side: THREE.DoubleSide }), inner = metal(0x232725, 0.55, { side: THREE.DoubleSide });
  const steel = metal(0xb5bab7, 0.34), polished = metal(0xdadcd9, 0.16), brass = metal(0xc89f63, 0.24), dark = metal(0x84888b, 0.4), side = metal(0x8b9092, 0.46);
  const add = (to: THREE.Object3D, g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, shadow = true) => { const mesh = new THREE.Mesh(keep(g), m); mesh.position.set(x, y, z); mesh.castShadow = mesh.receiveShadow = shadow; to.add(mesh); return mesh; };
  const cylinder = (r: number, h: number, n = 28) => new THREE.CylinderGeometry(r, r, h, n).rotateX(Math.PI / 2);

  add(frame, turned([[2.0, -1.3], [2.0, -0.32], [1.9, -0.3], [1.9, 0.1], [1.93, 0.13], [2.06, 0.13], [2.08, 0.11], [2.08, 0.075], [2.12, 0.075], [2.12, 0.15], [2.15, 0.18], [2.33, 0.18], [2.38, 0.13], [2.38, 0]]), graphite);
  add(frame, turned([[1.985, -1.26], [1.93, -1.26], [1.93, -1.2], [1.985, -1.2]]), brass);
  const heads = new THREE.InstancedMesh(keep(cylinder(0.034, 0.03, 16)), dark, 36); for (let i = 0; i < 36; i++) heads.setMatrixAt(i, m4.makeTranslation(2.235 * Math.cos((i / 36) * 6.2832), 2.235 * Math.sin((i / 36) * 6.2832), 0.19));
  frame.add(heads);
  const collar = keep(turned([[0.082, 0], [0.115, 0], [0.125, 0.012], [0.125, 0.12], [0.082, 0.12], [0.082, 0]], 32)), collars = new THREE.InstancedMesh(collar, brass, BOLTS);
  const dummy = new THREE.Object3D();
  /** A part that points outwards along its own z. */
  const spoke = (a: number, r: number, z: number) => { dummy.position.set(r * Math.cos(a), r * Math.sin(a), z); dummy.up.set(0, 0, 1); dummy.lookAt(2 * r * Math.cos(a), 2 * r * Math.sin(a), z); dummy.updateMatrix(); return dummy.matrix; };
  for (let i = 0; i < BOLTS; i++) collars.setMatrixAt(i, spoke((i / BOLTS) * Math.PI * 2, 1.875, -0.16));
  frame.add(collars);

  // -- the door --------------------------------------------------------------------------------------------------------------
  const swing = new THREE.Group(), door = new THREE.Group();
  swing.position.copy(HINGE);
  door.position.copy(HINGE).negate();
  swing.add(door);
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
  const dial = keep(new THREE.MeshPhysicalMaterial({ color: 0xc9cac5, map: keep(scale(small ? 512 : 1024)), metalness: 1, roughness: 0.42, anisotropy: 0.6, anisotropyMap: lathe.way }));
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
    for (const d of [-0.31, 0.31]) add(frame, new THREE.CylinderGeometry(0.13, 0.13, 0.29, 32), graphite, HINGE.x, y + d, HINGE.z + 0.12);
    for (const d of [-0.48, 0.48]) add(frame, new THREE.SphereGeometry(0.075, 20, 14), brass, HINGE.x, y + d, HINGE.z + 0.12);
  }

  return {
    frame, swing, door, wheel, lathe, add, metals: { titanium, graphite, inner, steel, polished, brass, dark, side },
    /** `turn` 0 to 1 draws the bolts back. `open` 0 to 1 swings the door. `cover` says for each plate how far it is lifted and moved outwards. */
    set(turn: number, open: number, cover?: (i: number) => [number, number]) {
      const angle = THROW * turn, sun = (-angle * RING) / SUN, r = OUT + (IN - OUT) * turn;
      wheel.rotation.z = pinion.rotation.z = sun;
      for (const { m, a } of planets) m.rotation.z = planetPhase(a, sun);
      cam.rotation.z = angle;
      for (let i = 0; i < BOLTS; i++) {
        const at = (i / BOLTS) * Math.PI * 2;
        bolts.setMatrixAt(i, spoke(at, r + 0.2, -0.15));
        pins.setMatrixAt(i, m4.makeTranslation(r * Math.cos(at), r * Math.sin(at), -0.2)); // each pin sits in its slot
      }
      bolts.instanceMatrix.needsUpdate = pins.instanceMatrix.needsUpdate = true;
      covers.forEach(({ g, mid }, i) => {
        g.visible = !!cover;
        if (!cover) return;
        const [t, out] = cover(i);
        g.position.set(Math.cos(mid) * out, Math.sin(mid) * out, 0.95 * Math.sin((t * Math.PI) / 2));
        g.rotation.set(-Math.sin(mid) * 0.2 * t, Math.cos(mid) * 0.2 * t, 0);
      });
      swing.rotation.y = -degToRad(106) * open;
    },
  };
}
