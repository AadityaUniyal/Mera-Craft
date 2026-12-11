"use client";

/**
 * Week 0 placeholder hero: a procedural floating market isle at dusk.
 * Purely decorative. No AI runs here. Real Blender assets replace these
 * primitives in Week 5 (GAME_PLAN.md §4).
 */

import { Canvas, useFrame } from "@react-three/fiber";
import { Float, Sparkles } from "@react-three/drei";
import { useMemo, useRef } from "react";
import * as THREE from "three";

const PALETTE = {
  night: "#1B1838",
  rock: "#2B2742",
  moss: "#5A8F6A",
  teal: "#1F5C63",
  wood: "#6B4A3A",
  awningA: "#E58FA0",
  awningB: "#1F5C63",
  ember: "#FFB347",
  tallow: "#63E6D2",
};

// Tiny deterministic RNG (Park–Miller) so the layout is stable across renders.
function rng(seed: number) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

function Stall({ position, rotation, awning }: { position: [number, number, number]; rotation: number; awning: string }) {
  return (
    <group position={position} rotation={[0, rotation, 0]}>
      <mesh position={[0, 0.25, 0]}>
        <boxGeometry args={[0.7, 0.5, 0.5]} />
        <meshStandardMaterial color={PALETTE.wood} flatShading />
      </mesh>
      <mesh position={[0, 0.72, 0]} rotation={[0, Math.PI / 4, 0]}>
        <coneGeometry args={[0.62, 0.35, 4]} />
        <meshStandardMaterial color={awning} flatShading />
      </mesh>
      <Lantern position={[0.42, 0.55, 0.2]} />
    </group>
  );
}

function Lantern({ position }: { position: [number, number, number] }) {
  return (
    <mesh position={position}>
      <icosahedronGeometry args={[0.08, 0]} />
      <meshStandardMaterial color={PALETTE.ember} emissive={PALETTE.ember} emissiveIntensity={3} toneMapped={false} />
    </mesh>
  );
}

function Moth({ reduced }: { reduced: boolean }) {
  const group = useRef<THREE.Group>(null);
  const left = useRef<THREE.Mesh>(null);
  const right = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (reduced || !group.current) return;
    const t = clock.getElapsedTime();
    const r = 1.9;
    group.current.position.set(Math.cos(t * 0.5) * r, 1.6 + Math.sin(t * 1.3) * 0.15, Math.sin(t * 0.5) * r);
    group.current.rotation.y = -t * 0.5;
    const flap = Math.sin(t * 18) * 0.7;
    if (left.current) left.current.rotation.z = flap;
    if (right.current) right.current.rotation.z = -flap;
  });
  return (
    <group ref={group} position={[1.9, 1.6, 0]}>
      <pointLight color={PALETTE.tallow} intensity={4} distance={2.5} />
      <mesh>
        <sphereGeometry args={[0.07, 8, 8]} />
        <meshStandardMaterial color={PALETTE.ember} emissive={PALETTE.tallow} emissiveIntensity={1.5} />
      </mesh>
      <mesh ref={left} position={[0, 0, 0.1]}>
        <planeGeometry args={[0.14, 0.18]} />
        <meshStandardMaterial color={PALETTE.tallow} transparent opacity={0.75} side={THREE.DoubleSide} />
      </mesh>
      <mesh ref={right} position={[0, 0, -0.1]}>
        <planeGeometry args={[0.14, 0.18]} />
        <meshStandardMaterial color={PALETTE.tallow} transparent opacity={0.75} side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

function Isle({ reduced }: { reduced: boolean }) {
  const root = useRef<THREE.Group>(null);
  useFrame((_, dt) => {
    if (!reduced && root.current) root.current.rotation.y += dt * 0.08;
  });

  const stalls = useMemo(() => {
    const rand = rng(1337);
    return Array.from({ length: 7 }, (_, i) => {
      const a = (i / 7) * Math.PI * 2 + rand() * 0.3;
      const r = 1.15 + rand() * 0.35;
      return {
        position: [Math.cos(a) * r, 0, Math.sin(a) * r] as [number, number, number],
        rotation: -a + Math.PI / 2,
        awning: i % 2 ? PALETTE.awningA : PALETTE.awningB,
      };
    });
  }, []);

  return (
    <group ref={root}>
      {/* rock body */}
      <mesh position={[0, -0.7, 0]}>
        <coneGeometry args={[2.1, 1.6, 9]} />
        <meshStandardMaterial color={PALETTE.rock} flatShading />
      </mesh>
      {/* moss top */}
      <mesh position={[0, 0.02, 0]}>
        <cylinderGeometry args={[2.1, 2.1, 0.12, 9]} />
        <meshStandardMaterial color={PALETTE.moss} flatShading />
      </mesh>
      {/* canal ring */}
      <mesh position={[0, 0.085, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.55, 0.75, 24]} />
        <meshStandardMaterial color={PALETTE.teal} emissive={PALETTE.teal} emissiveIntensity={0.4} />
      </mesh>
      {/* lamp tower */}
      <mesh position={[0, 0.55, 0]}>
        <cylinderGeometry args={[0.18, 0.26, 1.0, 6]} />
        <meshStandardMaterial color={PALETTE.wood} flatShading />
      </mesh>
      <mesh position={[0, 1.15, 0]}>
        <octahedronGeometry args={[0.2, 0]} />
        <meshStandardMaterial color={PALETTE.ember} emissive={PALETTE.ember} emissiveIntensity={4} toneMapped={false} />
      </mesh>
      <pointLight position={[0, 1.2, 0]} color={PALETTE.ember} intensity={6} distance={4.5} />
      {stalls.map((s, i) => (
        <Stall key={i} {...s} />
      ))}
    </group>
  );
}

export default function IsleScene() {
  const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return (
    <Canvas
      camera={{ position: [4.2, 2.6, 4.2], fov: 38 }}
      dpr={[1, 2]}
      gl={{ antialias: true }}
      fallback={<div className="h-full w-full bg-night" aria-hidden />}
      aria-label="A small floating market island with glowing lanterns and a circling moth"
      role="img"
    >
      <color attach="background" args={[PALETTE.night]} />
      <fog attach="fog" args={[PALETTE.night, 6, 13]} />
      <hemisphereLight args={["#E58FA0", "#0D0B14", 0.5]} />
      <directionalLight position={[-3, 4, -2]} intensity={0.35} color="#8f7bd6" />
      <Float speed={reduced ? 0 : 1.2} rotationIntensity={0} floatIntensity={reduced ? 0 : 0.6}>
        <Isle reduced={reduced} />
        <Moth reduced={reduced} />
      </Float>
      {!reduced && <Sparkles count={60} scale={[6, 3, 6]} position={[0, 1.2, 0]} size={2.5} speed={0.3} color={PALETTE.ember} />}
    </Canvas>
  );
}
