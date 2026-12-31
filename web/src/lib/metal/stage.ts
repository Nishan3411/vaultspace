import * as THREE from "three";

interface Options {
  /** Draws one picture. Returns true while something still moves. */
  frame(dt: number, clock: number): boolean;
  size?(w: number, h: number): void;
  onLost?(): void;
  shadows?: boolean;
  /** Lets the page show where nothing is drawn. */
  clear?: boolean;
}
export type Stage = ReturnType<typeof stage>;
export interface Name { text: string; x: number; y: number; tone: string; show?: number; width?: number }

/** What every 3D picture needs: a renderer, the right size, and no work while it is out of sight or at rest. */
export function stage(canvas: HTMLCanvasElement, o: Options) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: !!o.clear, powerPreference: "high-performance" });
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = !!o.shadows;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.debug.checkShaderErrors = process.env.NODE_ENV !== "production";
  const junk: { dispose(): void }[] = [renderer];
  let ready = false, seen = false, dead = false, frame = 0, before = 0, clock = 0, ratio = Math.min(devicePixelRatio, 2), slow = 0, count = 0, awake = true;
  const draw = (dt: number) => { clock += dt; return o.frame(dt, clock); };
  const tick = (now: number) => {
    frame = 0;
    const real = (now - before) / 1000 || 0.016;
    before = now;
    if (real < 0.2 && real > 0.024) slow++;
    // Fewer pixels when a slow machine falls behind.
    if (++count >= 90) { if (slow > 40 && ratio > 1) { ratio = Math.max(1, ratio - 0.35); fit(); } slow = count = 0; }
    awake = draw(Math.min(0.05, real));
    if (awake) wake();
  };
  const wake = () => {
    if (frame || dead || !ready || !seen || document.hidden) return;
    if (!awake) before = performance.now() - 16;
    awake = true;
    frame = requestAnimationFrame(tick);
  };
  const fit = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio, ratio));
    renderer.setSize(w, h, false);
    o.size?.(w, h);
    if (ready) draw(0);
  };
  const size = new ResizeObserver(fit);
  const sight = new IntersectionObserver(([e]) => {
    seen = !!e?.isIntersecting;
    if (seen) { before = performance.now() - 16; wake(); } else { cancelAnimationFrame(frame); frame = 0; }
  }, { rootMargin: "60px" });
  const lost = (e: Event) => { e.preventDefault(); o.onLost?.(); };
  canvas.addEventListener("webglcontextlost", lost);
  document.addEventListener("visibilitychange", wake);
  return {
    renderer,
    keep: <T extends { dispose(): void }>(x: T): T => (junk.push(x), x),
    wake,
    /** Fits the picture to its canvas at once, after the canvas has moved to another place. */
    fit,
    /** Call once when the scene is built. Shaders are prepared without holding up the page. */
    async open(scene: THREE.Scene, camera: THREE.Camera) {
      await renderer.compileAsync(scene, camera);
      if (dead) return;
      ready = true;
      fit();
      size.observe(canvas);
      sight.observe(canvas);
    },
    dispose() {
      dead = true;
      cancelAnimationFrame(frame);
      size.disconnect();
      sight.disconnect();
      document.removeEventListener("visibilitychange", wake);
      canvas.removeEventListener("webglcontextlost", lost);
      for (const x of junk) x.dispose();
      renderer.forceContextLoss();
    },
  };
}

/** A gallery with two soft windows and a dark floor, which is what polished metal has to show. */
export function gallery(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const room = new THREE.Scene(), pmrem = new THREE.PMREMGenerator(renderer), used: { dispose(): void }[] = [];
  room.background = new THREE.Color(0xb6babd); // neutral: the tone mapping makes any tint in a dark metal much stronger
  const lamp = (x: number, y: number, z: number, w: number, h: number, d: number, power: number, tint = 0xffffff) => {
    const g = new THREE.BoxGeometry(w, h, d), m = new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(power) }), mesh = new THREE.Mesh(g, m);
    mesh.position.set(x, y, z);
    room.add(mesh);
    used.push(g, m);
  };
  lamp(-5, 5, 7, 6, 5, 0.2, 7, 0xfffdfa);
  lamp(-4.5, -0.5, 9, 4.6, 5, 0.2, 1.5, 0xf6f9ff);
  lamp(4, -3, 9, 5, 2.4, 0.2, 2.6, 0xf4f7ff);
  lamp(-9, -1, 3, 0.2, 5, 5, 2.4);
  lamp(8, 2, 4, 0.2, 7, 1.6, 6, 0xeef4ff);
  lamp(0, 9, 0, 7, 0.2, 2, 5);
  lamp(0, -7, 4, 18, 0.2, 14, 0.36, 0xd2d2d0);
  lamp(1.5, 1, 10, 1.4, 14, 0.2, 0.08);
  const out = pmrem.fromScene(room, 0.025);
  pmrem.dispose();
  for (const x of used) x.dispose();
  return out;
}

/** Writes names into a fixed set of elements over the canvas. */
export function write(pool: HTMLCollection | undefined, list: Name[]) {
  if (!pool) return;
  for (let i = 0; i < pool.length; i++) {
    const e = pool[i] as HTMLElement, l = list[i];
    if (!l) { if (e.dataset.tone) e.dataset.tone = ""; continue; }
    if (e.dataset.tone !== l.tone) e.dataset.tone = l.tone;
    if (e.textContent !== l.text) e.textContent = l.text;
    e.style.opacity = String(l.show ?? 1);
    if (l.width) e.style.width = `${l.width.toFixed(0)}px`;
    e.style.transform = `translate(${l.x.toFixed(1)}px, ${l.y.toFixed(1)}px)`;
  }
}
