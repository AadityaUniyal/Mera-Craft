/**
 * Browser loader for the shipped trained brains. Fetches public/models/<file>, checks its
 * size and sha256 against manifest.json, and builds the net. Any failure throws, and the
 * caller falls back to the scripted baseline (and says so in the HUD).
 */

import { loadPolicy } from "../policy/net";
import { MANIFEST_BRAINS, netBrain, type AgentBrain } from "./agents";

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

export async function loadShippedBrain(character: string, label: string): Promise<AgentBrain> {
  const entry = MANIFEST_BRAINS.find((b) => b.character === character);
  if (!entry) throw new Error(`no shipped brain for ${character}`);
  const res = await fetch(`/models/${entry.file}`);
  if (!res.ok) throw new Error(`fetch ${entry.file}: HTTP ${res.status}`);
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength !== entry.bytes) throw new Error(`${entry.file}: ${bytes.byteLength} bytes, manifest says ${entry.bytes}`);
  const digest = hex(await crypto.subtle.digest("SHA-256", bytes));
  if (digest !== entry.sha256) throw new Error(`${entry.file}: sha256 mismatch`);
  const net = loadPolicy(JSON.parse(new TextDecoder().decode(bytes)));
  return netBrain(entry, net, label);
}
