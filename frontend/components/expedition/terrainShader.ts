import * as THREE from "three";
import { FEATHER, groundY, type Terrain } from "@/lib/terrain";
import type { MountainView } from "@/lib/types";
import { famousPose, poseToPosition } from "./view";

/**
 * The terrain's look, as shader code spliced into three's standard material so
 * lights, shadows, tone mapping and colour management stay three's.
 *
 * Colour is satellite imagery, a top-down photo: on steep rock one texel is
 * stretched down a whole cliff and reads as vertical streaks. There the shader
 * keeps only the photo's local average colour and draws the rock itself:
 * strata, blocks and gullies in a frame that follows the face, with the
 * photo's snow moved onto the ledges. All detail fades out before it is
 * smaller than a couple of pixels, so nothing shimmers in the distance.
 *
 * Sky and haze share one function, so a far ridge fades into exactly the sky
 * behind it and the far tier's square edge never shows.
 */

export interface Atmosphere {
  sunDir: THREE.Vector3;
  uniforms: Record<string, THREE.IUniform>;
}

// Air from 1500 m up gives about 24 km of visibility, which suits a summit
// a few kilometres off. A view from 40 km would lose its mountain in that,
// so the air thins for far views: the summit never takes more haze than
// SUMMIT_HAZE, the Matterhorn's from Zermatt, while ground further off still
// fades by the same law.
const BETA_MAX = 1 / 24000;
const SUMMIT_HAZE = 0.12;
const SCALE_H = 3200;
const REF_ALT = 1500;

/** The haze law of ATMOSPHERE_GLSL, in metres: mean air density between two altitudes. */
function meanDensity(h0: number, h1: number): number {
  const d0 = Math.exp(-(h0 - REF_ALT) / SCALE_H);
  const d1 = Math.exp(-(h1 - REF_ALT) / SCALE_H);
  const dh = h1 - h0;
  return Math.abs(dh) < 1 ? d0 : (SCALE_H * (d0 - d1)) / dh;
}

/** Unit vector towards the sun: compass bearing in x-east, z-south (north is -z). */
export function sunVector(sun: { azimuth_deg: number; elevation_deg: number }, out: THREE.Vector3): THREE.Vector3 {
  const az = (sun.azimuth_deg * Math.PI) / 180;
  const el = (sun.elevation_deg * Math.PI) / 180;
  return out.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
}

/** Uniforms both the terrain and the sky read. */
export function atmosphere(terrain: Terrain, view: MountainView): Atmosphere {
  const sun = view.sun;
  const pose = famousPose(terrain, view, 1);
  const [cx, cy, cz] = poseToPosition(pose);
  const toM = (y: number) => ((y + terrain.floorY) * terrain.metresPerUnit) / terrain.heightScale;
  const summitY = groundY(terrain, 0, 0);
  const distM = Math.hypot(cx, cz, (cy - summitY) / terrain.heightScale) * terrain.metresPerUnit;
  const optical = distM * meanDensity(toM(cy), toM(summitY));
  const beta = Math.min(BETA_MAX, -Math.log(1 - SUMMIT_HAZE) / Math.max(optical, 1));
  const sunDir = sunVector(sun, new THREE.Vector3());
  return {
    sunDir,
    uniforms: {
      uSunDir: { value: sunDir },
      uMpu: { value: terrain.metresPerUnit },
      uHeightScale: { value: terrain.heightScale },
      uFloorY: { value: terrain.floorY },
      uFarHalf: { value: terrain.tiers.far.width / 2 },
      uBeta: { value: beta },
      // 0 in every chosen view, 1 once the user orbits or zooms: close-up
      // detail belongs to a close look, never to a framing.
      uCloseUp: { value: 0 },
    },
  };
}

// Altitudes are metres; distances are converted from world units with uMpu.
// The haze is an exponential atmosphere integrated along the view ray, so a
// valley 20 km off is hazier than a summit at the same distance.
const ATMOSPHERE_GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform float uMpu;
uniform float uHeightScale;
uniform float uFloorY;
uniform float uFarHalf;
uniform float uBeta;
uniform float uCloseUp;

const vec3 SKY_ZENITH = vec3(0.10, 0.24, 0.55);
const vec3 SKY_HORIZON = vec3(0.60, 0.70, 0.82);
const vec3 SUN_TINT = vec3(1.0, 0.86, 0.66);

vec3 skyColor(vec3 rd) {
  float h = max(rd.y, 0.0);
  vec3 col = mix(SKY_HORIZON, SKY_ZENITH, pow(h, 0.55));
  float s = max(dot(rd, uSunDir), 0.0);
  col += SUN_TINT * (0.18 * pow(s, 6.0) + 0.5 * pow(s, 64.0));
  return col;
}

// What the air in front of distant ground looks like: the sky's own horizon
// colour in that compass direction, which is also what the sky shows there.
vec3 hazeColor(vec3 rd) {
  return skyColor(normalize(vec3(rd.x, 0.0, rd.z) + 1e-5));
}

float altitudeM(float y) { return (y + uFloorY) * uMpu / uHeightScale; }

float hazeAmount(vec3 ro, vec3 p) {
  const float SCALE_H = 3200.0;  // metres per e-fold of air density
  const float REF_ALT = 1500.0;  // altitude where uBeta's visibility holds
  float dist = length(p - ro) * uMpu;
  float h0 = altitudeM(ro.y);
  float h1 = altitudeM(p.y);
  float dh = h1 - h0;
  float d0 = exp(-(h0 - REF_ALT) / SCALE_H);
  float d1 = exp(-(h1 - REF_ALT) / SCALE_H);
  float avg = abs(dh) < 1.0 ? d0 : SCALE_H * (d0 - d1) / dh;
  float edge = smoothstep(0.78, 0.97, max(abs(p.x), abs(p.z)) / uFarHalf);
  // Not on ground near the camera: Denali's stands close to the edge, looking in.
  edge *= smoothstep(3000.0, 12000.0, dist);
  return max(1.0 - exp(-uBeta * dist * avg), edge);
}
`;

/** A sphere that follows the camera: the sky behind everything else. */
export function skyMaterial(atmo: Atmosphere): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: atmo.uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position.z = gl_Position.w; // on the far plane, behind all terrain
      }
    `,
    fragmentShader: /* glsl */ `
      ${ATMOSPHERE_GLSL}
      varying vec3 vDir;
      void main() {
        vec3 rd = normalize(vDir);
        gl_FragColor = vec4(rd.y > 0.0 ? skyColor(rd) : hazeColor(rd), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

const TERRAIN_PARS = /* glsl */ `
${ATMOSPHERE_GLSL}
uniform sampler2D uPeakColor;
uniform sampler2D uNearColor;
uniform sampler2D uFarColor;
uniform sampler2D uPeakNormal;
uniform vec3 uWidths;
uniform vec2 uFeather;
uniform float uDetail;
varying vec3 vWorld;
varying vec3 vWorldNormal;
varying float vAo;

float innerWeight(float c, float width) {
  return 1.0 - smoothstep(uFeather.x * 0.5 * width, uFeather.y * 0.5 * width, c);
}

// Always all three samples: texture lookups inside a branch that varies per
// pixel would lose the derivatives mipmapping needs.
vec3 satellite(vec2 xz, float c, float bias) {
  vec3 far = texture2D(uFarColor, xz / uWidths.z + 0.5, bias).rgb;
  vec3 near = texture2D(uNearColor, xz / uWidths.y + 0.5, bias).rgb;
  vec3 peak = texture2D(uPeakColor, xz / uWidths.x + 0.5, bias).rgb;
  vec3 inner = mix(near, peak, innerWeight(c, uWidths.x));
  return mix(far, inner, innerWeight(c, uWidths.y));
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}

// Visibility of a pattern with period 'period' metres at 'fp' metres per
// pixel: gone before it drops below about three pixels a period.
float keep(float period, float fp) {
  return 1.0 - smoothstep(period / 6.0, period / 3.0, fp);
}

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// Close-range detail: on below 2 m a pixel, gone by 3, and only once the
// user has taken the camera (uCloseUp). A chosen view can still put near
// ground under 3 m a pixel (a low camera on a slope), and detail switched
// on there would read as camouflage patches in the framing itself.
float closeUp(float fp) {
  return uCloseUp * (1.0 - smoothstep(2.0, 3.0, fp));
}

// Rock on a face, q in metres along it and up it. k weighs each scale by how
// visible it is (strata, blocks, fine, grit). The relief, in metres, drives
// the bump; rockField adds x brightness and y where snow sits (ledges).
float rockRelief(vec2 q, vec4 k, out float strata, out float blocks) {
  float warp = vnoise(q / vec2(240.0, 120.0));
  strata = vnoise(vec2(q.x / 180.0, q.y / 22.0 + warp * 3.0));
  blocks = vnoise(q / vec2(24.0, 30.0) + warp * 2.0);
  float fine = vnoise(q / vec2(7.0, 9.0) + blocks);
  float grit = vnoise(q / vec2(2.2, 2.8));
  return k.x * strata * 7.0 + k.y * blocks * 9.0 + k.z * fine * 2.5 + k.w * grit * 0.6;
}

float rockRelief(vec2 q, vec4 k) {
  float s, b;
  return rockRelief(q, k, s, b);
}

vec4 rockField(vec2 q, vec4 k, float fp) {
  float strata, blocks;
  float relief = rockRelief(q, k, strata, blocks);
  // Thin bands a few metres high, broken by the blocks: ledges hold snow,
  // the walls between them don't.
  float bands = vnoise(vec2(q.x / 70.0, q.y / 10.0 + blocks * 1.5 + strata * 3.0));
  float lum = 1.0 + (relief - (k.x * 3.5 + k.y * 4.5 + k.z * 1.25 + k.w * 0.3)) * 0.075;
  float ledge = mix(0.8 * strata + 0.2 * blocks, 0.6 * bands + 0.3 * strata + 0.1 * blocks, keep(14.0, fp));
  // Close up only: joints (thin dark cracks across and along the strata)
  // and a mottle of lichen and weathering, so a near face isn't a smooth
  // wash. Each fades with its own size, and all of it with closeUp().
  float kz = closeUp(fp);
  // Branching is safe here (no texture reads or derivatives inside) and
  // keeps the far views, where kz is 0, from paying for any of it.
  if (kz > 0.0) {
    // Joints: short broken runs, not unbroken lines, which read as contours.
    float jw = 0.06 + fp * 0.05;
    float j1 = vnoise(vec2(q.x / 40.0, q.y / 11.0) + blocks * 1.5 + strata);
    float j2 = vnoise(vec2(q.x / 9.0, q.y / 30.0) + blocks * 2.0);
    float crack = max(smoothstep(0.78 - jw, 0.78 + jw, 1.0 - abs(2.0 * j1 - 1.0)) * keep(11.0, fp),
                      smoothstep(0.84 - jw, 0.84 + jw, 1.0 - abs(2.0 * j2 - 1.0)) * keep(9.0, fp) * 0.8);
    crack *= smoothstep(0.45, 0.75, vnoise(q / vec2(16.0, 9.0) + 7.3));
    float mottle = (vnoise(q / 13.0) - 0.5) * keep(13.0, fp) + 0.6 * (vnoise(q / 4.0) - 0.5) * keep(4.0, fp);
    lum = 1.0 + (lum - 1.0) * (1.0 + 0.8 * kz);
    lum *= 1.0 - kz * (0.4 * crack - 0.3 * mottle);
  }
  return vec4(lum, ledge, 0.0, relief);
}
`;

const TERRAIN_MAIN = /* glsl */ `
{
  vec3 geoN = normalize(vWorldNormal);
  float c = max(abs(vWorld.x), abs(vWorld.z));
  float wPeak = innerWeight(c, uWidths.x);
  vec2 peakUv = vWorld.xz / uWidths.x + 0.5;

  // Peak normals are world space at height scale 1 (FORMAT.md): squash y for
  // other scales, then hand over to the mesh's own smooth normals.
  vec3 nm = texture2D(uPeakNormal, peakUv).xyz * 2.0 - 1.0;
  nm = normalize(vec3(nm.x, nm.y / uHeightScale, nm.z));
  vec3 nW = normalize(mix(geoN, nm, wPeak));

  vec3 sat = satellite(vWorld.xz, c, 0.0);
  // Metres per pixel here: decides how much procedural detail can be drawn.
  float fp = length(fwidth(vWorld)) * uMpu * uDetail;

  // Steepness from the smooth mesh normal: the photo is stretched by the
  // terrain's slope, not by the normal map's fine bumps.
  float steep = smoothstep(0.15, 0.36, 1.0 - geoN.y);
  vec3 col = sat;
  float snow = smoothstep(0.30, 0.62, luma(sat));

  // Computed everywhere and blended by steepness, not branched on: inside a
  // per-pixel branch the derivatives that mipmaps and the bump need break.
  {
    // The photo's colour around here, blurred past its stretched texels.
    vec3 avg = satellite(vWorld.xz, c, 2.5);
    float avgL = luma(avg);
    // Rock is drawn on the two vertical planes (x–up and z–up) and blended
    // by which way the face looks: a frame that turned with the normal would
    // swim and smear as the normal changes across the mesh.
    vec2 qa = vec2(vWorld.x, vWorld.y) * uMpu;
    vec2 qb = vec2(vWorld.z + 517.0, vWorld.y) * uMpu;
    vec2 wt = pow(abs(geoN.zx) + 1e-3, vec2(4.0));
    wt /= wt.x + wt.y;
    vec4 k = vec4(keep(22.0, fp), keep(30.0, fp), keep(8.0, fp), keep(2.5, fp));
    vec4 ra = rockField(qa, k, fp);
    vec4 rb = rockField(qb, k, fp);
    vec4 r = ra * wt.x + rb * wt.y;

    // Rock keeps the photo's hue at rock brightness; the snow it held is
    // laid on ledges instead, in about the same share of the face.
    float rockRef = 0.085;
    vec3 rock = avg * min(1.0, rockRef / max(avgL, 1e-3)) * r.x;
    float cover = clamp((avgL - rockRef) / (0.62 - rockRef), 0.0, 1.0);
    // Close up, the snow line is broken by noise of a few metres and its
    // edge narrowed, so patches end in a ragged crisp line rather than a
    // soft rounded blob. Fades out with distance like the rest.
    float kr = closeUp(fp);
    float rag = 0.5;
    if (kr > 0.0) {
      rag = wt.x * vnoise(qa / vec2(14.0, 6.0)) + wt.y * vnoise(qb / vec2(14.0, 6.0));
      rag += 0.5 * keep(5.0, fp) * (wt.x * vnoise(qa / 3.0) + wt.y * vnoise(qb / 3.0) - 0.5);
    }
    float th = 1.0 - cover + (rag - 0.5) * 0.2 * kr;
    // Away from a close look the edge is soft, and softer still where the
    // ground is near (under 4 m a pixel): there a sharp threshold on these
    // tens-of-metres patterns draws hard camouflage blobs (Everest's
    // Nuptse from Kala Patthar). Far faces, the Matterhorn's included,
    // keep the narrow edge that reads as snow on ledges.
    float ew = mix(mix(0.05, 0.16, 1.0 - smoothstep(2.0, 4.0, fp)), 0.015, kr);
    float onLedges = smoothstep(th - ew, th + ew, r.y);
    // Ledges are for rock that holds a little snow. The more of a face the
    // photo shows white (Nuptse from Kala Patthar), the more it keeps the
    // photo's own soft cover: thresholding a half-white face onto "ledges"
    // draws hard-edged camouflage blobs.
    float snowMask = mix(cover, onLedges, k.x * (1.0 - smoothstep(0.2, 0.5, cover)));
    // Close up, snow on a face is wind-packed and uneven, not flat paint.
    vec3 snowCol = vec3(0.78, 0.81, 0.86) * (1.0 - 0.08 * kr * (r.x - 1.0 + rag - 0.5));
    col = mix(col, mix(rock, snowCol, snowMask), steep);
    snow = mix(snow, snowMask, steep);

    // Light catches the strata: tilt the normal by the relief's slope, from
    // finite differences on each plane. (Screen derivatives of a procedural
    // pattern come out per 2x2 pixel block and look like mosaic.)
    const float E = 1.0;
    vec2 ga = (vec2(rockRelief(qa + vec2(E, 0.0), k), rockRelief(qa + vec2(0.0, E), k)) - ra.w) / E;
    vec2 gb = (vec2(rockRelief(qb + vec2(E, 0.0), k), rockRelief(qb + vec2(0.0, E), k)) - rb.w) / E;
    vec3 up = normalize(vec3(0.0, 1.0, 0.0) - nW * nW.y + 1e-5);
    vec3 ex = normalize(vec3(1.0, 0.0, 0.0) - nW * nW.x + 1e-5);
    vec3 ez = normalize(vec3(0.0, 0.0, 1.0) - nW * nW.z + 1e-5);
    vec3 grad = wt.x * (ga.x * ex + ga.y * up) + wt.y * (gb.x * ez + gb.y * up);
    // Close up the relief is drawn a little stronger: the light then
    // finds edges a smooth 20 m mesh can't carry.
    nW = normalize(nW - steep * (1.0 + 0.6 * kr) * grad);
  }

  // Gentle slopes keep the photo, whose snow edges are 8 m texels blurred.
  // Close up, push each edge pixel towards snow or ground by a ragged
  // threshold, so the edge reads crisp and broken instead of soft.
  float ke = closeUp(fp) * (1.0 - steep);
  if (ke > 0.0) {
    vec2 g = vWorld.xz * uMpu;
    float n = vnoise(g / 12.0) - 0.5 + 0.5 * keep(5.0, fp) * (vnoise(g / 3.0) - 0.5);
    float L = luma(sat);
    float soft = smoothstep(0.30, 0.62, L);
    float hard = smoothstep(0.42, 0.50, L + n * 0.16);
    col *= 1.0 + (hard - soft) * 0.4 * ke;
    snow = mix(snow, hard, ke);
  }

  // A little grain everywhere, so a close look isn't a blur of 8 m texels.
  float grain = vnoise(vWorld.xz * uMpu / 9.0) - 0.5;
  col *= 1.0 + grain * 0.18 * keep(9.0, fp) * (1.0 - steep);

  // Sentinel's colour can run olive (green above red) on grey rock: warm
  // only that rock a touch towards the brown-grey it is. Rock the photo
  // already shows brown (Everest, K2, Aconcagua) keeps its own colour. The
  // sun is near white, and the snow is cooled, which otherwise reads cream.
  float olive = smoothstep(0.93, 1.05, col.g / max(col.r, 1e-4));
  col *= mix(vec3(1.0), vec3(1.06, 0.975, 0.85), olive * (1.0 - snow));
  col = mix(col, luma(col) * vec3(0.96, 0.99, 1.04), snow * 0.7);

  diffuseColor.rgb = col;
  roughnessFactor = mix(0.95, 0.7, snow);
  normal = normalize((viewMatrix * vec4(nW, 0.0)).xyz);
}
`;

export interface TerrainTextures {
  peak: THREE.Texture;
  near: THREE.Texture;
  far: THREE.Texture;
  normal: THREE.Texture;
}

export function terrainTextures(terrain: Terrain, anisotropy: number): TerrainTextures {
  const make = (image: ImageBitmap, srgb: boolean) => {
    const t = new THREE.Texture(image);
    // ImageBitmaps cannot be flipped on upload; row 0 is north, which is
    // v = 0 in the shader's uv, so no flip is wanted anyway.
    t.flipY = false;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = anisotropy;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.needsUpdate = true;
    return t;
  };
  return {
    peak: make(terrain.tiers.peak.color, true),
    near: make(terrain.tiers.near.color, true),
    far: make(terrain.tiers.far.color, true),
    normal: make(terrain.normal, false),
  };
}

export function terrainMaterial(
  terrain: Terrain,
  textures: TerrainTextures,
  atmo: Atmosphere,
  detailScale: number
): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
  const uniforms = {
    ...atmo.uniforms,
    uPeakColor: { value: textures.peak },
    uNearColor: { value: textures.near },
    uFarColor: { value: textures.far },
    uPeakNormal: { value: textures.normal },
    uWidths: {
      value: new THREE.Vector3(terrain.tiers.peak.width, terrain.tiers.near.width, terrain.tiers.far.width),
    },
    uFeather: { value: new THREE.Vector2(...FEATHER) },
    uDetail: { value: detailScale },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute float ao;\nvarying vec3 vWorld;\nvarying vec3 vWorldNormal;\nvarying float vAo;"
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWorldNormal = normal;\nvAo = ao;"
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${TERRAIN_PARS}`)
      .replace("#include <normal_fragment_maps>", TERRAIN_MAIN)
      .replace("#include <aomap_fragment>", "#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= vAo;")
      .replace(
        "#include <opaque_fragment>",
        `{
          vec3 rd = normalize(vWorld - cameraPosition);
          outgoingLight = mix(outgoingLight, hazeColor(rd), hazeAmount(cameraPosition, vWorld));
        }
        #include <opaque_fragment>`
      );
  };
  material.customProgramCacheKey = () => "ascent-terrain";
  return material;
}
