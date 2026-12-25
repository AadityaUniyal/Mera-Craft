"use client";

/**
 * Lighting test diorama for Phase 6.3: a small piece of Canal Walk with the four
 * characters of the vertical slice as primitive blockouts (silhouette studies, not
 * final models). The same scene renders under each tone mapper so they can be
 * compared side by side. Bloom is selective: only values above 1.0 (emissive
 * bulbs, flames, eyes) bloom, as in GAME_PLAN.md §6.1.
 */

import { Canvas, useFrame } from "@react-three/fiber";
import { Bloom, EffectComposer, ToneMapping, Vignette } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";
import { useRef } from "react";
import * as THREE from "three";
import { GRADES, PALETTE, type Phase, type ToneMapperId } from "@/lib/art/look";

const MODE: Record<ToneMapperId, ToneMappingMode> = {
  aces: ToneMappingMode.ACES_FILMIC,
  agx: ToneMappingMode.AGX,
  neutral: ToneMappingMode.NEUTRAL,
};

function Ground() {
  const tiles: JSX.Element[] = [];
  for (let x = -4; x <= 4; x++) {
    for (let z = -3; z <= 3; z++) {
      if (z === 1) continue; // the canal row
      tiles.push(
        <mesh key={`${x},${z}`} position={[x, -0.05, z]} receiveShadow>
          <boxGeometry args={[0.98, 0.1, 0.98]} />
          <meshStandardMaterial color={(x + z) % 2 ? "#4a4468" : "#433d5f"} roughness={0.9} />
        </mesh>,
      );
    }
  }
  return (
    <group>
      {tiles}
      <mesh position={[0, -0.2, 1]} receiveShadow>
        <boxGeometry args={[9, 0.1, 1]} />
        <meshStandardMaterial color={PALETTE.teal} roughness={0.15} metalness={0.2} />
      </mesh>
      <mesh position={[1, 0, 1]} castShadow receiveShadow>
        <boxGeometry args={[0.98, 0.12, 0.98]} />
        <meshStandardMaterial color="#8a6248" roughness={0.8} />
      </mesh>
      {/* A stall: two blocks with an awning */}
      {[-2, -1].map((x) => (
        <mesh key={x} position={[x, 0.35, -2]} castShadow receiveShadow>
          <boxGeometry args={[0.96, 0.7, 0.96]} />
          <meshStandardMaterial color={PALETTE.moss} flatShading roughness={0.8} />
        </mesh>
      ))}
      <mesh position={[-1.5, 0.78, -1.65]} rotation={[0.35, 0, 0]} castShadow>
        <boxGeometry args={[2.1, 0.05, 0.8]} />
        <meshStandardMaterial color={PALETTE.haze} flatShading />
      </mesh>
      {/* Ember cart */}
      <group position={[2.5, 0, -1.5]}>
        <mesh position={[0, 0.18, 0]} castShadow>
          <boxGeometry args={[0.7, 0.3, 0.5]} />
          <meshStandardMaterial color="#b07a52" flatShading />
        </mesh>
        {[-0.2, 0, 0.2].map((x) => (
          <mesh key={x} position={[x, 0.4, 0]}>
            <sphereGeometry args={[0.07, 10, 10]} />
            <meshStandardMaterial color={PALETTE.ember} emissive={PALETTE.ember} emissiveIntensity={3} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

/** A lantern at light level k (0..1); owner colour drives the bulb and its light. */
function Lantern({ position, color, k }: { position: [number, number, number]; color: string; k: number }) {
  return (
    <group position={position}>
      <mesh position={[0, 0.35, 0]} castShadow>
        <cylinderGeometry args={[0.04, 0.05, 0.7, 6]} />
        <meshStandardMaterial color="#2b2742" />
      </mesh>
      <mesh position={[0, 0.78, 0]}>
        <icosahedronGeometry args={[0.16, 0]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={k > 0 ? 1 + 7 * k : 0.15} />
      </mesh>
      {k > 0 && <pointLight position={[0, 0.85, 0]} color={color} intensity={4 * k} distance={3.5} decay={1.5} castShadow />}
    </group>
  );
}

/** The player's Keeper: tall coat, wide hat, a lantern pole. Amber. */
function Keeper({ position }: { position: [number, number, number] }) {
  const ref = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    if (ref.current) ref.current.position.y = Math.abs(Math.sin(clock.elapsedTime * 3)) * 0.04;
  });
  return (
    <group position={position}>
      <group ref={ref}>
        <mesh position={[0, 0.38, 0]} castShadow>
          <coneGeometry args={[0.28, 0.76, 7]} />
          <meshStandardMaterial color="#c98a3a" flatShading />
        </mesh>
        <mesh position={[0, 0.82, 0]} castShadow>
          <sphereGeometry args={[0.14, 10, 8]} />
          <meshStandardMaterial color="#e8c9a0" flatShading />
        </mesh>
        <mesh position={[0, 0.93, 0]} castShadow>
          <cylinderGeometry args={[0.3, 0.3, 0.03, 12]} />
          <meshStandardMaterial color="#3b2a1e" flatShading />
        </mesh>
        <mesh position={[0, 1.02, 0]} castShadow>
          <cylinderGeometry args={[0.12, 0.15, 0.16, 10]} />
          <meshStandardMaterial color="#3b2a1e" flatShading />
        </mesh>
        <mesh position={[0.3, 0.6, 0]} rotation={[0, 0, -0.15]}>
          <cylinderGeometry args={[0.02, 0.02, 1.1, 5]} />
          <meshStandardMaterial color="#2b2742" />
        </mesh>
        <mesh position={[0.38, 1.12, 0]}>
          <octahedronGeometry args={[0.08, 0]} />
          <meshStandardMaterial color={PALETTE.ember} emissive={PALETTE.ember} emissiveIntensity={5} />
        </mesh>
        <pointLight position={[0.38, 1.1, 0]} color={PALETTE.ember} intensity={1.2} distance={2.5} />
      </group>
    </group>
  );
}

/** Wick: a small candle creature, wax body, kiln-orange flame, two pale eyes. */
function Wick({ position }: { position: [number, number, number] }) {
  const flame = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (flame.current) {
      const t = clock.elapsedTime;
      flame.current.scale.set(1 + 0.08 * Math.sin(t * 13), 1 + 0.15 * Math.sin(t * 9), 1);
    }
  });
  return (
    <group position={position}>
      <mesh position={[0, 0.26, 0]} castShadow>
        <cylinderGeometry args={[0.17, 0.2, 0.52, 12]} />
        <meshStandardMaterial color="#efe3c8" roughness={0.6} />
      </mesh>
      {[-0.07, 0.07].map((x) => (
        <mesh key={x} position={[x, 0.36, 0.17]}>
          <sphereGeometry args={[0.035, 8, 8]} />
          <meshStandardMaterial color="#2b2742" />
        </mesh>
      ))}
      <mesh ref={flame} position={[0, 0.66, 0]}>
        <coneGeometry args={[0.08, 0.24, 8]} />
        <meshStandardMaterial color={PALETTE.kiln} emissive={PALETTE.kiln} emissiveIntensity={6} />
      </mesh>
      <pointLight position={[0, 0.7, 0]} color={PALETTE.kiln} intensity={1.5} distance={2.5} />
    </group>
  );
}

/** Tallow: the rival moth. Cyan body, four wings that flap, two antennae. */
function Tallow({ position }: { position: [number, number, number] }) {
  const left = useRef<THREE.Group>(null);
  const right = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const a = 0.5 + 0.45 * Math.sin(t * 10);
    if (left.current) left.current.rotation.z = a;
    if (right.current) right.current.rotation.z = -a;
    if (body.current) body.current.position.y = 0.55 + 0.06 * Math.sin(t * 2.5);
  });
  const wing = (
    <>
      <mesh position={[0.24, 0.04, 0]} scale={[1, 0.12, 0.8]}>
        <sphereGeometry args={[0.24, 10, 6]} />
        <meshStandardMaterial color="#a9f2e6" emissive={PALETTE.tallow} emissiveIntensity={0.6} transparent opacity={0.85} />
      </mesh>
      <mesh position={[0.18, 0.02, 0.2]} scale={[0.8, 0.1, 0.6]}>
        <sphereGeometry args={[0.18, 10, 6]} />
        <meshStandardMaterial color="#a9f2e6" emissive={PALETTE.tallow} emissiveIntensity={0.6} transparent opacity={0.85} />
      </mesh>
    </>
  );
  return (
    <group position={position}>
      <group ref={body}>
        <mesh scale={[0.7, 0.7, 1.3]} castShadow>
          <sphereGeometry args={[0.15, 12, 10]} />
          <meshStandardMaterial color={PALETTE.tallow} emissive={PALETTE.tallow} emissiveIntensity={0.9} />
        </mesh>
        {[-0.05, 0.05].map((x) => (
          <mesh key={x} position={[x, 0.12, -0.18]} rotation={[0.7, 0, x * 4]}>
            <cylinderGeometry args={[0.008, 0.008, 0.2, 4]} />
            <meshStandardMaterial color="#2b2742" />
          </mesh>
        ))}
        <group ref={left}>{wing}</group>
        <group ref={right} scale={[-1, 1, 1]}>
          {wing}
        </group>
        <pointLight color={PALETTE.tallow} intensity={1} distance={2} />
      </group>
    </group>
  );
}

/** A Shade: an ink puddle that rises into a dome, with pale eyes. Never emits light itself. */
function Shade({ position }: { position: [number, number, number] }) {
  const ref = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    if (!ref.current) return;
    const t = clock.elapsedTime;
    ref.current.scale.set(1 + 0.06 * Math.sin(t * 2), 0.85 + 0.15 * Math.sin(t * 1.3), 1 + 0.06 * Math.cos(t * 2));
  });
  return (
    <group position={position}>
      <mesh position={[0, 0.01, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.55, 24]} />
        <meshStandardMaterial color={PALETTE.ink} roughness={0.1} metalness={0.3} />
      </mesh>
      <group ref={ref}>
        <mesh position={[0, 0, 0]} scale={[1, 0.8, 1]} castShadow>
          <sphereGeometry args={[0.38, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2]} />
          <meshStandardMaterial color={PALETTE.ink} roughness={0.15} metalness={0.3} />
        </mesh>
        {[-0.11, 0.11].map((x) => (
          <mesh key={x} position={[x, 0.2, 0.25]}>
            <sphereGeometry args={[0.05, 8, 8]} />
            <meshStandardMaterial color={PALETTE.paleEye} emissive={PALETTE.paleEye} emissiveIntensity={3} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

export interface DioramaProps {
  toneMapper: ToneMapperId;
  phase: Phase;
  bloom: boolean;
}

export default function Diorama({ toneMapper, phase, bloom }: DioramaProps) {
  const g = GRADES[phase];
  return (
    <Canvas
      shadows
      dpr={[1, 2]}
      camera={{ position: [0, 5.2, 6.4], fov: 38 }}
      gl={{ antialias: false, preserveDrawingBuffer: true }}
      onCreated={({ camera }) => camera.lookAt(0, 0.2, -0.3)}
    >
      <color attach="background" args={[g.background]} />
      <fog attach="fog" args={[g.fog, 9, 18]} />
      <hemisphereLight args={[g.sky, g.ground, g.hemi]} />
      <ambientLight intensity={g.ambient} color="#a99be6" />
      <directionalLight position={[-4, 8, 3]} intensity={g.keyIntensity} color={g.key} castShadow shadow-mapSize={[1024, 1024]} />
      <Ground />
      <Lantern position={[-2, 0, -1]} color={PALETTE.ember} k={1} />
      <Lantern position={[-1, 0, -1]} color={PALETTE.tallow} k={0.33} />
      <Lantern position={[3.5, 0, 0]} color="#7d7896" k={0} />
      <Keeper position={[-0.6, 0, 0]} />
      <Wick position={[0.4, 0, -0.2]} />
      <Tallow position={[1.6, 0, -0.6]} />
      <Shade position={[-2.4, 0, 2.4]} />
      <Shade position={[2.6, 0, 2.2]} />
      <EffectComposer multisampling={4} frameBufferType={THREE.HalfFloatType}>
        <Bloom mipmapBlur intensity={bloom ? 0.9 : 0} luminanceThreshold={1} luminanceSmoothing={0.2} />
        <Vignette offset={0.3} darkness={0.55} />
        <ToneMapping mode={MODE[toneMapper]} />
      </EffectComposer>
    </Canvas>
  );
}
