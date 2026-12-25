"use client";

/**
 * Renderer for one sim v2 night. Static streets, bridges, stalls, crates, lantern posts and
 * carts come from the Blender kit (Kit.tsx, Phase 6.4) once it loads; until then, or if it
 * fails, they are grey-box primitives. Characters stay grey-box until Phase 6.5. All motion is read from the GameSession every
 * frame, so React never re-renders during play.
 *
 * Height: street cells sit at y=0 and roof cells at y=ROOF_Y. Water and the void ring
 * have height 0. Canal Walk has no roofs, but other district types do.
 */

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { TOOL_COLOR } from "@/lib/game/palette";
import type { GameSession, Pos } from "@/lib/game/session";
import { BLOCK, BRIDGE, FLOOR, LADDER, RAMP, ROOF, SPEC, VOID, WATER } from "@/lib/sim2/sim";
import { KitDressing, useKit, type Kit } from "./Kit";

const C = {
  night: "#1B1838",
  floor: "#4a4468",
  floorAlt: "#433d5f",
  roof: "#5b4f7a",
  bridge: "#8a6248",
  block: "#5A8F6A",
  water: "#1F5C63",
  void: "#0D0B14",
  ramp: "#7a6a9a",
  keeper: "#FFB347",
  tallow: "#63E6D2",
  wick: "#FF7A3D",
  unowned: "#7d7896",
  shade: "#0D0B14",
  eye: "#E8E6FF",
  haze: "#E58FA0",
  snuff: "#9b7bd4",
  fence: "#c9a227",
  smoke: "#b8b4cc",
};


const ROOF_Y = 0.9;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function makeBoard(size: number, height: number[][]) {
  const off = (size - 1) / 2;
  const baseY = (x: number, y: number) => {
    const xi = Math.max(0, Math.min(size - 1, Math.round(x)));
    const yi = Math.max(0, Math.min(size - 1, Math.round(y)));
    return height[yi][xi] >= ROOF ? ROOF_Y : 0;
  };
  return { size, off, wx: (x: number) => x - off, wz: (y: number) => y - off, baseY };
}
type Board = ReturnType<typeof makeBoard>;

function useBoard(session: GameSession): Board {
  const { size, height } = session.sim;
  return useMemo(() => makeBoard(size, height), [size, height]);
}

function interp(prev: Pos | null | undefined, cur: Pos, alpha: number): [number, number] {
  if (!prev) return [cur.x, cur.y];
  return [lerp(prev.x, cur.x, alpha), lerp(prev.y, cur.y, alpha)];
}

/** Height of a unit moving between two cells: ramps blend, other moves step at the midpoint. */
function unitY(board: Board, prev: Pos | null | undefined, cur: Pos, alpha: number): number {
  const to = board.baseY(cur.x, cur.y);
  if (!prev) return to;
  const from = board.baseY(prev.x, prev.y);
  return from === to ? to : lerp(from, to, alpha);
}

function Terrain({ session, dressed }: { session: GameSession; dressed: boolean }) {
  const { grid, height, size } = session.sim;
  const board = useBoard(session);
  const cells = useMemo(() => {
    const tiles: [number, number, number, string][] = []; // x, y, top y, colour
    const walls: [number, number, number][] = []; // building columns under roofs
    const blocks: [number, number, number][] = [];
    const water: [number, number, string][] = [];
    const ramps: [number, number, number][] = []; // x, y, rotation toward the roof
    const ladders: [number, number, number][] = [];
    const roofDir = (x: number, y: number): number => {
      const dirs: [number, number, number][] = [
        [0, -1, Math.PI],
        [0, 1, 0],
        [1, 0, Math.PI / 2],
        [-1, 0, -Math.PI / 2],
      ];
      for (const [dx, dy, r] of dirs) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < size && ny < size && height[ny][nx] >= ROOF) return r;
      }
      return 0;
    };
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const c = grid[y][x];
        const top = height[y][x] >= ROOF ? ROOF_Y : 0;
        if (top > 0) walls.push([x, y, top]);
        // With the kit, floors, bridges and blocks are KitDressing's; the rest stays here.
        if (c === FLOOR) {
          if (!dressed) tiles.push([x, y, top, top > 0 ? C.roof : (x + y) % 2 ? C.floor : C.floorAlt]);
        } else if (c === BRIDGE) {
          if (!dressed) tiles.push([x, y, top, C.bridge]);
        } else if (c === BLOCK) {
          if (!dressed) blocks.push([x, y, top]);
        } else if (c === WATER) water.push([x, y, C.water]);
        else if (c === VOID) water.push([x, y, C.void]);
        else if (c === RAMP) ramps.push([x, y, roofDir(x, y)]);
        else if (c === LADDER) {
          tiles.push([x, y, 0, C.floorAlt]);
          ladders.push([x, y, roofDir(x, y)]);
        }
      }
    }
    return { tiles, walls, blocks, water, ramps, ladders };
  }, [grid, height, size, dressed]);

  const tileRef = useRef<THREE.InstancedMesh>(null);
  const wallRef = useRef<THREE.InstancedMesh>(null);
  const blockRef = useRef<THREE.InstancedMesh>(null);
  const waterRef = useRef<THREE.InstancedMesh>(null);

  useLayoutEffect(() => {
    const m = new THREE.Matrix4();
    const col = new THREE.Color();
    cells.tiles.forEach(([x, y, top, c], i) => {
      m.makeTranslation(board.wx(x), top - 0.05, board.wz(y));
      tileRef.current?.setMatrixAt(i, m);
      tileRef.current?.setColorAt(i, col.set(c));
    });
    cells.walls.forEach(([x, y, top], i) => {
      m.makeScale(1, top, 1).setPosition(board.wx(x), top / 2 - 0.1, board.wz(y));
      wallRef.current?.setMatrixAt(i, m);
    });
    cells.blocks.forEach(([x, y, top], i) => {
      m.makeTranslation(board.wx(x), top + 0.35, board.wz(y));
      blockRef.current?.setMatrixAt(i, m);
    });
    cells.water.forEach(([x, y, c], i) => {
      m.makeTranslation(board.wx(x), -0.2, board.wz(y));
      waterRef.current?.setMatrixAt(i, m);
      waterRef.current?.setColorAt(i, col.set(c));
    });
    for (const r of [tileRef, wallRef, blockRef, waterRef]) {
      if (r.current) {
        r.current.instanceMatrix.needsUpdate = true;
        if (r.current.instanceColor) r.current.instanceColor.needsUpdate = true;
      }
    }
  }, [cells, board]);

  return (
    <group>
      <instancedMesh ref={tileRef} args={[undefined, undefined, Math.max(1, cells.tiles.length)]} visible={cells.tiles.length > 0}>
        <boxGeometry args={[0.98, 0.1, 0.98]} />
        <meshStandardMaterial />
      </instancedMesh>
      <instancedMesh ref={wallRef} args={[undefined, undefined, Math.max(1, cells.walls.length)]} visible={cells.walls.length > 0}>
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial color="#2f2a48" flatShading />
      </instancedMesh>
      <instancedMesh ref={blockRef} args={[undefined, undefined, Math.max(1, cells.blocks.length)]} visible={cells.blocks.length > 0}>
        <boxGeometry args={[0.96, 0.7, 0.96]} />
        <meshStandardMaterial color={C.block} flatShading />
      </instancedMesh>
      <instancedMesh ref={waterRef} args={[undefined, undefined, cells.water.length]}>
        <boxGeometry args={[1, 0.1, 1]} />
        <meshStandardMaterial emissive={C.water} emissiveIntensity={0.25} />
      </instancedMesh>
      {cells.ramps.map(([x, y, r]) => (
        <group key={`r${x},${y}`} position={[board.wx(x), 0, board.wz(y)]} rotation={[0, r, 0]}>
          <mesh position={[0, ROOF_Y / 2 - 0.05, 0]} rotation={[Math.atan2(ROOF_Y, 1), 0, 0]}>
            <boxGeometry args={[0.96, 0.08, Math.hypot(1, ROOF_Y)]} />
            <meshStandardMaterial color={C.ramp} flatShading />
          </mesh>
        </group>
      ))}
      {cells.ladders.map(([x, y, r]) => (
        <group key={`l${x},${y}`} position={[board.wx(x), 0, board.wz(y)]} rotation={[0, r, 0]}>
          {[0.2, 0.45, 0.7].map((h) => (
            <mesh key={h} position={[0, h, 0.42]}>
              <boxGeometry args={[0.5, 0.04, 0.04]} />
              <meshStandardMaterial color={C.bridge} />
            </mesh>
          ))}
        </group>
      ))}
    </group>
  );
}

function ownerColor(session: GameSession, owner: number): string {
  if (owner < 0) return C.unowned;
  if (session.mode === "coop") return C.keeper;
  return owner === session.sim.lighters[0].team ? C.keeper : C.tallow;
}

function Lanterns({ session, kit }: { session: GameSession; kit: Kit | null }) {
  const board = useBoard(session);
  const bulbs = useRef<(THREE.Mesh | null)[]>([]);
  const glows = useRef<(THREE.Mesh | null)[]>([]);
  const oil = useRef<(THREE.Mesh | null)[]>([]);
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
      if (oil.current[i]) oil.current[i]!.visible = l.oil > 0;
    });
  });
  return (
    <group>
      {session.sim.lanterns.map((l, i) => (
        <group key={i} position={[board.wx(l.x), board.baseY(l.x, l.y), board.wz(l.y)]}>
          {!kit && (
            <mesh position={[0, 0.35, 0]}>
              <cylinderGeometry args={[0.04, 0.05, 0.7, 6]} />
              <meshStandardMaterial color="#2b2742" />
            </mesh>
          )}
          {/* The kit's bulb sits inside the post's cage; its geometry is already at cage height. */}
          <mesh
            ref={(m) => {
              bulbs.current[i] = m;
            }}
            position={[0, kit ? 0 : 0.78, 0]}
            geometry={kit?.lantern_bulb.geometry}
          >
            {!kit && <icosahedronGeometry args={[0.16, 0]} />}
            <meshStandardMaterial toneMapped={false} />
          </mesh>
          {/* Oil keeps a lantern from fading: a ring around the bulb while it lasts. */}
          <mesh
            ref={(m) => {
              oil.current[i] = m;
            }}
            position={[0, kit ? 0.82 : 0.78, 0]}
            rotation={[Math.PI / 2, 0, 0]}
            visible={false}
          >
            <torusGeometry args={[0.26, 0.025, 6, 16]} />
            <meshStandardMaterial color={TOOL_COLOR[4]} emissive={TOOL_COLOR[4]} emissiveIntensity={1.5} toneMapped={false} />
          </mesh>
          <mesh
            ref={(m) => {
              glows.current[i] = m;
            }}
            position={[0, 0.02, 0]}
            rotation={[-Math.PI / 2, 0, 0]}
          >
            <planeGeometry args={[3, 3]} />
            <meshBasicMaterial transparent depthWrite={false} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function Carts({ session, dressed }: { session: GameSession; dressed: boolean }) {
  const board = useBoard(session);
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
        <group key={i} position={[board.wx(c.x), board.baseY(c.x, c.y), board.wz(c.y)]}>
          {!dressed && (
            <>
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
            </>
          )}
          {Array.from({ length: SPEC.cart.max_stock }, (_, k) => (
            <mesh
              key={k}
              ref={(m) => {
                pips.current[i] = pips.current[i] ?? [];
                pips.current[i][k] = m;
              }}
              position={[-0.2 + k * 0.2, dressed ? 0.52 : 0.4, 0]}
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
  const board = useBoard(session);
  const ref = useRef<THREE.Group>(null);
  const carry = useRef<(THREE.Mesh | null)[]>([]);
  const tool = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    const lt = session.sim.lighters[index];
    const prev = session.prev.lighters[index];
    const [x, y] = interp(prev, lt, session.alpha);
    if (ref.current) {
      const bob = Math.sin(clock.getElapsedTime() * 6 + index) * 0.04;
      ref.current.position.set(board.wx(x), unitY(board, prev, lt, session.alpha) + bob, board.wz(y));
      ref.current.scale.setScalar(lt.stun > 0 ? 0.8 : 1);
    }
    carry.current.forEach((m, k) => {
      if (m) m.visible = k < lt.carry;
    });
    if (tool.current) {
      tool.current.visible = lt.tool > 0;
      (tool.current.material as THREE.MeshStandardMaterial).color.set(TOOL_COLOR[lt.tool]);
    }
  });
  return (
    <group ref={ref}>
      <mesh position={[0, height / 2, 0]}>
        <capsuleGeometry args={[0.22, height - 0.44, 4, 8]} />
        <meshStandardMaterial color={color} flatShading />
      </mesh>
      <pointLight position={[0, height + 0.2, 0]} color={color} intensity={1.2} distance={2.5} />
      {Array.from({ length: SPEC.max_carry }, (_, k) => (
        <mesh
          key={k}
          ref={(m) => {
            carry.current[k] = m;
          }}
          position={[-0.2 + k * 0.2, height + 0.25, 0]}
        >
          <sphereGeometry args={[0.07, 8, 8]} />
          <meshStandardMaterial color={C.keeper} emissive={C.keeper} emissiveIntensity={3} toneMapped={false} />
        </mesh>
      ))}
      {/* Held tool: a small cube at the hip in the tool's colour. */}
      <mesh ref={tool} position={[0.26, height * 0.45, 0]} visible={false}>
        <boxGeometry args={[0.12, 0.12, 0.12]} />
        <meshStandardMaterial />
      </mesh>
    </group>
  );
}

function Shades({ session }: { session: GameSession }) {
  const board = useBoard(session);
  const MAX = Math.max(...SPEC.shade.schedule.map(([, n]) => n));
  const refs = useRef<(THREE.Group | null)[]>([]);
  useFrame(({ clock }) => {
    for (let i = 0; i < MAX; i++) {
      const g = refs.current[i];
      if (!g) continue;
      const s = session.sim.shades[i];
      g.visible = !!s;
      if (!s) continue;
      const prev = session.prev.shades[i];
      const [x, y] = interp(prev, s, session.alpha);
      const pulse = 1 + Math.sin(clock.getElapsedTime() * 3 + i) * 0.08;
      g.position.set(board.wx(x), unitY(board, prev, s, session.alpha) + 0.03, board.wz(y));
      g.scale.set(pulse * (s.sated > 0 ? 0.7 : 1), 1, pulse * (s.sated > 0 ? 0.7 : 1));
    }
  });
  return (
    <group>
      {Array.from({ length: MAX }, (_, i) => (
        <group
          key={i}
          ref={(g) => {
            refs.current[i] = g;
          }}
          visible={false}
        >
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

/** Snuff, the ember thief: a low, hunched shape that flattens while stunned. */
function Snuff({ session }: { session: GameSession }) {
  const board = useBoard(session);
  const ref = useRef<THREE.Group>(null);
  const loot = useRef<(THREE.Mesh | null)[]>([]);
  useFrame(({ clock }) => {
    const th = session.sim.thief;
    if (!ref.current) return;
    ref.current.visible = th !== null;
    if (!th) return;
    const prev = session.prev.thief;
    const [x, y] = interp(prev, th, session.alpha);
    const skitter = Math.abs(Math.sin(clock.getElapsedTime() * 9)) * 0.05;
    ref.current.position.set(board.wx(x), unitY(board, prev, th, session.alpha) + skitter, board.wz(y));
    ref.current.scale.set(1, th.stun > 0 ? 0.5 : 1, 1);
    loot.current.forEach((m, k) => {
      if (m) m.visible = k < th.carry;
    });
  });
  return (
    <group ref={ref} visible={false}>
      <mesh position={[0, 0.25, 0]}>
        <coneGeometry args={[0.26, 0.5, 5]} />
        <meshStandardMaterial color={C.snuff} flatShading />
      </mesh>
      {Array.from({ length: SPEC.thief.max_carry }, (_, k) => (
        <mesh
          key={k}
          ref={(m) => {
            loot.current[k] = m;
          }}
          position={[-0.15 + k * 0.15, 0.58, 0]}
        >
          <sphereGeometry args={[0.055, 8, 8]} />
          <meshStandardMaterial color={C.keeper} emissive={C.keeper} emissiveIntensity={2} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

/** The Fence: a trader's barrow with a sign showing today's tool offer. */
function Fence({ session }: { session: GameSession }) {
  const board = useBoard(session);
  const ref = useRef<THREE.Group>(null);
  const sign = useRef<THREE.Mesh>(null);
  useFrame(() => {
    const m = session.sim.merchant;
    if (!ref.current) return;
    ref.current.visible = m !== null;
    if (!m) return;
    const prev = session.prev.merchant;
    const [x, y] = interp(prev, m, session.alpha);
    ref.current.position.set(board.wx(x), unitY(board, prev, m, session.alpha), board.wz(y));
    if (sign.current) {
      const mat = sign.current.material as THREE.MeshStandardMaterial;
      mat.color.set(TOOL_COLOR[m.offer]);
      mat.emissive.set(TOOL_COLOR[m.offer]);
    }
  });
  return (
    <group ref={ref} visible={false}>
      <mesh position={[0, 0.35, 0]}>
        <cylinderGeometry args={[0.24, 0.3, 0.7, 6]} />
        <meshStandardMaterial color={C.fence} flatShading />
      </mesh>
      <mesh position={[0, 0.82, 0]}>
        <sphereGeometry args={[0.18, 8, 8]} />
        <meshStandardMaterial color="#d9c48a" flatShading />
      </mesh>
      <mesh ref={sign} position={[0, 1.2, 0]} rotation={[0, Math.PI / 4, 0]}>
        <octahedronGeometry args={[0.14, 0]} />
        <meshStandardMaterial emissiveIntensity={1.4} toneMapped={false} />
      </mesh>
    </group>
  );
}

/**
 * Timed objects: bell lures (a ring), smoke clouds (grey puffs) and pings (a beam).
 * Pools of meshes are reused each frame; nothing is created during play.
 */
function Timed({ session }: { session: GameSession }) {
  const board = useBoard(session);
  const POOL = 6;
  const lures = useRef<(THREE.Mesh | null)[]>([]);
  const smokes = useRef<(THREE.Group | null)[]>([]);
  const pings = useRef<(THREE.Mesh | null)[]>([]);
  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    const place = <T extends THREE.Object3D>(pool: (T | null)[], items: { x: number; y: number }[], f?: (o: T, k: number) => void) => {
      pool.forEach((o, k) => {
        if (!o) return;
        const it = items[k];
        o.visible = !!it;
        if (!it) return;
        o.position.set(board.wx(it.x), board.baseY(it.x, it.y), board.wz(it.y));
        f?.(o, k);
      });
    };
    place(lures.current, session.sim.lures, (o) => o.scale.setScalar(1 + 0.25 * Math.sin(t * 4)));
    place(smokes.current, session.sim.smokes, (o, k) => (o.rotation.y = t * 0.3 + k));
    place(pings.current, session.sim.pings, (o, k) => {
      const owner = session.sim.pings[k].owner;
      const mat = (o as THREE.Mesh).material as THREE.MeshBasicMaterial;
      mat.color.set(owner === 0 ? C.keeper : session.mode === "coop" ? C.wick : C.tallow);
      mat.opacity = 0.35 + 0.15 * Math.sin(t * 6);
    });
  });
  return (
    <group>
      {Array.from({ length: POOL }, (_, k) => (
        <mesh
          key={`lure${k}`}
          ref={(m) => {
            lures.current[k] = m;
          }}
          position={[0, 0.05, 0]}
          rotation={[-Math.PI / 2, 0, 0]}
          visible={false}
        >
          <ringGeometry args={[0.55, 0.7, 24]} />
          <meshBasicMaterial color={TOOL_COLOR[2]} transparent opacity={0.7} side={THREE.DoubleSide} />
        </mesh>
      ))}
      {Array.from({ length: POOL }, (_, k) => (
        <group
          key={`smoke${k}`}
          ref={(g) => {
            smokes.current[k] = g;
          }}
          visible={false}
        >
          {[
            [0, 0.4, 0, 0.7],
            [0.6, 0.3, 0.3, 0.5],
            [-0.5, 0.35, -0.4, 0.55],
            [0.2, 0.6, -0.6, 0.45],
          ].map(([x, y, z, r], i) => (
            <mesh key={i} position={[x, y, z]}>
              <sphereGeometry args={[r, 10, 8]} />
              <meshStandardMaterial color={C.smoke} transparent opacity={0.45} depthWrite={false} />
            </mesh>
          ))}
        </group>
      ))}
      {Array.from({ length: 4 }, (_, k) => (
        <mesh
          key={`ping${k}`}
          ref={(m) => {
            pings.current[k] = m;
          }}
          position={[0, 0, 0]}
          visible={false}
        >
          <cylinderGeometry args={[0.08, 0.08, 6, 8, 1, true]} />
          <meshBasicMaterial transparent depthWrite={false} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function Driver({ session }: { session: GameSession }) {
  useFrame((_, dt) => session.update(dt * 1000));
  return null;
}

function CameraRig({ size: boardSize }: { size: number }) {
  const { camera, size } = useThree();
  useLayoutEffect(() => {
    const aspect = size.width / Math.max(1, size.height);
    // Fit the whole board: wider screens need less distance than tall ones.
    const k = boardSize / 24;
    const dist = (aspect < 1.2 ? 40 / Math.max(aspect, 0.55) : 36) * k;
    camera.position.set(0, dist * 0.86, dist * 0.5);
    camera.lookAt(0, 0, 0.6);
  }, [camera, size, boardSize]);
  return null;
}

export default function MarketScene({ session }: { session: GameSession }) {
  const agentColor = session.mode === "coop" ? C.wick : C.tallow;
  const kit = useKit();
  return (
    <Canvas
      camera={{ fov: 40 }}
      dpr={[1, 2]}
      gl={{ toneMapping: THREE.NeutralToneMapping }}
      fallback={<div className="h-full w-full bg-night" />}
    >
      <color attach="background" args={[C.night]} />
      <fog attach="fog" args={[C.night, 40, 90]} />
      <hemisphereLight args={["#E58FA0", "#2b2742", 1.1]} />
      <ambientLight intensity={0.25} color="#a99be6" />
      <directionalLight position={[-6, 12, 4]} intensity={0.9} color="#c9bfff" />
      <CameraRig size={session.sim.size} />
      <Driver session={session} />
      <Terrain session={session} dressed={kit !== null} />
      {kit && <KitDressing kit={kit} world={session.sim} roofLevel={ROOF} />}
      <Lanterns session={session} kit={kit} />
      <Carts session={session} dressed={kit !== null} />
      <Timed session={session} />
      <Fence session={session} />
      <Snuff session={session} />
      <Lighter session={session} index={0} color={C.keeper} height={0.9} />
      <Lighter session={session} index={1} color={agentColor} height={0.7} />
      <Shades session={session} />
    </Canvas>
  );
}
