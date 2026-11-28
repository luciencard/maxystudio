// Nature réaliste de MaxyStudio : ciel physique (soleil, lune, étoiles, nuages), cycle jour/nuit, météo,
// et océan à vagues (vagues de Gerstner) qui fait flotter les objets et réagit aux impacts.
// Utilisé par l'éditeur (vue Scène) et par le moteur de jeu, pour que les deux montrent exactement la même chose.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { Lensflare, LensflareElement } from 'three/addons/objects/Lensflare.js';

export const WEATHER_NAMES = { clair: 'Ciel clair', nuageux: 'Nuageux', pluie: 'Pluie', orage: 'Orage', brouillard: 'Brouillard', neige: 'Neige' };
// Réglages de chaque météo : trouble de l'air, couverture nuageuse, lumière, force des vagues, brouillard, précipitations
const WEATHER = {
  clair: { turbidity: 3.2, rayleigh: 2.1, clouds: 0.18, light: 1, waves: 1, fogNear: 260, fogFar: 2300, rain: 0, snow: 0 },
  nuageux: { turbidity: 7, rayleigh: 2, clouds: 0.62, light: 0.62, waves: 1.35, fogNear: 250, fogFar: 1400, rain: 0, snow: 0 },
  pluie: { turbidity: 12, rayleigh: 2.6, clouds: 0.9, light: 0.36, waves: 1.7, fogNear: 60, fogFar: 520, rain: 1, snow: 0 },
  orage: { turbidity: 18, rayleigh: 3.2, clouds: 1, light: 0.2, waves: 2.6, fogNear: 40, fogFar: 330, rain: 1.6, snow: 0 },
  brouillard: { turbidity: 10, rayleigh: 2, clouds: 0.5, light: 0.55, waves: 0.8, fogNear: 6, fogFar: 110, rain: 0, snow: 0 },
  neige: { turbidity: 9, rayleigh: 2, clouds: 0.85, light: 0.55, waves: 0.85, fogNear: 50, fogFar: 450, rain: 0, snow: 1 }
};

export function defaultNature() {
  return { realistic: false, time: 17.2, daySpeed: 0, weather: 'clair', azimuth: 200, clouds: true, stars: true, moon: true };
}
export function defaultWater() {
  return {
    size: 300, detail: 'moyen', waves: true, height: 1.2, length: 36, speed: 1, direction: 0, choppiness: 0.55,
    deep: '#06324f', shallow: '#1b8a8f', foam: true, opacity: 0.95, floating: true, splashes: true, reactive: true, horizon: true, reflections: true
  };
}

// ---------------------------------------------------------------- Vagues (mêmes calculs sur le processeur et la carte graphique)
// Houle : 8 grandes vagues (longueur relative, direction, part de la hauteur).
const WAVE_SHAPE = [[1, 0, 0.44], [0.74, 17, 0.24], [0.56, -23, 0.16], [0.41, 39, 0.1], [0.3, -51, 0.068], [0.22, 71, 0.046], [0.16, -9, 0.031], [0.115, 31, 0.021]];
// Clapot : 12 petites vagues en vrai relief (longueur en mètres, direction autour du vent).
const CHOP_SHAPE = [[6.1, 12], [4.7, -34], [3.6, 47], [2.8, -8], [2.15, 63], [1.65, -55], [1.27, 26], [0.98, -71], [0.76, 39], [0.59, -19], [0.46, 81], [0.36, -44]];
const NW = WAVE_SHAPE.length + CHOP_SHAPE.length;
const PHASE = Array.from({ length: NW }, (_, i) => (((Math.sin(i * 12.9898 + 1) * 43758.5453) % 1) + 1) % 1 * Math.PI * 2);
/** État de la mer (0 = plate, 1 = normale, 2 = forte) : règle la pente des petites vagues. */
function seaState(w, weatherFactor) {
  const H = Math.max(0, +w.height || 0);
  return w.waves && H > 0 ? Math.min(2, Math.max(0.15, H / 1.2)) * Math.sqrt(weatherFactor) : 0;
}
/** Les vagues d'un plan d'eau : direction, nombre d'onde, amplitude, raideur, vitesse, longueur, phase. */
function waveSet(w, weatherFactor = 1) {
  if (!w.waves) return [];
  const H = Math.max(0, +w.height || 0) * weatherFactor, L = Math.max(2, +w.length || 36), base = ((+w.direction || 0) * Math.PI) / 180, sp = +w.speed || 1;
  // Crêtes : la part « pointue » des vagues (Gerstner) ; la tempête les rend plus raides
  const chop = Math.min(1, Math.max(0, Math.min(1, +w.choppiness || 0)) * (0.85 + 0.2 * weatherFactor));
  const swell = WAVE_SHAPE.map(([lf, deg, af], i) => {
    const k = (2 * Math.PI) / (L * lf), a = base + (deg * Math.PI) / 180;
    return { dx: Math.sin(a), dz: Math.cos(a), k, A: H * af, c: Math.sqrt(9.81 / k) * sp, L: L * lf, ph: PHASE[i], Q: 0 };
  });
  const sea = seaState(w, weatherFactor);
  const small = CHOP_SHAPE.map(([len, deg], j) => {
    const k = (2 * Math.PI) / len, a = base + (deg * Math.PI) / 180;
    return { dx: Math.sin(a), dz: Math.cos(a), k, A: (0.05 * sea) / k, c: Math.sqrt(9.81 / k) * sp, L: len, ph: PHASE[WAVE_SHAPE.length + j], Q: 0 };
  });
  // Somme des pentes « pointues » < 1 : les crêtes se resserrent sans se retourner
  for (const [list, part] of [[swell, 0.55], [small, 0.4]]) for (const v of list) v.Q = v.A > 0 ? Math.min(1, (chop * part) / (v.k * v.A * list.length)) : 0;
  return swell.concat(small);
}
function displace(waves, x, z, t, out) {
  out.x = 0; out.y = 0; out.z = 0;
  for (const v of waves) {
    const f = v.k * (v.dx * x + v.dz * z - v.c * t) + v.ph, c = Math.cos(f);
    out.x += v.Q * v.A * v.dx * c; out.z += v.Q * v.A * v.dz * c; out.y += v.A * Math.sin(f);
  }
  return out;
}
function rippleHeight(ripples, x, z, t) {
  let y = 0;
  for (const r of ripples) {
    const age = t - r.t;
    if (age < 0 || age > 6) continue;
    const d = Math.hypot(x - r.x, z - r.z);
    if (d > age * 5.5) continue;
    y += r.s * Math.exp(-d * 0.12 - age * 0.9) * Math.sin(d * 2.4 - age * 9);
  }
  return y;
}

/**
 * Maillage de l'eau : une grille en cercles autour de la caméra, très fine tout près (10 cm)
 * et de plus en plus large au loin. Les petites vagues sont donc du vrai relief en 3D là où on les voit.
 */
const GRIDS = {};
function polarGrid(seg) {
  if (GRIDS[seg]) return GRIDS[seg];
  const g = 1 + (2 * Math.PI) / seg, R = 2900;
  const radii = [0];
  for (let r = 0.1; r < R; r *= g) radii.push(r);
  radii.push(R);
  const nR = radii.length, pos = new Float32Array((1 + (nR - 1) * seg) * 3);
  let k = 3;
  for (let i = 1; i < nR; i++) for (let j = 0; j < seg; j++) {
    const a = (j / seg) * Math.PI * 2;
    pos[k++] = Math.cos(a) * radii[i]; pos[k++] = 0; pos[k++] = Math.sin(a) * radii[i];
  }
  const idx = new Uint32Array(seg * 3 + (nR - 2) * seg * 6);
  let n = 0;
  for (let j = 0; j < seg; j++) { idx[n++] = 0; idx[n++] = 1 + ((j + 1) % seg); idx[n++] = 1 + j; }
  for (let i = 1; i < nR - 1; i++) {
    const a0 = 1 + (i - 1) * seg, a1 = 1 + i * seg;
    for (let j = 0; j < seg; j++) {
      const j1 = (j + 1) % seg;
      idx[n++] = a0 + j; idx[n++] = a0 + j1; idx[n++] = a1 + j;
      idx[n++] = a0 + j1; idx[n++] = a1 + j1; idx[n++] = a1 + j;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const nor = new Float32Array(pos.length); for (let i = 1; i < nor.length; i += 3) nor[i] = 1;
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return (GRIDS[seg] = geo);
}
const SEGMENTS = { bas: 160, moyen: 256, eleve: 384 };

/** Détail de la surface : un relevé de mer (spectre de vagues de vent) calculé une fois, qui se répète sans couture. */
let DETAIL = null;
function detailTexture() {
  if (DETAIL) return DETAIL;
  const S = 256, sx = new Float32Array(S * S), sz = new Float32Array(S * S), COS = new Float32Array(S);
  for (let i = 0; i < S; i++) COS[i] = Math.cos((i / S) * Math.PI * 2);
  const rnd = rand(91), gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
  for (let m = -12; m <= 12; m++) for (let n = 0; n <= 12; n++) {
    if (n === 0 && m <= 0) continue;
    const kl = Math.hypot(m, n), along = n / kl;
    const P = (Math.exp(-1 / (kl * 0.32) ** 2) / kl ** 3.6) * (0.2 + along * along);
    const amp = Math.sqrt(P) * gauss(), ph = Math.floor(rnd() * S), am = amp * m, an = amp * n;
    for (let y = 0; y < S; y++) {
      const b = n * y + ph, row = y * S;
      for (let x = 0; x < S; x++) { const c = COS[(m * x + b) & (S - 1)]; sx[row + x] += am * c; sz[row + x] += an * c; }
    }
  }
  let e = 0; for (let i = 0; i < sx.length; i++) e += sx[i] * sx[i] + sz[i] * sz[i];
  const scale = 0.12 / Math.sqrt(e / sx.length / 2), data = new Uint8Array(S * S * 4);
  for (let i = 0; i < sx.length; i++) {
    data[i * 4] = Math.max(0, Math.min(255, 128 + sx[i] * scale * 255));
    data[i * 4 + 1] = Math.max(0, Math.min(255, 128 + sz[i] * scale * 255));
    data[i * 4 + 2] = 128; data[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  return (DETAIL = t);
}

const GLSL_WAVES = /* glsl */`
uniform float uTime;
uniform vec4 uWave[${NW}];     // dx, dz, k, A
uniform vec4 uWaveQC[${NW}];   // Q, c, longueur, phase
uniform vec4 uRip[8];          // x, z, t0, force
uniform vec2 uGridOff;
varying float vCrest;
varying float vJac;
varying vec3 vWorldWater;
varying vec2 vLocalW;
float maxyRipple(vec2 p) {
  float y = 0.0;
  for (int i = 0; i < 8; i++) {
    float age = uTime - uRip[i].z;
    if (uRip[i].w == 0.0 || age < 0.0 || age > 6.0) continue;
    float d = distance(p, uRip[i].xy);
    if (d > age * 5.5) continue;
    y += uRip[i].w * exp(-d * 0.12 - age * 0.9) * sin(d * 2.4 - age * 9.0);
  }
  return y;
}
// r : distance à la caméra. Une vague trop petite pour la grille à cette distance s'efface (pas de scintillement).
vec3 maxyWaves(vec2 p, float r, out vec3 n, out float jac) {
  vec3 d = vec3(0.0); n = vec3(0.0, 1.0, 0.0);
  float crest = 0.0, amp = 0.0, jxx = 1.0, jzz = 1.0, jxz = 0.0;
  for (int i = 0; i < ${NW}; i++) {
    vec4 w = uWave[i]; vec4 q = uWaveQC[i];
    float A = w.w * smoothstep(0.06 * r, 0.11 * r, q.z);
    if (A <= 0.0) continue;
    float f = w.z * (dot(w.xy, p) - q.y * uTime) + q.w;
    float cf = cos(f), sf = sin(f), QA = q.x * A;
    d.x += QA * w.x * cf; d.z += QA * w.y * cf; d.y += A * sf;
    n.x -= w.x * w.z * A * cf; n.z -= w.y * w.z * A * cf; n.y -= q.x * w.z * A * sf;
    float s = QA * w.z * sf;
    jxx -= s * w.x * w.x; jzz -= s * w.y * w.y; jxz -= s * w.x * w.y;
    if (i < ${WAVE_SHAPE.length}) { crest += A * sf; amp += A; }
  }
  float rp = maxyRipple(p);
  float e = 0.35;
  float rx = maxyRipple(p + vec2(e, 0.0)) - rp, rz = maxyRipple(p + vec2(0.0, e)) - rp;
  n = normalize(n + vec3(-rx / e, 0.0, -rz / e));
  d.y += rp;
  vCrest = amp > 0.0 ? clamp(crest / amp, -1.0, 1.0) : 0.0;
  jac = jxx * jzz - jxz * jxz;
  return d;
}`;

const _o = new THREE.Vector3(), _c = new THREE.Vector3(), _v = new THREE.Vector3(), _t = new THREE.Vector3(), _look = new THREE.Vector3();
const _n = new THREE.Vector3(0, 1, 0), _rot = new THREE.Matrix4(), _plane = new THREE.Plane(), _clip = new THREE.Vector4(), _q = new THREE.Vector4(), _size = new THREE.Vector2();

/** Le maillage d'un plan d'eau (objet « water »). */
export function buildWater(def) {
  const w = (def.water = Object.assign(defaultWater(), def.water || {}));
  const size = Math.max(10, Math.min(2000, +w.size || 300));
  const geo = polarGrid(SEGMENTS[w.detail] || SEGMENTS.moyen);
  const uniforms = {
    uTime: { value: 0 },
    uWave: { value: Array.from({ length: NW }, () => new THREE.Vector4()) },
    uWaveQC: { value: Array.from({ length: NW }, () => new THREE.Vector4()) },
    uGridOff: { value: new THREE.Vector2() },
    uHalf: { value: w.horizon ? 0 : size / 2 },
    uTrail: { value: Array.from({ length: 24 }, () => new THREE.Vector4(0, 0, -99, 0)) },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunK: { value: 1 },
    uChop: { value: 1 },
    uSea: { value: 1 },
    uDetail: { value: detailTexture() },
    uRefl: { value: null },
    uReflMat: { value: new THREE.Matrix4() },
    uReflOn: { value: 0 },
    uLevel: { value: 0 },
    uRip: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
    uShallow: { value: new THREE.Color(w.shallow) },
    uFoam: { value: w.foam ? 1 : 0 },
    uRain: { value: 0 }
  };
  const mat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(w.deep), roughness: 0.05, metalness: 0, ior: 1.333, specularIntensity: 1, envMapIntensity: 1,
    transparent: (+w.opacity || 1) < 1, opacity: +w.opacity || 1, side: THREE.FrontSide
  });
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = GLSL_WAVES + '\n' + sh.vertexShader
      .replace('#include <beginnormal_vertex>', `vec3 gp = position; gp.xz += uGridOff;
  vec3 wp0 = (modelMatrix * vec4(gp, 1.0)).xyz; vec3 waveN; float waveJ;
  vec3 waveD = maxyWaves(wp0.xz, max(1.0, distance(cameraPosition.xz, wp0.xz)), waveN, waveJ);
  vJac = waveJ; vLocalW = gp.xz; vec3 objectNormal = waveN;`)
      .replace('#include <begin_vertex>', 'vec3 transformed = gp + waveD; vWorldWater = wp0 + waveD;');
    sh.fragmentShader = `uniform vec3 uShallow; uniform float uFoam; uniform float uRain; uniform float uTime; varying float vCrest; varying float vJac; varying vec3 vWorldWater; varying vec2 vLocalW;
uniform vec4 uTrail[24]; uniform vec3 uSunDir; uniform float uSunK; uniform float uChop; uniform float uSea; uniform float uHalf;
uniform sampler2D uDetail; uniform sampler2D uRefl; uniform mat4 uReflMat; uniform float uReflOn; uniform float uLevel;
// Gouttes de pluie : un cercle qui s'ouvre dans chaque case de 0,6 m, à un moment au hasard
float mxH2(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 15743.123); }
vec2 mxRain(vec2 p, float t) {
  vec2 s = vec2(0.0);
  for (int l = 0; l < 2; l++) {
    vec2 q = p * (1.7 + float(l) * 1.4) + float(l) * 7.3;
    vec2 i = floor(q), f = fract(q) - 0.5;
    float ph = fract(t * 0.85 + mxH2(i));
    vec2 c = f - (vec2(mxH2(i + 3.1), mxH2(i + 5.7)) - 0.5) * 0.5;
    float d = length(c), rad = ph * 0.45;
    float w = exp(-pow((d - rad) * 26.0, 2.0)) * (1.0 - ph);
    s += c / (d + 1e-3) * w * 1.1;
  }
  return s;
}
// Pente du relevé de mer (3 tailles qui dérivent dans des sens différents : pas de motif qui se répète)
vec2 mxDetail(vec2 p, float t, float vd) {
  vec2 a = texture2D(uDetail, p / 9.0 + vec2(t * 0.021, t * 0.013)).rg - 0.5;
  vec2 q = mat2(0.8, -0.6, 0.6, 0.8) * p;
  vec2 b = texture2D(uDetail, q / 23.0 - vec2(t * 0.011, -t * 0.017)).rg - 0.5;
  vec2 c = texture2D(uDetail, p.yx / 2.7 + vec2(-t * 0.05, t * 0.03)).rg - 0.5;
  return a * 0.55 + b * 0.7 * smoothstep(6.0, 60.0, vd) + c.yx * 0.45 * (1.0 - smoothstep(3.0, 22.0, vd));
}
float mxHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float mxNoise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mxHash(i), mxHash(i + vec2(1, 0)), u.x), mix(mxHash(i + vec2(0, 1)), mxHash(i + vec2(1, 1)), u.x), u.y); }
` + sh.fragmentShader
      .replace('#include <clipping_planes_fragment>', `if (uHalf > 0.0 && (abs(vLocalW.x) > uHalf || abs(vLocalW.y) > uHalf)) discard;
#include <clipping_planes_fragment>`)
      .replace('#include <color_fragment>', `#include <color_fragment>
  // Crêtes plus claires (la lumière traverse l'eau)
  float crest = smoothstep(0.15, 0.95, vCrest);
  diffuseColor.rgb = mix(diffuseColor.rgb, uShallow, crest * 0.5);
  // Écume : là où les vagues se resserrent et déferlent (mesure de la compression de la surface), en filaments
  vec2 fp = vWorldWater.xz;
  float f1 = mxNoise(fp * 0.55 + vec2(uTime * 0.11, 0.0)), f2 = mxNoise(fp * 2.3 - vec2(0.0, uTime * 0.3)), f3 = mxNoise(fp * 7.0 + uTime * 0.5);
  float streaks = smoothstep(0.42, 0.78, f1 * 0.55 + f2 * 0.3 + f3 * 0.15);
  float breakF = smoothstep(0.6 + 0.22 * clamp(uSea - 0.9, 0.0, 1.0), 0.18, vJac + (f1 - 0.5) * 0.25) * smoothstep(0.2, 0.7, uSea);
  float foam = uFoam * clamp(breakF * (0.3 + 0.7 * streaks) + smoothstep(0.85, 1.0, vCrest) * 0.12 * streaks, 0.0, 1.0);
  float wake = 0.0;
  for (int i = 0; i < 24; i++) {
    float age = uTime - uTrail[i].z;
    if (age < 0.0 || age > 7.0 || uTrail[i].w <= 0.0) continue;
    float w = uTrail[i].w * (1.0 + age * 0.35);
    float d = distance(fp, uTrail[i].xy);
    wake += exp(-d * d / (w * w)) * (1.0 - age / 7.0);
  }
  foam = clamp(foam + min(1.0, wake) * (0.35 + 0.65 * streaks), 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb * 0.45, vec3(0.93, 0.96, 0.97), foam);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  // Au loin, les vagues trop petites pour être vues rendent le reflet plus flou (comme une vraie mer vers l'horizon)
  roughnessFactor = clamp(roughnessFactor + foam * 0.55 + uRain * 0.12 + smoothstep(25.0, 600.0, length(vViewPosition)) * 0.14, 0.0, 1.0);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    float vd = length(vViewPosition);
    vec2 sl = mxDetail(vWorldWater.xz, uTime, vd) * uChop * (0.35 + 0.65 * min(uSea, 1.6)) * (1.0 + uRain * 0.5) + mxRain(vWorldWater.xz, uTime) * uRain * exp(-vd / 45.0);
    normal = normalize(normal + (viewMatrix * vec4(-sl.x, 0.0, -sl.y, 0.0)).xyz);
  }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
  {
    // Lumière qui traverse le haut des vagues (effet turquoise quand on regarde vers le soleil)
    vec3 V = normalize(cameraPosition - vWorldWater);
    float back = pow(clamp(dot(V, -uSunDir) + 0.15, 0.0, 1.0), 3.0);
    float thin = smoothstep(-0.1, 0.85, vCrest);
    totalEmissiveRadiance += uShallow * (back * thin * 1.4 + thin * 0.12) * uSunK * (1.0 - foam);
    // Lumière qui entre dans l'eau, s'y diffuse et ressort : bleu-vert profond quand on regarde vers le bas, presque rien en rasant
    vec3 wn2 = inverseTransformDirection(normal, viewMatrix);
    float facing = clamp(dot(V, wn2), 0.0, 1.0);
    vec3 diffus = mix(vec3(0.0, 0.075, 0.11), uShallow * 0.55, 0.35 + 0.4 * thin);
    totalEmissiveRadiance += diffus * (0.04 + 0.3 * facing * facing) * (0.12 + 0.88 * uSunK) * (1.0 - foam);
  }`)
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
  #if defined( RE_IndirectSpecular )
  if (uReflOn > 0.5) {
    // Reflet réel (ciel, nuages, soleil couchant, objets), déformé par les vagues
    vec3 wn = inverseTransformDirection(normal, viewMatrix);
    vec4 rc = uReflMat * vec4(vWorldWater.x, uLevel, vWorldWater.z, 1.0);
    vec2 ruv = rc.xy / rc.w + clamp(wn.xz, -0.5, 0.5) * 0.09;
    float edge = smoothstep(0.0, 0.05, ruv.x) * smoothstep(1.0, 0.95, ruv.x) * smoothstep(0.0, 0.05, ruv.y) * smoothstep(1.0, 0.95, ruv.y);
    vec3 rcol = texture2D(uRefl, clamp(ruv, 0.002, 0.998)).rgb;
    radiance = mix(radiance, rcol, edge * (1.0 - smoothstep(0.12, 0.45, material.roughness)));
  }
  #endif`);
  };
  mat.customProgramCacheKey = () => 'maxy-water-3';
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.userData.water = { def: w, uniforms, waves: [], ripples: [], factor: 1 };
  mesh.renderOrder = 1;
  // Sélection dans l'éditeur : le carré de la taille choisie (la grille, elle, suit la caméra)
  const box = new THREE.Box3(new THREE.Vector3(-size / 2, -1, -size / 2), new THREE.Vector3(size / 2, 1, size / 2));
  mesh.raycast = function (raycaster, hits) {
    this.getWorldPosition(_o);
    _plane.set(_n, -_o.y);
    const p = raycaster.ray.intersectPlane(_plane, _v);
    if (!p || Math.abs(p.x - _o.x) > size / 2 || Math.abs(p.z - _o.z) > size / 2) return;
    const d = raycaster.ray.origin.distanceTo(p);
    if (d >= raycaster.near && d <= raycaster.far) hits.push({ distance: d, point: p.clone(), object: this });
  };
  mesh.userData.box = box;
  // Avant chaque image : grille centrée sur la caméra, puis le reflet (vue miroir sous la surface)
  const refl = { rt: null, cam: new THREE.PerspectiveCamera(), busy: false, mat: uniforms.uReflMat.value };
  mesh.onBeforeRender = (renderer, scene, camera) => {
    if (refl.busy) return;
    mesh.getWorldPosition(_o); _c.setFromMatrixPosition(camera.matrixWorld);
    let ox = _c.x - _o.x, oz = _c.z - _o.z;
    const half = uniforms.uHalf.value;
    if (half > 0) { ox = Math.max(-half, Math.min(half, ox)); oz = Math.max(-half, Math.min(half, oz)); }
    uniforms.uGridOff.value.set(ox, oz);
    uniforms.uLevel.value = _o.y;
    uniforms.uReflOn.value = 0;
    if (w.reflections === false || !camera.isPerspectiveCamera || _c.y < _o.y + 0.02) return;
    renderer.getDrawingBufferSize(_size);
    const rw = Math.max(64, Math.round(_size.x * 0.5)), rh = Math.max(64, Math.round(_size.y * 0.5));
    if (!refl.rt) refl.rt = new THREE.WebGLRenderTarget(rw, rh, { type: THREE.HalfFloatType });
    else if (refl.rt.width !== rw || refl.rt.height !== rh) refl.rt.setSize(rw, rh);
    const vc = refl.cam;
    // Caméra miroir (comme un reflet dans un lac), coupée sous la surface
    _v.subVectors(_o.set(_c.x, _o.y, _c.z), _c).reflect(_n).negate().add(_o);
    _rot.extractRotation(camera.matrixWorld);
    _look.set(0, 0, -1).applyMatrix4(_rot).add(_c);
    _t.subVectors(_o, _look).reflect(_n).negate().add(_o);
    vc.position.copy(_v);
    vc.up.set(0, 1, 0).applyMatrix4(_rot).reflect(_n);
    vc.lookAt(_t);
    vc.far = camera.far; vc.near = camera.near;
    vc.layers.mask = camera.layers.mask;
    vc.updateMatrixWorld();
    vc.projectionMatrix.copy(camera.projectionMatrix);
    refl.mat.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    refl.mat.multiply(vc.projectionMatrix).multiply(vc.matrixWorldInverse);
    _plane.setFromNormalAndCoplanarPoint(_n, _t.set(_c.x, _o.y - 0.35, _c.z)).applyMatrix4(vc.matrixWorldInverse);
    _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
    const pm = vc.projectionMatrix.elements;
    _q.set((Math.sign(_clip.x) + pm[8]) / pm[0], (Math.sign(_clip.y) + pm[9]) / pm[5], -1, (1 + pm[10]) / pm[14]);
    _clip.multiplyScalar(2 / _clip.dot(_q));
    pm[2] = _clip.x; pm[6] = _clip.y; pm[10] = _clip.z + 1; pm[14] = _clip.w;
    const flare = refl.flare !== undefined ? refl.flare : (refl.flare = scene.getObjectByName('__flare') || null);
    const flareVis = flare && flare.visible;
    const prevRT = renderer.getRenderTarget(), prevXR = renderer.xr.enabled, prevShadow = renderer.shadowMap.autoUpdate;
    refl.busy = true; mesh.visible = false; if (flare) flare.visible = false;
    renderer.xr.enabled = false; renderer.shadowMap.autoUpdate = false;
    try {
      renderer.setRenderTarget(refl.rt);
      renderer.state.buffers.depth.setMask(true);
      if (renderer.autoClear === false) renderer.clear();
      renderer.render(scene, vc);
    } finally {
      renderer.xr.enabled = prevXR; renderer.shadowMap.autoUpdate = prevShadow;
      renderer.setRenderTarget(prevRT);
      if (camera.viewport !== undefined) renderer.state.viewport(camera.viewport);
      mesh.visible = true; if (flare) flare.visible = flareVis; refl.busy = false;
    }
    uniforms.uRefl.value = refl.rt.texture;
    uniforms.uReflOn.value = 1;
  };
  setWaves(mesh, 1);
  return mesh;
}
function setWaves(mesh, factor) {
  const st = mesh.userData.water;
  st.factor = factor;
  st.waves = waveSet(st.def, factor);
  st.uniforms.uSea.value = seaState(st.def, factor);
  for (let i = 0; i < NW; i++) {
    const v = st.waves[i];
    st.uniforms.uWave.value[i].set(v ? v.dx : 0, v ? v.dz : 0, v ? v.k : 0, v ? v.A : 0);
    st.uniforms.uWaveQC.value[i].set(v ? v.Q : 0, v ? v.c : 0, v ? v.L : 0, v ? v.ph : 0);
  }
}

const tmp = { x: 0, y: 0, z: 0 };
/** Hauteur de la surface de cette eau au point (x, z) du monde (en tenant compte du déplacement horizontal des vagues). */
function surfaceAt(mesh, x, z, swellOnly = false) {
  const st = mesh.userData.water, t = st.uniforms.uTime.value;
  const waves = swellOnly ? st.waves.slice(0, WAVE_SHAPE.length) : st.waves;
  const o = mesh.getWorldPosition(new THREE.Vector3());
  let px = x, pz = z;
  for (let i = 0; i < 4; i++) { displace(waves, px, pz, t, tmp); px = x - tmp.x; pz = z - tmp.z; }
  displace(waves, px, pz, t, tmp);
  return o.y + tmp.y + rippleHeight(st.ripples, x, z, t);
}
function inside(mesh, x, z) {
  const st = mesh.userData.water;
  if (st.def.horizon) return true; // mer jusqu'au bout du monde
  const o = mesh.getWorldPosition(new THREE.Vector3()), h = (+st.def.size || 300) / 2;
  return Math.abs(x - o.x) <= h && Math.abs(z - o.z) <= h;
}
function waters(world) {
  const out = [];
  world.scene.traverse(o => { if (o.userData.water && o.visible) out.push(o); });
  return out;
}
/** Eau sous le point (x, z) : { height, water } ou null. swellOnly : seulement la houle (sans le petit clapot). */
export function waterAt(world, x, z, swellOnly = false) {
  for (const m of waters(world)) if (inside(m, x, z)) return { height: surfaceAt(m, x, z, swellOnly), water: m };
  return null;
}

// ---------------------------------------------------------------- Éclaboussures (gouttes) et ronds dans l'eau
function dropsFor(world) {
  if (world.drops) return world.drops;
  const N = 600;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3).fill(-9999), 3));
  // Gouttes rondes et douces (pas de carrés)
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const gx = c.getContext('2d'), grad = gx.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.45, 'rgba(235,248,255,0.75)'); grad.addColorStop(1, 'rgba(235,248,255,0)');
  gx.fillStyle = grad; gx.fillRect(0, 0, 32, 32);
  const tex = new THREE.CanvasTexture(c);
  const p = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xf2fbff, map: tex, size: 0.22, transparent: true, opacity: 0.95, depthWrite: false, alphaTest: 0.02 }));
  p.frustumCulled = false; p.name = '__drops';
  world.scene.add(p);
  world.drops = { points: p, vel: new Float32Array(N * 3), life: new Float32Array(N), next: 0, N };
  return world.drops;
}
/** Éclaboussure à (x, y, z) : gouttes projetées et ronds dans l'eau (force 0 à 3). */
export function splash(world, x, y, z, strength = 1) {
  const hit = waterAt(world, x, z);
  if (!hit) return false;
  const st = hit.water.userData.water;
  const s = Math.max(0.1, Math.min(3, +strength || 1));
  if (st.def.reactive !== false) {
    st.ripples.push({ x, z, t: st.uniforms.uTime.value, s: 0.35 * s });
    if (st.ripples.length > 8) st.ripples.shift();
    st.ripples.forEach((r, i) => st.uniforms.uRip.value[i].set(r.x, r.z, r.t, r.s));
  }
  if (st.def.splashes !== false) {
    const d = dropsFor(world), pos = d.points.geometry.attributes.position.array;
    const n = Math.round(40 * s);
    for (let i = 0; i < n; i++) {
      const k = d.next = (d.next + 1) % d.N, a = Math.random() * Math.PI * 2, r = Math.random() * 2.2 * s;
      pos[k * 3] = x; pos[k * 3 + 1] = hit.height + 0.05; pos[k * 3 + 2] = z;
      d.vel[k * 3] = Math.cos(a) * r; d.vel[k * 3 + 1] = (3 + Math.random() * 5) * Math.sqrt(s); d.vel[k * 3 + 2] = Math.sin(a) * r;
      d.life[k] = 1.6;
    }
    d.points.geometry.attributes.position.needsUpdate = true;
  }
  return true;
}

/** Sillage d'écume au point (x, z), largeur en mètres (appelé souvent derrière un objet qui avance). */
export function trail(world, x, z, width = 0.8) {
  const hit = waterAt(world, x, z);
  if (!hit) return false;
  const st = hit.water.userData.water;
  st.trail = st.trail || [];
  st.trail.push({ x, z, t: st.uniforms.uTime.value, w: Math.max(0.1, Math.min(6, +width || 0.8)) });
  if (st.trail.length > 24) st.trail.shift();
  st.trail.forEach((r, i) => st.uniforms.uTrail.value[i].set(r.x, r.z, r.t, r.w));
  return true;
}
/** Gerbe d'eau projetée de côté (dx, dz : direction), par exemple sous une planche qui tourne. */
export function spray(world, x, y, z, dx = 0, dz = 0, amount = 1) {
  const hit = waterAt(world, x, z);
  if (!hit || hit.water.userData.water.def.splashes === false) return false;
  const d = dropsFor(world), pos = d.points.geometry.attributes.position.array;
  const n = Math.round(14 * Math.max(0.1, Math.min(3, +amount || 1)));
  const len = Math.hypot(dx, dz) || 1;
  for (let i = 0; i < n; i++) {
    const k = d.next = (d.next + 1) % d.N, sp = 3 + Math.random() * 4 * amount;
    pos[k * 3] = x + (Math.random() - 0.5) * 0.4; pos[k * 3 + 1] = hit.height + 0.05; pos[k * 3 + 2] = z + (Math.random() - 0.5) * 0.4;
    d.vel[k * 3] = (dx / len) * sp + (Math.random() - 0.5) * 1.5; d.vel[k * 3 + 1] = 1.5 + Math.random() * 3 * amount; d.vel[k * 3 + 2] = (dz / len) * sp + (Math.random() - 0.5) * 1.5;
    d.life[k] = 0.9 + Math.random() * 0.5;
  }
  d.points.geometry.attributes.position.needsUpdate = true;
  return true;
}

// ---------------------------------------------------------------- Ciel, soleil, lune, étoiles, nuages, pluie
const rand = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function valueNoise(rnd, size) {
  const g = new Float32Array(size * size);
  for (let i = 0; i < g.length; i++) g[i] = rnd();
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const at = (a, b) => g[((b % size + size) % size) * size + ((a % size + size) % size)];
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    return (at(xi, yi) * (1 - sx) + at(xi + 1, yi) * sx) * (1 - sy) + (at(xi, yi + 1) * (1 - sx) + at(xi + 1, yi + 1) * sx) * sy;
  };
}
/** Lune : disque avec assombrissement du bord, « mers » sombres et cratères éclairés d'un côté. */
function moonTexture() {
  const S = 512, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'), img = g.createImageData(S, S), d = img.data;
  const nz = valueNoise(rand(5), 64);
  const fbm = (x, y) => nz(x, y) * 0.5 + nz(x * 2.1, y * 2.1) * 0.25 + nz(x * 4.3, y * 4.3) * 0.125 + nz(x * 8.7, y * 8.7) * 0.0625;
  const R = S * 0.46, cx = S / 2;
  const rnd = rand(17), craters = Array.from({ length: 70 }, () => ({ x: (rnd() - 0.5) * 1.7 * R, y: (rnd() - 0.5) * 1.7 * R, r: R * (0.02 + rnd() ** 3 * 0.12) }));
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = x - cx, dy = y - cx, rr = Math.hypot(dx, dy) / R, i = (y * S + x) * 4;
    if (rr > 1) { d[i + 3] = 0; continue; }
    const limb = Math.pow(1 - rr * rr, 0.25);
    const maria = fbm(x / 70, y / 70);
    let v = 0.86 - Math.max(0, maria - 0.47) * 1.5 + (fbm(x / 9, y / 9) - 0.47) * 0.12;
    for (const k of craters) {
      const q = Math.hypot(dx - k.x, dy - k.y) / k.r;
      if (q < 1.25) v += q < 1 ? -0.1 * (1 - q) + (((dx - k.x) + (dy - k.y)) / k.r) * -0.05 : 0.06 * (1.25 - q) * 4;
    }
    v = Math.max(0.25, Math.min(1, v)) * limb;
    d[i] = v * 236; d[i + 1] = v * 238; d[i + 2] = v * 242; d[i + 3] = 255 * Math.min(1, (1 - rr) * 60);
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function glowTexture(inner, outer) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'), gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gr.addColorStop(0, inner); gr.addColorStop(0.18, inner.replace(/[\d.]+\)$/, '0.45)')); gr.addColorStop(1, outer);
  g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}
function flareTexture(ring) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'), gr = g.createRadialGradient(64, 64, ring ? 40 : 0, 64, 64, 64);
  gr.addColorStop(0, ring ? 'rgba(255,240,220,0)' : 'rgba(255,255,255,0.9)'); gr.addColorStop(ring ? 0.7 : 0.3, 'rgba(255,230,200,0.35)'); gr.addColorStop(1, 'rgba(255,220,180,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
/** Étoiles : beaucoup de faibles, quelques brillantes, couleurs légèrement différentes (bleues, blanches, orangées). */
function makeStars() {
  const grp = new THREE.Group(); grp.name = '__stars';
  const rnd = rand(11);
  for (const [N, size] of [[3000, 1.4], [260, 3]]) {
    const pos = new Float32Array(N * 3), col = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - u * u);
      pos.set([Math.cos(a) * r * 1500, Math.abs(u) * 1500, Math.sin(a) * r * 1500], i * 3);
      const t = rnd();
      col.set(t < 0.2 ? [0.75, 0.85, 1] : t > 0.85 ? [1, 0.85, 0.7] : [1, 1, 1], i * 3);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const p = new THREE.Points(g, new THREE.PointsMaterial({ size, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0, depthWrite: false, fog: false, map: glowTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)') }));
    p.renderOrder = -2; p.frustumCulled = false;
    grp.add(p);
  }
  return grp;
}
/** Ciel de nuit : bleu très sombre, plus clair à l'horizon et autour de la lune (fondu par-dessus le ciel physique). */
function makeNightDome() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, transparent: true, depthWrite: false, fog: false,
    uniforms: { uNight: { value: 0 }, uMoon: { value: new THREE.Vector3(0, 1, 0) }, uTwilight: { value: 0 } },
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uNight; uniform vec3 uMoon; uniform float uTwilight; varying vec3 vD;
      void main(){
        float h = max(vD.y, 0.0);
        vec3 zen = vec3(0.004, 0.009, 0.028), hor = vec3(0.028, 0.045, 0.09);
        vec3 col = mix(hor, zen, pow(h, 0.45));
        // Lueur bleutée autour de la lune, lueur chaude sur l'horizon juste après le coucher
        col += vec3(0.05, 0.07, 0.12) * pow(max(dot(vD, normalize(uMoon)), 0.0), 8.0);
        col += vec3(0.16, 0.07, 0.03) * uTwilight * exp(-h * 9.0);
        if (vD.y < 0.0) col = hor * 0.6;
        gl_FragColor = vec4(col, uNight);
      }`
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1450, 48, 24), mat);
  m.name = '__night'; m.renderOrder = -3; m.frustumCulled = false;
  return m;
}
/** Nuages en volume : formes gonflées (bruit déformé), dessous sombre, bords lumineux côté soleil, voile d'altitude. */
function makeClouds() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, transparent: true, depthWrite: false, fog: false,
    uniforms: { uTime: { value: 0 }, uCover: { value: 0.3 }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uLight: { value: new THREE.Color(1, 1, 1) }, uDark: { value: 0.7 } },
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uTime; uniform float uCover; uniform vec3 uSun; uniform vec3 uLight; uniform float uDark; varying vec3 vD;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f); return mix(mix(h(i), h(i+vec2(1,0)), u.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), u.x), u.y); }
      float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 6; i++) { v += a * n(p); p = p * 2.02 + 3.1; a *= 0.5; } return v; }
      float cloud(vec2 p){ vec2 q = vec2(fbm(p * 0.7 + vec2(0.0, uTime * 0.01)), fbm(p * 0.7 + vec2(5.2, 1.3) - uTime * 0.008)); return fbm(p + 0.75 * q); }
      void main(){
        if (vD.y < -0.02) discard;
        float hgt = max(vD.y, 0.0);
        vec2 uv = vD.xz / (hgt + 0.18) * mix(0.75, 0.45, uCover) + vec2(uTime * 0.004, uTime * 0.0015);
        float c = cloud(uv);
        float lo = 1.0 - uCover * 0.8 - 0.1;
        float dens = smoothstep(lo, lo + 0.3, c) * (0.8 + 0.2 * n(uv * 9.0 + uTime * 0.02));
        // Lumière : plus clair là où le nuage s'amincit vers le soleil (ombre propre), dessous plus sombre
        vec2 toSun = normalize(uSun.xz + vec2(1e-4)) * 0.06;
        float cs = cloud(uv + toSun);
        float shade = clamp(0.62 - (cs - c) * 4.5 + (1.0 - dens) * 0.35 - smoothstep(0.55, 0.95, c) * uCover * 0.35, 0.08, 1.0);
        float sunAng = max(dot(vD, normalize(uSun)), 0.0);
        float silver = pow(sunAng, 10.0) * (1.0 - dens) * 1.8 + pow(sunAng, 3.0) * 0.25;
        // Ombre des nuages éclairée par le bleu du ciel (pas grise), dessous plus sombre quand le ciel est couvert
        vec3 amb = mix(vec3(0.36, 0.44, 0.58), vec3(0.2, 0.22, 0.27), uCover) * (0.3 + 0.7 * uDark);
        vec3 col = mix(amb, uLight, shade) + uLight * silver;
        // Voile d'altitude (cirrus) étiré
        float ci = smoothstep(0.58, 0.86, fbm(uv * vec2(0.25, 0.9) + vec2(uTime * 0.012, 0.0))) * 0.3 * (1.0 - uCover * 0.6);
        float a = clamp(dens + ci * (1.0 - dens), 0.0, 1.0);
        col = mix(uLight * 0.95, col, dens / (dens + ci + 1e-4));
        float ov = smoothstep(0.55, 0.95, uCover);
        col = mix(col, mix(uLight * 0.82, col * 0.8, dens), ov);
        a = max(a, ov * 0.97);
        float fade = mix(smoothstep(0.0, 0.14, vD.y), 1.0, smoothstep(0.55, 0.95, uCover));
        gl_FragColor = vec4(col, a * fade * 0.98);
      }`
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1400, 64, 32), mat);
  m.name = '__clouds'; m.renderOrder = -1; m.frustumCulled = false;
  return m;
}
/** Pluie : traits de longueurs variées, inclinés par le vent ; neige : flocons qui ondulent. */
function makeRain(snow) {
  const N = snow ? 2600 : 6500;
  const g = new THREE.BufferGeometry();
  const pos = new Float32Array(N * (snow ? 3 : 6));
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const obj = snow
    ? new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 0.16, transparent: true, opacity: 0.9, depthWrite: false, map: glowTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)') }))
    : new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xc3d0dc, transparent: true, opacity: 0.32, depthWrite: false }));
  obj.frustumCulled = false; obj.name = snow ? '__snow' : '__rain';
  const seeds = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) {
    const r = Math.pow(Math.random(), 0.6) * 32, a = Math.random() * Math.PI * 2;   // plus de gouttes près de la caméra
    seeds.set([Math.cos(a) * r, Math.random() * 40, Math.sin(a) * r, 0.5 + Math.random() * 0.9], i * 4);
  }
  obj.userData = { N, seeds, snow };
  return obj;
}

/** Applique les réglages « Nature » (appelé par applyEnvironment, à chaque changement de l'environnement). */
export function applyNature(world, env) {
  const nat = (env.nature = Object.assign(defaultNature(), env.nature || {}));
  const on = !!nat.realistic;
  if (world.sky) world.sky.visible = !on;
  if (!on) {
    for (const k of ['physSky', 'night', 'stars', 'moon', 'moonGlow', 'sunGlow', 'flareAnchor', 'clouds', 'rain', 'snow']) if (world[k]) world[k].visible = false;
    world.nature = null;
    return;
  }
  if (!world.physSky) {
    world.physSky = new Sky(); world.physSky.scale.setScalar(1800); world.physSky.name = '__physSky';
    world.physSky.material.fog = false;
    world.stars = makeStars();
    world.moon = new THREE.Sprite(new THREE.SpriteMaterial({ map: moonTexture(), transparent: true, depthWrite: false, fog: false }));
    world.moon.scale.setScalar(70); world.moon.name = '__moon';
    world.moonGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture('rgba(200,215,255,0.5)', 'rgba(200,215,255,0)'), transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }));
    world.moonGlow.scale.setScalar(380); world.moonGlow.name = '__moonGlow';
    world.sunGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture('rgba(255,244,225,0.9)', 'rgba(255,200,140,0)'), transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }));
    world.sunGlow.scale.setScalar(340); world.sunGlow.name = '__sunGlow';
    // Reflets d'objectif quand on regarde le soleil
    world.flare = new Lensflare();
    const ring = flareTexture(true), dot = flareTexture(false);
    world.flare.addElement(new LensflareElement(dot, 90, 0.6));
    world.flare.addElement(new LensflareElement(dot, 50, 0.85));
    world.flareAnchor = new THREE.Object3D(); world.flareAnchor.name = '__flare'; world.flareAnchor.add(world.flare);
    world.clouds = makeClouds();
    world.night = makeNightDome();
    world.rain = makeRain(false); world.snow = makeRain(true);
    // Ciel, astres et nuages : un groupe qui suit la caméra (on peut voler des kilomètres sans sortir du ciel)
    world.skyRoot = new THREE.Group(); world.skyRoot.name = '__skyRoot';
    world.skyRoot.add(world.physSky, world.night, world.stars, world.moonGlow, world.moon, world.sunGlow, world.flareAnchor, world.clouds);
    world.scene.add(world.skyRoot, world.rain, world.snow);
  }
  world.physSky.visible = true;
  world.nature = { nat, clock: +nat.time || 0, flash: 0, nextFlash: 4, envKey: '', envAt: 0 };
  updateSky(world);
}

function sunVector(timeH, azimuthDeg) {
  // Jour de 6 h à 20 h (le soleil se couche vers 20 h), nuit de 20 h à 6 h
  const day = ((timeH % 24) + 24) % 24;
  const elev = day >= 6 && day <= 20
    ? Math.sin(((day - 6) / 14) * Math.PI) * (68 * Math.PI / 180)
    : -Math.sin((((day - 20 + 24) % 24) / 10) * Math.PI) * (40 * Math.PI / 180);
  const az = ((azimuthDeg - 90 + ((day - 6) / 14) * 180) * Math.PI) / 180;
  return new THREE.Vector3(Math.cos(elev) * Math.sin(az), Math.sin(elev), Math.cos(elev) * Math.cos(az)).normalize();
}

function updateSky(world) {
  const N = world.nature; if (!N) return;
  const nat = N.nat, W = WEATHER[nat.weather] || WEATHER.clair;
  const sun = sunVector(N.clock, +nat.azimuth || 200);
  const u = world.physSky.material.uniforms;
  u.sunPosition.value.copy(sun);
  const dusk = (1 - THREE.MathUtils.smoothstep(sun.y, 0.0, 0.3)) * (1 - W.clouds); // air plus chargé au coucher : ciel orangé
  u.turbidity.value = W.turbidity + dusk * 6; u.rayleigh.value = W.rayleigh + dusk * 0.9; u.mieCoefficient.value = 0.005; u.mieDirectionalG.value = 0.82;
  const dayK = THREE.MathUtils.smoothstep(sun.y, -0.12, 0.12); // 0 la nuit, 1 le jour
  const lowK = 1 - THREE.MathUtils.smoothstep(sun.y, 0.02, 0.4); // soleil bas : lumière chaude
  // Lumière principale : le soleil le jour, la lune la nuit
  const moonDir = sun.clone().multiplyScalar(-1); moonDir.y = Math.abs(moonDir.y) * 0.8 + 0.15; moonDir.normalize();
  const light = world.sun;
  const dir = dayK > 0.02 ? sun : moonDir;
  light.position.copy(dir).multiplyScalar(80);
  const warm = new THREE.Color('#fff3df').lerp(new THREE.Color('#ff9a52'), lowK);
  light.color.copy(dayK > 0.02 ? warm : new THREE.Color('#9fb6ff'));
  light.intensity = (dayK > 0.02 ? 3.2 * dayK : 0.35) * W.light + N.flash * 4;
  world.hemi.intensity = (0.15 + 0.85 * dayK) * (0.55 + 0.45 * W.light) * 0.9 + N.flash * 2.5;
  world.hemi.color.set('#bcd4ff').lerp(new THREE.Color('#ffd8b0'), lowK * dayK);
  // Étoiles, lune, nuages
  world.stars.visible = nat.stars !== false;
  const starA = (1 - dayK) * (1 - W.clouds * 0.85), tw = world.waterTime || 0;
  world.stars.children.forEach((p, i) => { p.material.opacity = starA * (i ? 0.88 + 0.12 * Math.sin(tw * 2.3) : 0.8 + 0.2 * Math.sin(tw * 3.7 + 1)); });
  // Halo du soleil et reflets d'objectif (cachés par les nuages et la nuit)
  const sunVis = THREE.MathUtils.smoothstep(sun.y, -0.03, 0.05) * (1 - W.clouds * 0.9);
  world.sunGlow.visible = sunVis > 0.01; world.flareAnchor.visible = sunVis > 0.2;
  world.sunGlow.position.copy(sun).multiplyScalar(1250);
  world.sunGlow.material.opacity = sunVis * (0.35 + 0.5 * lowK);
  world.sunGlow.material.color.copy(warm);
  world.flareAnchor.position.copy(sun).multiplyScalar(1250);
  world.moon.visible = nat.moon !== false && moonDir.y > -0.05;
  world.moon.position.copy(moonDir).multiplyScalar(1300);
  world.moon.material.opacity = (1 - dayK * 0.85) * (1 - W.clouds * 0.7);
  world.moonGlow.visible = world.moon.visible; world.moonGlow.position.copy(world.moon.position);
  world.moonGlow.material.opacity = (1 - dayK) * (1 - W.clouds * 0.6) * 0.6;
  const nu = world.night.material.uniforms;
  world.night.visible = dayK < 0.999;
  nu.uNight.value = 1 - dayK; nu.uMoon.value.copy(moonDir);
  nu.uTwilight.value = THREE.MathUtils.smoothstep(sun.y, -0.25, -0.02) * (1 - W.clouds * 0.8);
  world.clouds.visible = nat.clouds !== false;
  const cu = world.clouds.material.uniforms;
  cu.uCover.value = W.clouds; cu.uSun.value.copy(sun);
  cu.uLight.value.copy(warm).multiplyScalar((0.12 + 0.88 * dayK) * (0.35 + 0.65 * W.light)).lerp(new THREE.Color('#8a94a6').multiplyScalar(0.3 + 0.7 * W.light), W.clouds * 0.85);
  cu.uDark.value = 0.25 + 0.75 * dayK;
  // Brouillard de la météo (sauf si la scène a son propre brouillard)
  const envFog = world.env && world.env.fog && world.env.fog.enabled;
  if (!envFog) {
    if (W.fogFar > 0) {
      const fc = new THREE.Color('#aebfd0').lerp(new THREE.Color('#d9a27a'), lowK * (1 - W.clouds)).lerp(new THREE.Color('#8d969f'), W.clouds * 0.8)
        .multiplyScalar((0.06 + 0.94 * dayK) * (0.3 + 0.7 * W.light));
      if (!(world.scene.fog instanceof THREE.Fog)) world.scene.fog = new THREE.Fog(fc, W.fogNear, W.fogFar);
      world.scene.fog.color.copy(fc); world.scene.fog.near = W.fogNear; world.scene.fog.far = W.fogFar;
    } else world.scene.fog = null;
  }
  world.rain.visible = W.rain > 0; world.snow.visible = W.snow > 0;
  // Force des vagues selon la météo
  for (const m of waters(world)) if (m.userData.water.factor !== W.waves) setWaves(m, W.waves);
  for (const m of waters(world)) {
    const u = m.userData.water.uniforms;
    u.uRain.value = W.rain > 0 ? 1 : 0;
    u.uSunDir.value.copy(sun);
    u.uSunK.value = dayK * W.light;
    u.uChop.value = 0.8 + 0.4 * W.waves;
  }
  N.dayK = dayK; N.sun = sun;
}

function updatePrecip(obj, cam, dt, speed) {
  if (!obj.visible) return;
  const { N, seeds, snow } = obj.userData;
  const pos = obj.geometry.attributes.position.array;
  const cx = cam ? cam.position.x : 0, cy = cam ? cam.position.y : 0, cz = cam ? cam.position.z : 0;
  const wind = 0.16 * speed;
  for (let i = 0; i < N; i++) {
    const L = seeds[i * 4 + 3];
    let y = seeds[i * 4 + 1] - dt * (snow ? 2.2 : 24 + L * 6) * speed;
    if (y < -8) y += 40;
    seeds[i * 4 + 1] = y;
    const sx = snow ? Math.sin(y * 0.7 + i) * 0.6 : -y * wind * 0.3;
    const x = cx + seeds[i * 4] + sx, z = cz + seeds[i * 4 + 2], yy = cy + y - 10;
    if (snow) pos.set([x, yy, z], i * 3);
    else pos.set([x, yy, z, x + wind * L, yy + L, z], i * 6);
  }
  obj.geometry.attributes.position.needsUpdate = true;
}

/**
 * À chaque image : temps qui passe (jour/nuit si daySpeed), vagues, gouttes, pluie, éclairs,
 * et reflets du ciel sur les objets (carte d'environnement), recalculés quand le ciel change.
 */
export function updateNature(world, dt, { camera = null, renderer = null, playing = false } = {}) {
  if (!world) return;
  world.waterTime = (world.waterTime || 0) + dt;
  for (const m of waters(world)) {
    const st = m.userData.water;
    st.uniforms.uTime.value = world.waterTime;
    st.ripples = st.ripples.filter(r => world.waterTime - r.t < 6);
  }
  if (world.drops) {
    const d = world.drops, pos = d.points.geometry.attributes.position.array;
    let alive = false;
    for (let i = 0; i < d.N; i++) {
      if (d.life[i] <= 0) continue;
      alive = true;
      d.life[i] -= dt; d.vel[i * 3 + 1] -= 9.81 * dt;
      pos[i * 3] += d.vel[i * 3] * dt; pos[i * 3 + 1] += d.vel[i * 3 + 1] * dt; pos[i * 3 + 2] += d.vel[i * 3 + 2] * dt;
      if (d.life[i] <= 0) pos[i * 3 + 1] = -9999;
    }
    if (alive) d.points.geometry.attributes.position.needsUpdate = true;
  }
  const N = world.nature;
  if (!N) return;
  const nat = N.nat, W = WEATHER[nat.weather] || WEATHER.clair;
  if (playing && +nat.daySpeed) N.clock = (N.clock + dt * (+nat.daySpeed) / 60) % 24; // daySpeed = heures par minute de jeu
  // Éclairs pendant l'orage
  if (nat.weather === 'orage' && playing) {
    N.nextFlash -= dt;
    if (N.nextFlash <= 0) { N.flash = 1; N.nextFlash = 3 + Math.random() * 9; }
  }
  N.flash = Math.max(0, N.flash - dt * 6);
  world.clouds.material.uniforms.uTime.value = world.waterTime;
  if (camera && world.skyRoot) { camera.getWorldPosition(world.skyRoot.position); world.skyRoot.updateMatrixWorld(true); }
  updateSky(world);
  updatePrecip(world.rain, camera, dt, W.rain || 1);
  updatePrecip(world.snow, camera, dt, 1);
  if (renderer) {
    renderer.toneMappingExposure = 0.42 + 0.18 * (N.dayK ?? 1);
    // Reflets : le ciel physique rendu en carte d'environnement, au plus deux fois par seconde
    const key = `${N.sun.x.toFixed(2)}|${N.sun.y.toFixed(2)}|${nat.weather}|${(N.dayK ?? 1).toFixed(2)}`;
    const now = performance.now();
    if (key !== N.envKey && now - N.envAt > 500) {
      N.envKey = key; N.envAt = now;
      if (!world.pmrem) world.pmrem = new THREE.PMREMGenerator(renderer);
      if (!world.envScene) {
        world.envScene = new THREE.Scene(); world.envSky = new Sky(); world.envSky.scale.setScalar(1000);
        world.envNight = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), world.night.material);
        world.envScene.add(world.envSky, world.envNight);
      }
      world.envNight.visible = world.night.visible;
      const a = world.envSky.material.uniforms, b = world.physSky.material.uniforms;
      for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG']) a[k].value = b[k].value;
      a.sunPosition.value.copy(b.sunPosition.value);
      const old = world.envRT;
      world.envRT = world.pmrem.fromScene(world.envScene, 0, 0.1, 2000);
      world.scene.environment = world.envRT.texture;
      world.scene.environmentIntensity = (0.3 + 0.7 * (N.dayK ?? 1)) * (1 - W.clouds * 0.65) * (0.4 + 0.6 * W.light);
      if (old) old.dispose();
    }
  }
}

export function setWeather(world, w) {
  if (!world.nature || !WEATHER[w]) return false;
  world.nature.nat.weather = w; updateSky(world);
  return true;
}
export function setTime(world, h) {
  if (!world.nature) return false;
  world.nature.clock = ((+h % 24) + 24) % 24; updateSky(world);
  return true;
}
export function timeOfDay(world) { return world.nature ? world.nature.clock : null; }
export function setWaveHeight(world, h, name = '') {
  for (const m of waters(world)) {
    if (name && m.name !== name) continue;
    m.userData.water.def.height = Math.max(0, +h || 0);
    setWaves(m, m.userData.water.factor);
  }
}
export function setWavesOn(world, on, name = '') {
  for (const m of waters(world)) {
    if (name && m.name !== name) continue;
    m.userData.water.def.waves = !!on;
    setWaves(m, m.userData.water.factor);
  }
}
