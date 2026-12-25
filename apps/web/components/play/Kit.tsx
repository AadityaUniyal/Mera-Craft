"use client";

/**
 * The Canal Walk kit (art/blender/build_canal_kit.py -> gltf-transform meshopt) in the game.
 * One InstancedMesh per piece, so the whole static district costs one draw call per piece kind.
 * If the file fails to load, useKit returns null and /play keeps its grey-box shapes.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { KIT_PIECES, countByPiece, kitLayout, type KitPiece } from "@/lib/game/kitLayout";
import type { World } from "@/lib/sim2/sim";

type KitWorld = Pick<World, "size" | "grid" | "height" | "lanterns" | "carts">;

export const KIT_URL = "/models/kit/canal_walk.glb";

export interface KitPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}
export type Kit = Record<KitPiece, KitPart>;

/** Quantized attributes (KHR_mesh_quantization) -> plain floats with the node transform baked in. */
function bake(mesh: THREE.Mesh): THREE.BufferGeometry {
  const src = mesh.geometry;
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(src.attributes) as [string, THREE.BufferAttribute][]) {
    const out = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
    g.setAttribute(name, new THREE.BufferAttribute(out, a.itemSize));
  }
  if (src.index) g.setIndex(src.index.clone());
  mesh.updateWorldMatrix(true, false);
  g.applyMatrix4(mesh.matrixWorld);
  g.computeBoundingSphere();
  return g;
}

let pending: Promise<Kit> | null = null;

export function loadKit(url = KIT_URL): Promise<Kit> {
  if (pending) return pending;
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  pending = loader.loadAsync(url).then((gltf) => {
    const parts: Partial<Kit> = {};
    gltf.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !(KIT_PIECES as readonly string[]).includes(mesh.name)) return;
      const material = mesh.material as THREE.MeshStandardMaterial;
      if (material.map) material.map.colorSpace = THREE.SRGBColorSpace;
      parts[mesh.name as KitPiece] = { geometry: bake(mesh), material };
    });
    const missing = KIT_PIECES.filter((p) => !parts[p]);
    if (missing.length) throw new Error(`kit is missing ${missing.join(", ")}`);
    return parts as Kit;
  });
  pending.catch(() => {
    pending = null;
  });
  return pending;
}

/** The kit once it has loaded, null before then or if loading failed. */
export function useKit(): Kit | null {
  const [kit, setKit] = useState<Kit | null>(null);
  useEffect(() => {
    let live = true;
    loadKit().then(
      (k) => live && setKit(k),
      (e) => console.warn("Canal Walk kit failed to load; keeping grey-box shapes.", e),
    );
    return () => {
      live = false;
    };
  }, []);
  return kit;
}

const ROOF_Y = 0.9;

/** Every static piece of the district, one InstancedMesh per piece kind. */
export function KitDressing({ kit, world, roofLevel }: { kit: Kit; world: KitWorld; roofLevel: number }) {
  const placements = useMemo(() => kitLayout(world), [world]);
  const counts = useMemo(() => countByPiece(placements), [placements]);
  const refs = useRef<Partial<Record<KitPiece, THREE.InstancedMesh | null>>>({});
  const off = (world.size - 1) / 2;

  useLayoutEffect(() => {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    const pos = new THREE.Vector3();
    const next: Partial<Record<KitPiece, number>> = {};
    for (const p of placements) {
      const mesh = refs.current[p.piece];
      if (!mesh) continue;
      const i = next[p.piece] ?? 0;
      next[p.piece] = i + 1;
      pos.set(p.x - off, p.level >= roofLevel ? ROOF_Y : 0, p.y - off);
      m.compose(pos, q.setFromAxisAngle(up, p.rot), one);
      mesh.setMatrixAt(i, m);
    }
    for (const mesh of Object.values(refs.current)) {
      if (!mesh) continue;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }, [placements, off, roofLevel]);

  return (
    <group>
      {KIT_PIECES.filter((p) => p !== "lantern_bulb" && counts[p] > 0).map((p) => (
        <instancedMesh
          key={p}
          ref={(m) => {
            refs.current[p] = m;
          }}
          args={[kit[p].geometry, kit[p].material, counts[p]]}
        />
      ))}
    </group>
  );
}
