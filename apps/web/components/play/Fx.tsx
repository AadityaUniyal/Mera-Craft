"use client";

/**
 * Game-feel layer for /play (Phase 6.6): ember particles, lantern flares, catch shake, the dawn
 * camera move and the dawn light grade. It only reads the GameSession; the sim never sees it.
 * One InstancedMesh draws every ember and the flare rings are a fixed pool, so the layer adds a
 * handful of draw calls. Nothing is allocated per frame; one small array per sim tick (5 Hz).
 */

import { useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import {
  EmberPool,
  QUALITY,
  dawnCamera,
  dawnMix,
  flare,
  fxRandom,
  lanternChanges,
  shakeOffset,
  type CameraPose,
  type Quality,
} from "@/lib/game/feel";
import type { GameSession } from "@/lib/game/session";
import { SPEC } from "@/lib/sim2/sim";
import { C, useBoard } from "./board";

const BULB_Y = 0.8;

/** Embers drifting off lit lanterns, bursts when a lantern is fed, scatter when a Keeper is caught. */
export function Embers({ session, quality }: { session: GameSession; quality: Quality }) {
  const q = QUALITY[quality];
  const board = useBoard(session);
  const pool = useMemo(() => new EmberPool(q.particles), [q.particles]);
  const rnd = useMemo(() => fxRandom(session.seed + 1), [session.seed]);
  const mesh = useRef<THREE.InstancedMesh>(null);
  const seen = useRef({ tick: -1, lights: session.sim.lanterns.map((l) => l.light), ambient: 0 });
  const m = useMemo(() => new THREE.Matrix4(), []);
  const flareStart = useRef<number[]>(session.sim.lanterns.map(() => -99));
  const rings = useRef<(THREE.Mesh | null)[]>([]);

  useFrame(({ clock }, dt) => {
    const now = clock.getElapsedTime();
    const sim = session.sim;
    const step = Math.min(dt, 0.05);

    // New ticks: flares and bursts for fed lanterns, scatter for catches.
    if (sim.tick !== seen.current.tick) {
      const lights = sim.lanterns.map((l) => l.light);
      const { up } = lanternChanges(seen.current.lights, lights);
      for (const i of up) {
        const l = sim.lanterns[i];
        flareStart.current[i] = now;
        for (let k = 0; k < 10; k++) {
          const a = rnd() * Math.PI * 2;
          const sp = 0.6 + rnd() * 1.2;
          pool.spawn(
            { x: board.wx(l.x), y: board.baseY(l.x, l.y) + BULB_Y, z: board.wz(l.y) },
            { x: Math.cos(a) * sp, y: 1 + rnd() * 1.5, z: Math.sin(a) * sp },
            0.7 + rnd() * 0.6,
            0.07,
          );
        }
      }
      for (const e of session.lastEvents) {
        if (e.type !== "caught" || e.lighter === undefined || e.tick !== sim.tick) continue;
        const lt = sim.lighters[e.lighter];
        for (let k = 0; k < 14; k++) {
          const a = rnd() * Math.PI * 2;
          const sp = 1.5 + rnd() * 2;
          pool.spawn(
            { x: board.wx(lt.x), y: board.baseY(lt.x, lt.y) + 0.6, z: board.wz(lt.y) },
            { x: Math.cos(a) * sp, y: 0.5 + rnd(), z: Math.sin(a) * sp },
            0.5 + rnd() * 0.4,
            0.06,
          );
        }
      }
      seen.current.tick = sim.tick;
      seen.current.lights = lights;
    }

    // Ambient embers rising off lit lanterns (High only, and not after dawn).
    if (q.ambientEmbers && !session.done) {
      seen.current.ambient += step;
      while (seen.current.ambient > 0.12) {
        seen.current.ambient -= 0.12;
        const l = sim.lanterns[Math.floor(rnd() * sim.lanterns.length)];
        if (!l || l.light <= 0) continue;
        pool.spawn(
          { x: board.wx(l.x) + (rnd() - 0.5) * 0.2, y: board.baseY(l.x, l.y) + BULB_Y, z: board.wz(l.y) + (rnd() - 0.5) * 0.2 },
          { x: (rnd() - 0.5) * 0.3, y: 0.3 + rnd() * 0.3, z: (rnd() - 0.5) * 0.3 },
          1.6 + rnd() * 1.2,
          0.035 + 0.02 * (l.light / SPEC.lantern.max_light),
        );
      }
    }

    pool.step(step);
    const im = mesh.current;
    if (im) {
      for (let i = 0; i < pool.size; i++) {
        const s = pool.sizeOf(i);
        const j = i * 3;
        m.makeScale(s, s, s).setPosition(pool.pos[j], pool.pos[j + 1], pool.pos[j + 2]);
        im.setMatrixAt(i, m);
      }
      im.instanceMatrix.needsUpdate = true;
    }

    // Flare rings around freshly fed lanterns.
    sim.lanterns.forEach((l, i) => {
      const r = rings.current[i];
      if (!r) return;
      const f = flare(now - flareStart.current[i]);
      r.visible = f > 0;
      if (f > 0) {
        const grow = 0.4 + (1 - f) * 1.6;
        r.scale.setScalar(grow);
        (r.material as THREE.MeshBasicMaterial).opacity = 0.85 * f;
        (r.material as THREE.MeshBasicMaterial).color.set(l.owner === 1 && session.mode === "race" ? C.tallow : C.keeper);
      }
    });
  });

  return (
    <group>
      <instancedMesh ref={mesh} args={[undefined, undefined, pool.size]} frustumCulled={false}>
        <icosahedronGeometry args={[1, 0]} />
        <meshBasicMaterial color={C.keeper} toneMapped={false} transparent opacity={0.95} blending={THREE.AdditiveBlending} depthWrite={false} />
      </instancedMesh>
      {session.sim.lanterns.map((l, i) => (
        <mesh
          key={i}
          ref={(r) => {
            rings.current[i] = r;
          }}
          position={[board.wx(l.x), board.baseY(l.x, l.y) + 0.04, board.wz(l.y)]}
          rotation={[-Math.PI / 2, 0, 0]}
          visible={false}
        >
          <ringGeometry args={[0.55, 0.7, 28]} />
          <meshBasicMaterial transparent toneMapped={false} depthWrite={false} blending={THREE.AdditiveBlending} side={THREE.DoubleSide} />
        </mesh>
      ))}
    </group>
  );
}

const NIGHT = { hemiSky: new THREE.Color("#E58FA0"), hemiGround: new THREE.Color("#3a3560"), dir: new THREE.Color("#c9bfff"), bg: new THREE.Color(C.night) };
const DAWN = { hemiSky: new THREE.Color("#ffd6a8"), hemiGround: new THREE.Color("#6b5a7a"), dir: new THREE.Color("#ffc58a"), bg: new THREE.Color("#4a3a5c") };

/**
 * Camera and lights: fits the board, shakes on the human's catch, and at dawn moves down across
 * the market while the lights warm.
 */
export function CameraAndLights({ session }: { session: GameSession }) {
  const { camera, size, scene } = useThree();
  const base = useRef<CameraPose>({ pos: { x: 0, y: 30, z: 18 }, target: { x: 0, y: 0, z: 0.6 } });
  const catchAt = useRef({ tick: -1, time: -99 });
  const dawnAt = useRef(-1);
  const hemi = useRef<THREE.HemisphereLight>(null);
  const dir = useRef<THREE.DirectionalLight>(null);
  const bg = useMemo(() => new THREE.Color(C.night), []);

  useLayoutEffect(() => {
    const aspect = size.width / Math.max(1, size.height);
    // Fit the whole board: wider screens need less distance than tall ones.
    const k = session.sim.size / 24;
    const dist = (aspect < 1.2 ? 40 / Math.max(aspect, 0.55) : 36) * k;
    base.current = { pos: { x: 0, y: dist * 0.86, z: dist * 0.5 }, target: { x: 0, y: 0, z: 0.6 } };
    camera.position.set(base.current.pos.x, base.current.pos.y, base.current.pos.z);
    camera.lookAt(0, 0, 0.6);
  }, [camera, size, session.sim.size]);

  useFrame(({ clock }) => {
    const now = clock.getElapsedTime();
    if (session.lastCatchTick !== catchAt.current.tick) catchAt.current = { tick: session.lastCatchTick, time: now };
    if (session.done && dawnAt.current < 0) dawnAt.current = now;
    const t = dawnAt.current < 0 ? 0 : now - dawnAt.current;
    const pose = dawnCamera(base.current, t);
    const [sx, sz] = shakeOffset(now - catchAt.current.time);
    camera.position.set(pose.pos.x + sx, pose.pos.y, pose.pos.z + sz);
    camera.lookAt(pose.target.x + sx, pose.target.y, pose.target.z + sz);

    const k = dawnMix(t);
    if (hemi.current) {
      hemi.current.color.copy(NIGHT.hemiSky).lerp(DAWN.hemiSky, k);
      hemi.current.groundColor.copy(NIGHT.hemiGround).lerp(DAWN.hemiGround, k);
      hemi.current.intensity = 1.25 + 0.5 * k;
    }
    if (dir.current) {
      dir.current.color.copy(NIGHT.dir).lerp(DAWN.dir, k);
      dir.current.intensity = 0.9 + 0.8 * k;
    }
    bg.copy(NIGHT.bg).lerp(DAWN.bg, k);
    if (scene.background instanceof THREE.Color) scene.background.copy(bg);
    if (scene.fog instanceof THREE.Fog) scene.fog.color.copy(bg);
  });

  return (
    <>
      <hemisphereLight ref={hemi} args={[NIGHT.hemiSky, NIGHT.hemiGround, 1.25]} />
      <ambientLight intensity={0.25} color="#a99be6" />
      <directionalLight ref={dir} position={[-6, 12, 4]} intensity={0.9} color={NIGHT.dir} />
    </>
  );
}
