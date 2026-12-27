"use client";

/**
 * Character models in /play (Phase 6.5): the Keeper, Wick or Tallow, the Shades, Snuff and the
 * Fence, from characters.glb (art/blender/build_characters.py). Motion comes from lib/game/motion.ts
 * and reads the session (one player or a room) each frame; nothing here changes the simulation.
 *
 * Role markers use shape plus colour: every character has its own silhouette, and the two lighters
 * also stand on a ground ring in their team colour, the same colour as the lanterns they light.
 */

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef, type MutableRefObject, type RefObject } from "react";
import * as THREE from "three";
import {
  flameFlicker,
  flameLean,
  heading,
  hoverY,
  ripple,
  shadeBreath,
  shadeRise,
  squash,
  stepHop,
  turnToward,
  walkerStretch,
  wingAngle,
} from "@/lib/game/motion";
import { TOOL_COLOR } from "@/lib/game/palette";
import type { Pos, ViewSession } from "@/lib/game/session";
import { SPEC } from "@/lib/sim2/sim";
import { C, interp, unitY, useBoard, type Board } from "./board";
import type { Characters } from "./Kit";

/** A glowing copy of the Glow material in one colour (bloom-friendly, not tone mapped). */
function glowMaterial(base: THREE.Material, color: string, intensity: number): THREE.MeshStandardMaterial {
  const m = (base as THREE.MeshStandardMaterial).clone();
  m.color.set(color);
  m.emissive.set(color);
  m.emissiveIntensity = intensity;
  m.toneMapped = false;
  return m;
}

/** Shared per-unit bookkeeping: place the root, turn it toward its travel, report whether it moves. */
function useMover() {
  const yaw = useRef(0);
  return (g: THREE.Object3D, board: Board, prev: Pos | null | undefined, cur: Pos, alpha: number, dt: number, lift = 0) => {
    const [x, y] = interp(prev, cur, alpha);
    const dx = prev ? cur.x - prev.x : 0;
    const dy = prev ? cur.y - prev.y : 0;
    const moving = (dx !== 0 || dy !== 0) && alpha < 1;
    yaw.current = turnToward(yaw.current, heading(dx, dy, yaw.current), dt);
    g.position.set(board.wx(x), unitY(board, prev, cur, alpha) + lift, board.wz(y));
    g.rotation.y = yaw.current;
    return moving;
  };
}

/**
 * Ground ring in a team colour under a lighter. `double` draws two thin rings instead of one solid
 * ring, so Wick (orange) reads apart from the Keeper (amber) by shape as well as colour.
 */
function RoleRing({ color, double = false }: { color: string; double?: boolean }) {
  const bands: [number, number][] = double
    ? [
        [0.3, 0.35],
        [0.42, 0.47],
      ]
    : [[0.34, 0.44]];
  return (
    <>
      {bands.map(([a, b]) => (
        <mesh key={a} position={[0, 0.015, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[a, b, 24]} />
          <meshBasicMaterial color={color} transparent opacity={0.8} toneMapped={false} depthWrite={false} />
        </mesh>
      ))}
    </>
  );
}

/**
 * A copy of a palette material that also glows faintly in its own colours, so a character's
 * coat keeps its hue at night instead of sinking to brown (the 6.5 note on the Keeper).
 */
function nightLift(src: THREE.Material, k: number): THREE.Material {
  const m = (src as THREE.MeshStandardMaterial).clone();
  m.emissive = new THREE.Color("#ffffff");
  m.emissiveMap = m.map;
  m.emissiveIntensity = k;
  return m;
}

/** Carried embers above the head and the held tool at the hip (same as the grey-box). */
function Carried({ carry, tool, top }: { carry: MutableRefObject<(THREE.Mesh | null)[]>; tool: RefObject<THREE.Mesh>; top: number }) {
  return (
    <>
      {Array.from({ length: SPEC.max_carry }, (_, k) => (
        <mesh
          key={k}
          ref={(m) => {
            carry.current[k] = m;
          }}
          position={[-0.2 + k * 0.2, top + 0.22, 0]}
        >
          <sphereGeometry args={[0.07, 8, 8]} />
          <meshStandardMaterial color={C.keeper} emissive={C.keeper} emissiveIntensity={3} toneMapped={false} />
        </mesh>
      ))}
      <mesh ref={tool} position={[-0.3, top * 0.45, 0]} visible={false}>
        <boxGeometry args={[0.12, 0.12, 0.12]} />
        <meshStandardMaterial />
      </mesh>
    </>
  );
}

/** Lighter state shared by the Keeper, Wick and Tallow: embers, tool, stun. */
function useLighterBits(session: ViewSession, index: number) {
  const carry = useRef<(THREE.Mesh | null)[]>([]);
  const tool = useRef<THREE.Mesh>(null);
  const sync = () => {
    const lt = session.sim.lighters[index];
    carry.current.forEach((m, k) => {
      if (m) m.visible = k < lt.carry;
    });
    if (tool.current) {
      tool.current.visible = lt.tool > 0;
      (tool.current.material as THREE.MeshStandardMaterial).color.set(TOOL_COLOR[lt.tool]);
    }
    return lt;
  };
  return { carry, tool, sync };
}

/** A Keeper: the player in lighter 0, or (in a room) the second person in lighter 1, in `color`. */
export function KeeperModel({
  session,
  chars,
  lights = true,
  index = 0,
  color = C.keeper,
}: {
  session: ViewSession;
  chars: Characters;
  lights?: boolean;
  index?: number;
  color?: string;
}) {
  const board = useBoard(session);
  const root = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const move = useMover();
  const bits = useLighterBits(session, index);
  const bulb = useMemo(() => glowMaterial(chars.keeper_bulb.material, color, 2.5), [chars, color]);
  const coat = useMemo(() => nightLift(chars.keeper.material, 0.35), [chars]);
  useFrame(({ clock }, dt) => {
    const lt = bits.sync();
    if (!root.current || !body.current) return;
    const t = clock.getElapsedTime();
    const v = session.lighterView(index);
    const moving = move(root.current, board, v.prev, v.cur, v.alpha, dt);
    const [w, h] = squash(walkerStretch(t, moving, lt.stun > 0));
    body.current.scale.set(w, h, w);
    body.current.position.y = stepHop(t, moving);
  });
  return (
    <group ref={root}>
      <RoleRing color={color} />
      <group ref={body}>
        <mesh geometry={chars.keeper.geometry} material={coat} />
        <mesh geometry={chars.keeper_bulb.geometry} material={bulb} />
        {lights && <pointLight position={[0.38, 0.95, 0]} color={color} intensity={1.2} distance={2.5} />}
      </group>
      <Carried carry={bits.carry} tool={bits.tool} top={1.1} />
    </group>
  );
}

export function WickModel({ session, chars, lights = true }: { session: ViewSession; chars: Characters; lights?: boolean }) {
  const board = useBoard(session);
  const root = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const flame = useRef<THREE.Group>(null);
  const move = useMover();
  const bits = useLighterBits(session, 1);
  const fire = useMemo(() => glowMaterial(chars.wick_flame.material, C.wick, 2.2), [chars]);
  useFrame(({ clock }, dt) => {
    const lt = bits.sync();
    if (!root.current || !body.current || !flame.current) return;
    const t = clock.getElapsedTime();
    const v = session.lighterView(1);
    const moving = move(root.current, board, v.prev, v.cur, v.alpha, dt);
    const [w, h] = squash(walkerStretch(t, moving, lt.stun > 0, 1.3));
    body.current.scale.set(w, h, w);
    body.current.rotation.z = moving ? 0.14 * Math.sin(t * 10) : 0; // waddle
    const f = flameFlicker(t, 0.7);
    flame.current.scale.set(f, f * 1.1, f);
    const [lx, lz] = flameLean(moving);
    flame.current.rotation.x = THREE.MathUtils.lerp(flame.current.rotation.x, lx, Math.min(1, dt * 8));
    flame.current.rotation.z = lz;
  });
  return (
    <group ref={root}>
      <RoleRing color={C.wick} double />
      <group ref={body}>
        <mesh geometry={chars.wick.geometry} material={chars.wick.material} />
        {/* The flame pivots at the wick's tip (y 0.5). */}
        <group ref={flame} position={[0, 0.5, 0]}>
          <mesh position={[0, -0.5, 0]} geometry={chars.wick_flame.geometry} material={fire} />
        </group>
        {lights && <pointLight position={[0, 0.7, 0]} color={C.wick} intensity={1} distance={2.2} />}
      </group>
      <Carried carry={bits.carry} tool={bits.tool} top={0.75} />
    </group>
  );
}

const WINGS: { side: 1 | -1; pos: [number, number, number]; size: number; phase: number }[] = [
  { side: 1, pos: [0.08, 0.04, 0.05], size: 1, phase: 0 },
  { side: -1, pos: [-0.08, 0.04, 0.05], size: 1, phase: 0 },
  { side: 1, pos: [0.07, 0.0, -0.1], size: 0.75, phase: 0.5 },
  { side: -1, pos: [-0.07, 0.0, -0.1], size: 0.75, phase: 0.5 },
];

export function TallowModel({ session, chars, lights = true }: { session: ViewSession; chars: Characters; lights?: boolean }) {
  const board = useBoard(session);
  const root = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const wings = useRef<(THREE.Mesh | null)[]>([]);
  const move = useMover();
  const bits = useLighterBits(session, 1);
  const glowBody = useMemo(() => {
    const m = (chars.tallow.material as THREE.MeshStandardMaterial).clone();
    m.emissive.set(C.tallow);
    m.emissiveIntensity = 0.35;
    return m;
  }, [chars]);
  const wingMat = useMemo(() => {
    const m = (chars.tallow_wing.material as THREE.MeshStandardMaterial).clone();
    m.transparent = true;
    m.opacity = 0.75;
    m.depthWrite = false;
    m.side = THREE.DoubleSide;
    return m;
  }, [chars]);
  useFrame(({ clock }, dt) => {
    const lt = bits.sync();
    if (!root.current || !body.current) return;
    const t = clock.getElapsedTime();
    const v = session.lighterView(1);
    move(root.current, board, v.prev, v.cur, v.alpha, dt);
    const stunned = lt.stun > 0;
    // Stunned, the moth sinks and its wings slow; otherwise it hovers at about 0.55 cells.
    body.current.position.y = stunned ? 0.25 : hoverY(t);
    wings.current.forEach((w, k) => {
      if (w) w.rotation.z = wingAngle(t, stunned ? 2 : 10, WINGS[k].phase);
    });
  });
  return (
    <group ref={root}>
      <RoleRing color={C.tallow} />
      <group ref={body}>
        <mesh geometry={chars.tallow.geometry} material={glowBody} />
        {WINGS.map((wg, k) => (
          <group key={k} position={wg.pos} scale={[wg.side * wg.size, wg.size, wg.size]}>
            <mesh
              ref={(m) => {
                wings.current[k] = m;
              }}
              geometry={chars.tallow_wing.geometry}
              material={wingMat}
            />
          </group>
        ))}
        {lights && <pointLight position={[0, 0.2, 0]} color={C.tallow} intensity={0.8} distance={2.2} />}
      </group>
      <Carried carry={bits.carry} tool={bits.tool} top={0.6} />
    </group>
  );
}

/**
 * Every Shade as one InstancedMesh each for the body, the eyes and the ripple ring. A Shade rises
 * out of its puddle when it appears, breathes, shrinks while sated, and a pale ring ripples outward
 * so it reads against the dark floor.
 */
export function ShadesModel({ session, chars }: { session: ViewSession; chars: Characters }) {
  const board = useBoard(session);
  const MAX = Math.max(...SPEC.shade.schedule.map(([, n]) => n));
  const bodyRef = useRef<THREE.InstancedMesh>(null);
  const eyeRef = useRef<THREE.InstancedMesh>(null);
  const ringRef = useRef<THREE.InstancedMesh>(null);
  const born = useRef<(number | null)[]>(Array(MAX).fill(null));
  const yaw = useRef<number[]>(Array(MAX).fill(0));
  const eyes = useMemo(() => glowMaterial(chars.shade_eyes.material, C.eye, 1.6), [chars]);
  const tmp = useMemo(
    () => ({ m: new THREE.Matrix4(), q: new THREE.Quaternion(), p: new THREE.Vector3(), s: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0), c: new THREE.Color(), zero: new THREE.Matrix4().makeScale(0, 0, 0) }),
    [],
  );
  const ringGeo = useMemo(() => new THREE.RingGeometry(0.52, 0.6, 28).rotateX(-Math.PI / 2), []);
  useFrame(({ clock }, dt) => {
    const t = clock.getElapsedTime();
    const { m, q, p, s, up, c, zero } = tmp;
    const body = bodyRef.current;
    const eye = eyeRef.current;
    const ring = ringRef.current;
    if (!body || !eye || !ring) return;
    for (let i = 0; i < MAX; i++) {
      const sh = session.sim.shades[i];
      if (!sh) {
        born.current[i] = null;
        body.setMatrixAt(i, zero);
        eye.setMatrixAt(i, zero);
        ring.setMatrixAt(i, zero);
        continue;
      }
      if (born.current[i] === null) born.current[i] = t;
      const prev = session.prev.shades[i];
      const [x, y] = interp(prev, sh, session.alpha);
      const dx = prev ? sh.x - prev.x : 0;
      const dy = prev ? sh.y - prev.y : 0;
      yaw.current[i] = turnToward(yaw.current[i], heading(dx, dy, yaw.current[i]), dt, 8);
      const rise = shadeRise(t - (born.current[i] ?? t));
      const sated = sh.sated > 0;
      const [w, h] = squash(shadeBreath(t, sated, i));
      const k = sated ? 0.7 : 1;
      p.set(board.wx(x), unitY(board, prev, sh, session.alpha) + 0.01, board.wz(y));
      q.setFromAxisAngle(up, yaw.current[i]);
      s.set(w * k * Math.max(0.3, rise), h * k * rise, w * k * Math.max(0.3, rise));
      m.compose(p, q, s);
      body.setMatrixAt(i, m);
      eye.setMatrixAt(i, rise > 0.6 ? m : zero);
      const r = ripple(t, i * 0.37);
      s.setScalar(r.scale * k);
      m.compose(p, q, s);
      ring.setMatrixAt(i, m);
      ring.setColorAt(i, c.set(C.eye).multiplyScalar(r.brightness));
    }
    body.instanceMatrix.needsUpdate = true;
    eye.instanceMatrix.needsUpdate = true;
    ring.instanceMatrix.needsUpdate = true;
    if (ring.instanceColor) ring.instanceColor.needsUpdate = true;
  });
  return (
    <group>
      <instancedMesh ref={bodyRef} args={[chars.shade.geometry, chars.shade.material, MAX]} frustumCulled={false} />
      <instancedMesh ref={eyeRef} args={[chars.shade_eyes.geometry, eyes, MAX]} frustumCulled={false} />
      <instancedMesh ref={ringRef} args={[ringGeo, undefined, MAX]} frustumCulled={false}>
        <meshBasicMaterial blending={THREE.AdditiveBlending} transparent depthWrite={false} toneMapped={false} />
      </instancedMesh>
    </group>
  );
}

export function SnuffModel({ session, chars }: { session: ViewSession; chars: Characters }) {
  const board = useBoard(session);
  const root = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const loot = useRef<(THREE.Mesh | null)[]>([]);
  const move = useMover();
  useFrame(({ clock }, dt) => {
    const th = session.sim.thief;
    if (!root.current || !body.current) return;
    root.current.visible = th !== null;
    if (!th) return;
    const t = clock.getElapsedTime();
    const moving = move(root.current, board, session.prev.thief, th, session.alpha, dt);
    const [w, h] = squash(th.stun > 0 ? -0.5 : moving ? 0.06 * Math.sin(t * 18) : 0);
    body.current.scale.set(w, h, w);
    body.current.position.y = moving ? 0.04 * Math.abs(Math.sin(t * 9)) : 0;
    loot.current.forEach((m, k) => {
      if (m) m.visible = k < th.carry;
    });
  });
  return (
    <group ref={root} visible={false}>
      <group ref={body}>
        <mesh geometry={chars.snuff.geometry} material={chars.snuff.material} />
      </group>
      {Array.from({ length: SPEC.thief.max_carry }, (_, k) => (
        <mesh
          key={k}
          ref={(m) => {
            loot.current[k] = m;
          }}
          position={[-0.15 + k * 0.15, 0.68, -0.15]}
        >
          <sphereGeometry args={[0.055, 8, 8]} />
          <meshStandardMaterial color={C.keeper} emissive={C.keeper} emissiveIntensity={2} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

export function FenceModel({ session, chars }: { session: ViewSession; chars: Characters }) {
  const board = useBoard(session);
  const root = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const sign = useRef<THREE.Mesh>(null);
  const move = useMover();
  useFrame(({ clock }, dt) => {
    const mc = session.sim.merchant;
    if (!root.current || !body.current) return;
    root.current.visible = mc !== null;
    if (!mc) return;
    const t = clock.getElapsedTime();
    const moving = move(root.current, board, session.prev.merchant, mc, session.alpha, dt);
    body.current.rotation.z = moving ? 0.06 * Math.sin(t * 8) : 0.02 * Math.sin(t * 1.5);
    if (sign.current) {
      sign.current.rotation.y = t * 1.2;
      const mat = sign.current.material as THREE.MeshStandardMaterial;
      mat.color.set(TOOL_COLOR[mc.offer]);
      mat.emissive.set(TOOL_COLOR[mc.offer]);
    }
  });
  return (
    <group ref={root} visible={false}>
      <group ref={body}>
        <mesh geometry={chars.fence.geometry} material={chars.fence.material} />
      </group>
      {/* Today's offer floats above the trader, in the tool's colour. */}
      <mesh ref={sign} position={[0, 1.3, 0]}>
        <octahedronGeometry args={[0.14, 0]} />
        <meshStandardMaterial emissiveIntensity={1.4} toneMapped={false} />
      </mesh>
    </group>
  );
}
