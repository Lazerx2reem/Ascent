"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useThree } from "@react-three/fiber";
import type { Terrain } from "@/lib/terrain";
import type { Surface } from "./terrainGrid";
import { type Atmosphere, terrainMaterial, terrainTextures, type TerrainTextures } from "./terrainShader";

interface Ground {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  textures: TerrainTextures;
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(r));

function dispose(g: Ground) {
  g.geometry.dispose();
  g.material.dispose();
  Object.values(g.textures).forEach((t) => t.dispose());
}

/**
 * The ground: one mesh over all three tiers, satellite-coloured, casting the
 * shadows the sun throws. Nothing here moves, so the shadow map is drawn once
 * per terrain rather than every frame.
 *
 * A new ground is warmed up before it is shown: textures go to the GPU one per
 * frame and the shader compiles in parallel where the driver allows, so the
 * page doesn't freeze on one long upload. Meanwhile the previous ground stays
 * drawn (the first time, the scene's placeholder covers the canvas).
 */
export default function TerrainMesh({
  terrain,
  surface,
  atmo,
  onReady,
}: {
  terrain: Terrain;
  surface: Surface;
  atmo: Atmosphere;
  onReady: () => void;
}) {
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);
  const [shown, setShown] = useState<Ground | null>(null);
  const shownRef = useRef<Ground | null>(null);
  shownRef.current = shown;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  const next = useMemo<Ground>(() => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(surface.positions, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(surface.normals, 3));
    geometry.setAttribute("ao", new THREE.BufferAttribute(surface.ao, 1));
    geometry.setIndex(new THREE.BufferAttribute(surface.index, 1));
    geometry.computeBoundingSphere();
    const textures = terrainTextures(terrain, gl.capabilities.getMaxAnisotropy());
    // Light grids are for small screens, where a pixel covers more ground.
    const material = terrainMaterial(terrain, textures, atmo, surface.detail === "light" ? 1.5 : 1);
    return { geometry, material, textures };
  }, [terrain, surface, atmo, gl]);

  useEffect(() => {
    let live = true;
    (async () => {
      for (const t of Object.values(next.textures)) {
        gl.initTexture(t);
        await nextFrame();
        if (!live) return;
      }
      await gl.compileAsync(new THREE.Mesh(next.geometry, next.material), camera, scene);
      if (!live) return;
      setShown(next);
      onReadyRef.current();
    })();
    return () => {
      live = false;
      // Superseded before it was ever shown.
      if (shownRef.current !== next) dispose(next);
    };
  }, [next, gl, camera, scene]);

  // A ground is freed once another replaces it, or the scene unmounts.
  useEffect(() => {
    if (!shown) return;
    // Redraw the static shadow map for the new ground.
    gl.shadowMap.needsUpdate = true;
    invalidate();
    return () => dispose(shown);
  }, [gl, shown, invalidate]);

  if (!shown) return null;
  return <mesh geometry={shown.geometry} material={shown.material} castShadow receiveShadow />;
}
