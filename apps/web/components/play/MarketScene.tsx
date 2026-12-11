"use client";

/**
 * Grey-box renderer for one night (Week 2). Primitive shapes only; Blender assets
 * replace them in Week 5. All motion is read from the GameSession every frame,
 * so React never re-renders during play.
 */

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { GameSession, Pos } from "@/lib/game/session";
import { BLOCK, BRIDGE, FLOOR, GRID, SPEC, WATER } from "@/lib/sim/sim";

const C = {
  night: "#1B1838",
  floor: "#4a4468",
  floorAlt: "#433d5f",
  bridge: "#8a6248",
  block: "#5A8F6A",
  water: "#1F5C63",
  keeper: "#FFB347",
  tallow: "#63E6D2",
  wick: "#FF7A3D",
  unowned: "#7d7896",
  shade: "#0D0B14",
  eye: "#E8E6FF",
  haze: "#E58FA0",
};

const OFFSET = (GRID - 1) / 2;
const wx = (x: number) => x - OFFSET;
const wz = (y: number) => y - OFFSET;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function interp(prev: Pos | undefined, cur: Pos, alpha: number): [number, number] {
  if (!prev) return [cur.x, cur.y];
  return [lerp(prev.x, cur.x, alpha), lerp(prev.y, cur.y, alpha)];
}

function Terrain({ grid }: { grid: number[][] }) {
  const cells = useMemo(() => {
    const floor: [number, number, string][] = [];
    const blocks: [number, number][] = [];
    const water: [number, number][] = [];
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        const c = grid[y][x];
        if (c === FLOOR) floor.push([x, y, (x + y) % 2 ? C.floor : C.floorAlt]);
        else if (c === BRIDGE) floor.push([x, y, C.bridge]);
        else if (c === BLOCK) blocks.push([x, y]);
        else if (c === WATER) water.push([x, y]);
      }
    }
    return { floor, blocks, water };
  }, [grid]);

  const floorRef = useRef<THREE.InstancedMesh>(null);
  const blockRef = useRef<THREE.InstancedMesh>(null);
  const waterRef = useRef<THREE.InstancedMesh>(null);

  useLayoutEffect(() => {
    const m = new THREE.Matrix4();
    const col = new THREE.Color();
    cells.floor.forEach(([x, y, c], i) => {
      m.makeTranslation(wx(x), -0.05, wz(y));
      floorRef.current?.setMatrixAt(i, m);
      floorRef.current?.setColorAt(i, col.set(c));
    });
    cells.blocks.forEach(([x, y], i) => {
      m.makeTranslation(wx(x), 0.35, wz(y));
      blockRef.current?.setMatrixAt(i, m);
    });
    cells.water.forEach(([x, y], i) => {
      m.makeTranslation(wx(x), -0.2, wz(y));
      waterRef.current?.setMatrixAt(i, m);
    });
    for (const r of [floorRef, blockRef, waterRef]) {
      if (r.current) {
        r.current.instanceMatrix.needsUpdate = true;
        if (r.current.instanceColor) r.current.instanceColor.needsUpdate = true;
      }
    }
  }, [cells]);

  return (
    <group>
      <instancedMesh ref={floorRef} args={[undefined, undefined, cells.floor.length]}>
        <boxGeometry args={[0.98, 0.1, 0.98]} />
        <meshStandardMaterial />
      </instancedMesh>
      <instancedMesh ref={blockRef} args={[undefined, undefined, cells.blocks.length]}>
        <boxGeometry args={[0.96, 0.7, 0.96]} />
        <meshStandardMaterial color={C.block} flatShading />
      </instancedMesh>
      <instancedMesh ref={waterRef} args={[undefined, undefined, cells.water.length]}>
        <boxGeometry args={[1, 0.1, 1]} />
        <meshStandardMaterial color={C.water} emissive={C.water} emissiveIntensity={0.35} />
      </instancedMesh>
    </group>
  );
}

function ownerColor(session: GameSession, owner: number): string {
  if (owner < 0) return C.unowned;
  if (session.mode === "coop") return C.keeper;
  return owner === session.sim.lighters[0].team ? C.keeper : C.tallow;
}

function Lanterns({ session }: { session: GameSession }) {
  const bulbs = useRef<(THREE.Mesh | null)[]>([]);
  const glows = useRef<(THREE.Mesh | null)[]>([]);
  const col = useMemo(() => new THREE.Color(), []);
  useFrame(() => {
    session.sim.lanterns.forEach((l, i) => {
      const bulb = bulbs.current[i];
      const glow = glows.current[i];
      const k = l.light / SPEC.lantern.max_light;
      if (bulb) {
        const mat = bulb.material as THREE.MeshStandardMaterial;
        col.set(ownerColor(session, l.owner));
        mat.color.copy(col);
        mat.emissive.copy(col);
        mat.emissiveIntensity = l.light > 0 ? 0.6 + 2.4 * k : 0.25;
      }
      if (glow) {
        glow.visible = l.light > 0;
        const mat = glow.material as THREE.MeshBasicMaterial;
        mat.color.set(ownerColor(session, l.owner));
        mat.opacity = 0.08 + 0.17 * k;
      }
    });
  });
  return (
    <group>
      {session.sim.lanterns.map((l, i) => (
        <group key={i} position={[wx(l.x), 0, wz(l.y)]}>
          <mesh position={[0, 0.35, 0]}>
            <cylinderGeometry args={[0.04, 0.05, 0.7, 6]} />
            <meshStandardMaterial color="#2b2742" />
          </mesh>
          <mesh ref={(m) => {
              bulbs.current[i] = m;
            }} position={[0, 0.78, 0]}>
            <icosahedronGeometry args={[0.16, 0]} />
            <meshStandardMaterial toneMapped={false} />
          </mesh>
          <mesh ref={(m) => {
              glows.current[i] = m;
            }} position={[0, 0.02, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[3, 3]} />
            <meshBasicMaterial transparent depthWrite={false} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function Carts({ session }: { session: GameSession }) {
  const pips = useRef<(THREE.Mesh | null)[][]>([]);
  useFrame(() => {
    session.sim.carts.forEach((c, i) => {
      (pips.current[i] ?? []).forEach((p, k) => {
        if (p) p.visible = k < c.stock;
      });
    });
  });
  return (
    <group>
      {session.sim.carts.map((c, i) => (
        <group key={i} position={[wx(c.x), 0, wz(c.y)]}>
          <mesh position={[0, 0.18, 0]}>
            <boxGeometry args={[0.7, 0.3, 0.5]} />
            <meshStandardMaterial color="#b07a52" flatShading />
          </mesh>
          <mesh position={[0, 0.72, 0]}>
            <boxGeometry args={[0.8, 0.05, 0.6]} />
            <meshStandardMaterial color={C.haze} flatShading />
          </mesh>
          {[-0.35, 0.35].map((px) => (
            <mesh key={px} position={[px, 0.5, 0]}>
              <cylinderGeometry args={[0.025, 0.025, 0.45, 5]} />
              <meshStandardMaterial color="#2b2742" />
            </mesh>
          ))}
          {Array.from({ length: SPEC.cart.max_stock }, (_, k) => (
            <mesh
              key={k}
              ref={(m) => {
                pips.current[i] = pips.current[i] ?? [];
                pips.current[i][k] = m;
              }}
              position={[-0.2 + k * 0.2, 0.4, 0]}
            >
              <sphereGeometry args={[0.07, 8, 8]} />
              <meshStandardMaterial color={C.keeper} emissive={C.keeper} emissiveIntensity={2.5} toneMapped={false} />
            </mesh>
          ))}
        </group>
      ))}
    </group>
  );
}

function Lighter({ session, index, color, height }: { session: GameSession; index: number; color: string; height: number }) {
  const ref = useRef<THREE.Group>(null);
  const carry = useRef<(THREE.Mesh | null)[]>([]);
  useFrame(({ clock }) => {
    const lt = session.sim.lighters[index];
    const [x, y] = interp(session.prev.lighters[index], lt, session.alpha);
    if (ref.current) {
      const bob = Math.sin(clock.getElapsedTime() * 6 + index) * 0.04;
      ref.current.position.set(wx(x), bob, wz(y));
      ref.current.scale.setScalar(lt.stun > 0 ? 0.8 : 1);
    }
    carry.current.forEach((m, k) => {
      if (m) m.visible = k < lt.carry;
    });
  });
  return (
    <group ref={ref}>
      <mesh position={[0, height / 2, 0]}>
        <capsuleGeometry args={[0.22, height - 0.44, 4, 8]} />
        <meshStandardMaterial color={color} flatShading />
      </mesh>
      <pointLight position={[0, height + 0.2, 0]} color={color} intensity={1.2} distance={2.5} />
      {Array.from({ length: SPEC.max_carry }, (_, k) => (
        <mesh key={k} ref={(m) => {
              carry.current[k] = m;
            }} position={[-0.2 + k * 0.2, height + 0.25, 0]}>
          <sphereGeometry args={[0.07, 8, 8]} />
          <meshStandardMaterial color={C.keeper} emissive={C.keeper} emissiveIntensity={3} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function Shades({ session }: { session: GameSession }) {
  const MAX = Math.max(...SPEC.shade.schedule.map(([, n]) => n));
  const refs = useRef<(THREE.Group | null)[]>([]);
  useFrame(({ clock }) => {
    for (let i = 0; i < MAX; i++) {
      const g = refs.current[i];
      if (!g) continue;
      const s = session.sim.shades[i];
      g.visible = !!s;
      if (!s) continue;
      const [x, y] = interp(session.prev.shades[i], s, session.alpha);
      const pulse = 1 + Math.sin(clock.getElapsedTime() * 3 + i) * 0.08;
      g.position.set(wx(x), 0.03, wz(y));
      g.scale.set(pulse * (s.sated > 0 ? 0.7 : 1), 1, pulse * (s.sated > 0 ? 0.7 : 1));
    }
  });
  return (
    <group>
      {Array.from({ length: MAX }, (_, i) => (
        <group key={i} ref={(g) => {
              refs.current[i] = g;
            }} visible={false}>
          <mesh position={[0, 0.06, 0]}>
            <cylinderGeometry args={[0.42, 0.48, 0.12, 12]} />
            <meshStandardMaterial color={C.shade} roughness={0.2} />
          </mesh>
          {[-0.12, 0.12].map((ex) => (
            <mesh key={ex} position={[ex, 0.16, 0.15]}>
              <sphereGeometry args={[0.06, 8, 8]} />
              <meshStandardMaterial color={C.eye} emissive={C.eye} emissiveIntensity={1.5} toneMapped={false} />
            </mesh>
          ))}
        </group>
      ))}
    </group>
  );
}

function Driver({ session }: { session: GameSession }) {
  useFrame((_, dt) => session.update(dt * 1000));
  return null;
}

function CameraRig() {
  const { camera, size } = useThree();
  useLayoutEffect(() => {
    const aspect = size.width / Math.max(1, size.height);
    // Fit the whole 24x24 board: wider screens need less distance than tall ones.
    const dist = aspect < 1.2 ? 40 / Math.max(aspect, 0.55) : 36;
    camera.position.set(0, dist * 0.86, dist * 0.5);
    camera.lookAt(0, 0, 0.6);
  }, [camera, size]);
  return null;
}

export default function MarketScene({ session }: { session: GameSession }) {
  const agentColor = session.mode === "coop" ? C.wick : C.tallow;
  return (
    <Canvas camera={{ fov: 40 }} dpr={[1, 2]} fallback={<div className="h-full w-full bg-night" />}>
      <color attach="background" args={[C.night]} />
      <fog attach="fog" args={[C.night, 40, 90]} />
      <hemisphereLight args={["#E58FA0", "#2b2742", 1.1]} />
      <ambientLight intensity={0.25} color="#a99be6" />
      <directionalLight position={[-6, 12, 4]} intensity={0.9} color="#c9bfff" />
      <CameraRig />
      <Driver session={session} />
      <Terrain grid={session.sim.grid} />
      <Lanterns session={session} />
      <Carts session={session} />
      <Lighter session={session} index={0} color={C.keeper} height={0.9} />
      <Lighter session={session} index={1} color={agentColor} height={0.7} />
      <Shades session={session} />
    </Canvas>
  );
}
