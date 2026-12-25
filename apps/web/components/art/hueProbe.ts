/**
 * Measures how each tone mapper changes the game's palette. For every probe colour and
 * emissive strength it renders a full-screen quad (linear colour × strength, tone mapped,
 * sRGB output) with three.js's own operators, the same shader chunks that the
 * postprocessing ToneMapping effect includes, and reads back the centre pixel.
 * Runs in the visitor's browser; nothing is precomputed or typed in.
 */

import * as THREE from "three";
import { PALETTE, PROBE_COLORS, PROBE_INTENSITIES, TONE_MAPPERS, type ProbeSample, type ToneMapperId } from "@/lib/art/look";

const THREE_MODE: Record<ToneMapperId, THREE.ToneMapping> = {
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
  neutral: THREE.NeutralToneMapping,
};

export function runHueProbe(): Record<ToneMapperId, ProbeSample[]> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(8, 8, false);
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const material = new THREE.MeshBasicMaterial();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material));
  const gl = renderer.getContext();
  const px = new Uint8Array(4);
  const out = {} as Record<ToneMapperId, ProbeSample[]>;
  try {
    for (const tm of TONE_MAPPERS) {
      renderer.toneMapping = THREE_MODE[tm];
      renderer.toneMappingExposure = 1;
      out[tm] = [];
      for (const color of PROBE_COLORS) {
        for (const intensity of PROBE_INTENSITIES) {
          material.color.set(PALETTE[color]).multiplyScalar(intensity); // linear working space
          material.needsUpdate = true;
          renderer.render(scene, camera);
          gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          out[tm].push({ color, intensity, out: [px[0], px[1], px[2]] });
        }
      }
    }
  } finally {
    material.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
  return out;
}
