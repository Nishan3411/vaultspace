import * as THREE from "three"
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js"

/** Many boxes of any size in one draw call. The bevel keeps its width however long a box is. */
export interface Bars {
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>
  mid: THREE.InstancedBufferAttribute
  half: THREE.InstancedBufferAttribute
  tint: THREE.InstancedBufferAttribute
  uniforms: Record<string, THREE.IUniform>
  set(i: number, x: number, y: number, z: number, hx: number, hy: number, hz: number): void
  sent(): void
  dispose(): void
}

const HEAD = `attribute vec3 mid; attribute vec3 bulk; attribute vec3 tint; attribute vec3 corner; uniform float bevel; varying vec3 vTint; varying vec3 vIn; varying vec3 vWorld;`
const PLACE = `float edge = min(bevel, min(bulk.x, min(bulk.y, bulk.z)) * .95); vec3 transformed = mid + position * (bulk - edge) + corner * edge; vTint = tint; vIn = (transformed - mid) / bulk; vWorld = transformed;`

export function bars(n: number, material: THREE.Material, { bevel = 0.04, segments = 2, uniforms = {}, color = "", shadow = false }: { bevel?: number; segments?: number; uniforms?: Record<string, THREE.IUniform>; color?: string; shadow?: boolean } = {}): Bars {
  const r = 0.5
  const shape = new RoundedBoxGeometry(2, 2, 2, segments, r)
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.index = shape.index
  const p = shape.attributes.position!, sign = new Float32Array(p.count * 3), corner = new Float32Array(p.count * 3)
  for (let i = 0; i < p.count * 3; i++) { const v = p.array[i]!, s = v < 0 ? -1 : 1; sign[i] = s; corner[i] = (v - s * (1 - r)) / r }
  geometry.setAttribute("position", new THREE.BufferAttribute(sign, 3))
  geometry.setAttribute("corner", new THREE.BufferAttribute(corner, 3))
  geometry.setAttribute("normal", shape.attributes.normal!)
  const make = () => new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3)
  const mid = make(), half = make(), tint = make()
  tint.array.fill(1)
  geometry.setAttribute("mid", mid)
  geometry.setAttribute("bulk", half)
  geometry.setAttribute("tint", tint)
  geometry.instanceCount = n
  const all = { bevel: { value: bevel }, ...uniforms }
  const patch = (m: THREE.Material, paint: boolean) => {
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, all)
      s.vertexShader = s.vertexShader.replace("#include <common>", `#include <common>\n${HEAD}`).replace("#include <begin_vertex>", PLACE)
      if (paint) s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>\nvarying vec3 vTint; varying vec3 vIn; varying vec3 vWorld; ${Object.entries(uniforms).map(([k, u]) => `uniform ${typeof u.value === "number" ? "float" : "vec3"} ${k};`).join(" ")}`).replace("#include <color_fragment>", `diffuseColor.rgb *= vTint;\n${color}`)
    }
    m.customProgramCacheKey = () => `bars ${paint} ${color}`
  }
  patch(material, true)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.frustumCulled = false
  let depth: THREE.MeshDepthMaterial | undefined
  if (shadow) {
    depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
    patch(depth, false)
    mesh.customDepthMaterial = depth
    mesh.castShadow = mesh.receiveShadow = true
  }
  shape.dispose()
  return {
    mesh, mid, half, tint, uniforms: all,
    set(i, x, y, z, hx, hy, hz) { mid.setXYZ(i, x, y, z); half.setXYZ(i, hx, hy, hz) },
    sent() { mid.needsUpdate = half.needsUpdate = true },
    dispose() { geometry.dispose(); material.dispose(); depth?.dispose() },
  }
}

