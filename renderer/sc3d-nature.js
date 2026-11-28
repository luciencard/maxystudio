// Nature réaliste de MaxyStudio : ciel physique (soleil, lune, étoiles, nuages), cycle jour/nuit, météo,
// et océan à vagues (vagues de Gerstner) qui fait flotter les objets et réagit aux impacts.
// Utilisé par l'éditeur (vue Scène) et par le moteur de jeu, pour que les deux montrent exactement la même chose.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

export const WEATHER_NAMES = { clair: 'Ciel clair', nuageux: 'Nuageux', pluie: 'Pluie', orage: 'Orage', brouillard: 'Brouillard', neige: 'Neige' };
// Réglages de chaque météo : trouble de l'air, couverture nuageuse, lumière, force des vagues, brouillard, précipitations
const WEATHER = {
  clair: { turbidity: 2.5, rayleigh: 1.2, clouds: 0.18, light: 1, waves: 1, fogNear: 0, fogFar: 0, rain: 0, snow: 0 },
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
    deep: '#06324f', shallow: '#1b8a8f', foam: true, opacity: 0.95, floating: true, splashes: true, reactive: true, horizon: true
  };
}
const SEGMENTS = { bas: 128, moyen: 224, eleve: 320 };

// ---------------------------------------------------------------- Vagues (mêmes calculs sur le processeur et la carte graphique)
const WAVE_SHAPE = [[1, 0, 0.5], [0.61, 28, 0.26], [0.38, -37, 0.15], [0.23, 62, 0.08], [0.14, -71, 0.045]];
/** Les 5 vagues d'un plan d'eau : direction, nombre d'onde, amplitude, raideur, vitesse. */
function waveSet(w, weatherFactor = 1) {
  if (!w.waves) return [];
  const H = Math.max(0, +w.height || 0) * weatherFactor, L = Math.max(2, +w.length || 36), base = ((+w.direction || 0) * Math.PI) / 180;
  return WAVE_SHAPE.map(([lf, deg, af]) => {
    const k = (2 * Math.PI) / (L * lf), a = base + (deg * Math.PI) / 180;
    const A = H * af, c = Math.sqrt(9.81 / k) * (+w.speed || 1);
    const Q = Math.min(1, (Math.max(0, Math.min(1, +w.choppiness || 0)) / Math.max(1e-4, k * A * WAVE_SHAPE.length)));
    return { dx: Math.sin(a), dz: Math.cos(a), k, A, Q, c };
  });
}
function displace(waves, x, z, t, out) {
  out.x = 0; out.y = 0; out.z = 0;
  for (const v of waves) {
    const f = v.k * (v.dx * x + v.dz * z - v.c * t), c = Math.cos(f);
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

const GLSL_WAVES = /* glsl */`
uniform float uTime;
uniform vec4 uWave[5];     // dx, dz, k, A
uniform vec2 uWaveQC[5];   // Q, c
uniform vec4 uRip[8];      // x, z, t0, force
varying float vCrest;
varying vec3 vWorldWater;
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
vec3 maxyWaves(vec2 p, out vec3 n) {
  vec3 d = vec3(0.0); n = vec3(0.0, 1.0, 0.0); float crest = 0.0, amp = 0.0;
  for (int i = 0; i < 5; i++) {
    vec4 w = uWave[i]; float Q = uWaveQC[i].x, c = uWaveQC[i].y;
    float f = w.z * (dot(w.xy, p) - c * uTime);
    float cf = cos(f), sf = sin(f);
    d.x += Q * w.w * w.x * cf; d.z += Q * w.w * w.y * cf; d.y += w.w * sf;
    n.x -= w.x * w.z * w.w * cf; n.z -= w.y * w.z * w.w * cf; n.y -= Q * w.z * w.w * sf;
    crest += w.w * sf; amp += w.w;
  }
  float r = maxyRipple(p);
  float e = 0.35;
  float rx = maxyRipple(p + vec2(e, 0.0)) - r, rz = maxyRipple(p + vec2(0.0, e)) - r;
  n = normalize(n + vec3(-rx / e, 0.0, -rz / e));
  d.y += r;
  vCrest = amp > 0.0 ? clamp(crest / amp, -1.0, 1.0) : 0.0;
  return d;
}`;

/** Le maillage d'un plan d'eau (objet « water »). */
export function buildWater(def) {
  const w = (def.water = Object.assign(defaultWater(), def.water || {}));
  const size = Math.max(10, Math.min(2000, +w.size || 300));
  const seg = SEGMENTS[w.detail] || SEGMENTS.moyen;
  const geo = new THREE.PlaneGeometry(size, size, seg, seg).rotateX(-Math.PI / 2);
  const uniforms = {
    uTime: { value: 0 },
    uWave: { value: Array.from({ length: 5 }, () => new THREE.Vector4()) },
    uWaveQC: { value: Array.from({ length: 5 }, () => new THREE.Vector2()) },
    uRip: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
    uShallow: { value: new THREE.Color(w.shallow) },
    uFoam: { value: w.foam ? 1 : 0 },
    uRain: { value: 0 }
  };
  const mat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(w.deep), roughness: 0.06, metalness: 0, ior: 1.333, specularIntensity: 1, envMapIntensity: 1,
    transparent: (+w.opacity || 1) < 1, opacity: +w.opacity || 1, side: THREE.FrontSide
  });
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = GLSL_WAVES + '\n' + sh.vertexShader
      .replace('#include <beginnormal_vertex>', `vec3 wp0 = (modelMatrix * vec4(position, 1.0)).xyz; vec3 waveN; vec3 waveD = maxyWaves(wp0.xz, waveN); vec3 objectNormal = waveN;`)
      .replace('#include <begin_vertex>', 'vec3 transformed = position + waveD; vWorldWater = wp0 + waveD;');
    sh.fragmentShader = `uniform vec3 uShallow; uniform float uFoam; uniform float uRain; uniform float uTime; varying float vCrest; varying vec3 vWorldWater;
float mxHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float mxNoise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mxHash(i), mxHash(i + vec2(1, 0)), u.x), mix(mxHash(i + vec2(0, 1)), mxHash(i + vec2(1, 1)), u.x), u.y); }
` + sh.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
  // Crêtes plus claires (la lumière traverse l'eau) et écume sur le haut des vagues
  float crest = smoothstep(0.15, 0.95, vCrest);
  diffuseColor.rgb = mix(diffuseColor.rgb, uShallow, crest * 0.55);
  float foamN = mxNoise(vWorldWater.xz * 0.9 + uTime * 0.25) * 0.6 + mxNoise(vWorldWater.xz * 3.1 - uTime * 0.4) * 0.4;
  float foam = uFoam * smoothstep(0.62, 0.98, vCrest + foamN * 0.35);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.96, 0.97), foam);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = clamp(roughnessFactor + foam * 0.55 + uRain * 0.12, 0.0, 1.0);`);
  };
  mat.customProgramCacheKey = () => 'maxy-water';
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.userData.water = { def: w, uniforms, waves: [], ripples: [], factor: 1 };
  mesh.renderOrder = 1;
  if (w.horizon) {
    // Horizon : un grand plan sans vagues autour de l'eau, pour une mer qui va jusqu'au bout du monde
    const far = new THREE.Mesh(new THREE.RingGeometry(size * 0.49, 1600, 64, 1).rotateX(-Math.PI / 2),
      new THREE.MeshPhysicalMaterial({ color: new THREE.Color(w.deep), roughness: 0.12, metalness: 0, ior: 1.333 }));
    far.position.y = -0.05;
    far.name = '__horizon';
    far.raycast = () => {};
    mesh.add(far);
  }
  setWaves(mesh, 1);
  return mesh;
}
function setWaves(mesh, factor) {
  const st = mesh.userData.water;
  st.factor = factor;
  st.waves = waveSet(st.def, factor);
  for (let i = 0; i < 5; i++) {
    const v = st.waves[i];
    st.uniforms.uWave.value[i].set(v ? v.dx : 0, v ? v.dz : 0, v ? v.k : 0, v ? v.A : 0);
    st.uniforms.uWaveQC.value[i].set(v ? v.Q : 0, v ? v.c : 0);
  }
}

const tmp = { x: 0, y: 0, z: 0 };
/** Hauteur de la surface de cette eau au point (x, z) du monde (en tenant compte du déplacement horizontal des vagues). */
function surfaceAt(mesh, x, z) {
  const st = mesh.userData.water, t = st.uniforms.uTime.value;
  const o = mesh.getWorldPosition(new THREE.Vector3());
  let px = x, pz = z;
  for (let i = 0; i < 4; i++) { displace(st.waves, px, pz, t, tmp); px = x - tmp.x; pz = z - tmp.z; }
  displace(st.waves, px, pz, t, tmp);
  return o.y + tmp.y + rippleHeight(st.ripples, x, z, t);
}
function inside(mesh, x, z) {
  const st = mesh.userData.water, o = mesh.getWorldPosition(new THREE.Vector3()), h = (+st.def.size || 300) / 2;
  return Math.abs(x - o.x) <= h && Math.abs(z - o.z) <= h;
}
function waters(world) {
  const out = [];
  world.scene.traverse(o => { if (o.userData.water && o.visible) out.push(o); });
  return out;
}
/** Eau sous le point (x, z) : { height, water } ou null. */
export function waterAt(world, x, z) {
  for (const m of waters(world)) if (inside(m, x, z)) return { height: surfaceAt(m, x, z), water: m };
  return null;
}

// ---------------------------------------------------------------- Éclaboussures (gouttes) et ronds dans l'eau
function dropsFor(world) {
  if (world.drops) return world.drops;
  const N = 600;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3).fill(-9999), 3));
  const p = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xe8f6ff, size: 0.18, transparent: true, opacity: 0.9, depthWrite: false }));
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

// ---------------------------------------------------------------- Ciel, soleil, lune, étoiles, nuages, pluie
function moonTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  const glow = g.createRadialGradient(128, 128, 40, 128, 128, 128);
  glow.addColorStop(0, 'rgba(220,230,255,0.35)'); glow.addColorStop(1, 'rgba(220,230,255,0)');
  g.fillStyle = glow; g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#e9ecf2'; g.beginPath(); g.arc(128, 128, 46, 0, Math.PI * 2); g.fill();
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 26; i++) {
    const a = rnd() * Math.PI * 2, r = rnd() * 38, s = 3 + rnd() * 9;
    g.fillStyle = `rgba(150,156,170,${0.25 + rnd() * 0.35})`;
    g.beginPath(); g.arc(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, s, 0, Math.PI * 2); g.fill();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function makeStars() {
  const N = 2600, pos = new Float32Array(N * 3);
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < N; i++) {
    const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - u * u);
    pos.set([Math.cos(a) * r * 1500, Math.abs(u) * 1500, Math.sin(a) * r * 1500], i * 3);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const p = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false }));
  p.name = '__stars'; p.renderOrder = -2; p.frustumCulled = false;
  return p;
}
function makeClouds() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, transparent: true, depthWrite: false, fog: false,
    uniforms: { uTime: { value: 0 }, uCover: { value: 0.3 }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uLight: { value: new THREE.Color(1, 1, 1) }, uDark: { value: 0.7 } },
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uTime; uniform float uCover; uniform vec3 uSun; uniform vec3 uLight; uniform float uDark; varying vec3 vD;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f); return mix(mix(h(i), h(i+vec2(1,0)), u.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), u.x), u.y); }
      float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 6; i++) { v += a * n(p); p = p * 2.03 + 3.1; a *= 0.5; } return v; }
      void main(){
        if (vD.y < 0.0) discard;
        vec2 uv = vD.xz / (vD.y + 0.12) * 1.4 + vec2(uTime * 0.006, uTime * 0.002);
        float f = fbm(uv);
        float d = smoothstep(1.0 - uCover, 1.0 - uCover + 0.35, f);
        float lit = clamp(0.55 + 0.45 * fbm(uv + uSun.xz * 0.12), 0.0, 1.0);
        vec3 col = mix(vec3(0.32, 0.34, 0.38) * uDark, uLight, lit * (1.0 - uCover * 0.55));
        // Par temps couvert, les nuages descendent jusqu'à l'horizon
        float fade = mix(smoothstep(0.0, 0.18, vD.y), 1.0, smoothstep(0.55, 0.95, uCover));
        gl_FragColor = vec4(col, d * fade * 0.97);
      }`
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1400, 48, 24), mat);
  m.name = '__clouds'; m.renderOrder = -1; m.frustumCulled = false;
  return m;
}
function makeRain(snow) {
  const N = snow ? 2600 : 5200;
  const g = new THREE.BufferGeometry();
  const pos = new Float32Array(N * (snow ? 3 : 6));
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const obj = snow
    ? new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 0.14, transparent: true, opacity: 0.9, depthWrite: false }))
    : new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xaebfd0, transparent: true, opacity: 0.45, depthWrite: false }));
  obj.frustumCulled = false; obj.name = snow ? '__snow' : '__rain';
  const seeds = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) seeds.set([Math.random() * 60 - 30, Math.random() * 40, Math.random() * 60 - 30], i * 3);
  obj.userData = { N, seeds, snow };
  return obj;
}

/** Applique les réglages « Nature » (appelé par applyEnvironment, à chaque changement de l'environnement). */
export function applyNature(world, env) {
  const nat = (env.nature = Object.assign(defaultNature(), env.nature || {}));
  const on = !!nat.realistic;
  if (world.sky) world.sky.visible = !on;
  if (!on) {
    for (const k of ['physSky', 'stars', 'moon', 'clouds', 'rain', 'snow']) if (world[k]) world[k].visible = false;
    world.nature = null;
    return;
  }
  if (!world.physSky) {
    world.physSky = new Sky(); world.physSky.scale.setScalar(1800); world.physSky.name = '__physSky';
    world.physSky.material.fog = false;
    world.stars = makeStars();
    world.moon = new THREE.Sprite(new THREE.SpriteMaterial({ map: moonTexture(), transparent: true, depthWrite: false, fog: false }));
    world.moon.scale.setScalar(160); world.moon.name = '__moon';
    world.clouds = makeClouds();
    world.rain = makeRain(false); world.snow = makeRain(true);
    world.scene.add(world.physSky, world.stars, world.moon, world.clouds, world.rain, world.snow);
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
  u.turbidity.value = W.turbidity; u.rayleigh.value = W.rayleigh; u.mieCoefficient.value = 0.005; u.mieDirectionalG.value = 0.82;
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
  world.stars.material.opacity = (1 - dayK) * (1 - W.clouds * 0.85);
  world.moon.visible = nat.moon !== false && moonDir.y > -0.05;
  world.moon.position.copy(moonDir).multiplyScalar(1300);
  world.moon.material.opacity = (1 - dayK * 0.85) * (1 - W.clouds * 0.7);
  world.clouds.visible = nat.clouds !== false;
  const cu = world.clouds.material.uniforms;
  cu.uCover.value = W.clouds; cu.uSun.value.copy(sun);
  cu.uLight.value.copy(warm).multiplyScalar(0.25 + 0.75 * dayK).lerp(new THREE.Color('#8a94a6'), W.clouds * 0.5);
  cu.uDark.value = 0.25 + 0.75 * dayK;
  // Brouillard de la météo (sauf si la scène a son propre brouillard)
  const envFog = world.env && world.env.fog && world.env.fog.enabled;
  if (!envFog) {
    if (W.fogFar > 0) {
      const fc = new THREE.Color('#9aa7b4').multiplyScalar(0.25 + 0.75 * dayK);
      if (!(world.scene.fog instanceof THREE.Fog)) world.scene.fog = new THREE.Fog(fc, W.fogNear, W.fogFar);
      world.scene.fog.color.copy(fc); world.scene.fog.near = W.fogNear; world.scene.fog.far = W.fogFar;
    } else world.scene.fog = null;
  }
  world.rain.visible = W.rain > 0; world.snow.visible = W.snow > 0;
  // Force des vagues selon la météo
  for (const m of waters(world)) if (m.userData.water.factor !== W.waves) setWaves(m, W.waves);
  for (const m of waters(world)) m.userData.water.uniforms.uRain.value = W.rain > 0 ? 1 : 0;
  N.dayK = dayK; N.sun = sun;
}

function updatePrecip(obj, cam, dt, speed) {
  if (!obj.visible) return;
  const { N, seeds, snow } = obj.userData;
  const pos = obj.geometry.attributes.position.array;
  const cx = cam ? cam.position.x : 0, cy = cam ? cam.position.y : 0, cz = cam ? cam.position.z : 0;
  for (let i = 0; i < N; i++) {
    let y = seeds[i * 3 + 1] - dt * (snow ? 2.2 : 26) * speed;
    if (y < -8) y += 40;
    seeds[i * 3 + 1] = y;
    const sx = snow ? Math.sin(y * 0.7 + i) * 0.6 : 0;
    const x = cx + seeds[i * 3] + sx, z = cz + seeds[i * 3 + 2], yy = cy + y - 10;
    if (snow) pos.set([x, yy, z], i * 3);
    else pos.set([x, yy, z, x + 0.05, yy + 0.9, z], i * 6);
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
  updateSky(world);
  updatePrecip(world.rain, camera, dt, W.rain || 1);
  updatePrecip(world.snow, camera, dt, 1);
  if (renderer) {
    renderer.toneMappingExposure = 0.42 + 0.18 * (N.dayK ?? 1);
    // Reflets : le ciel physique rendu en carte d'environnement, au plus deux fois par seconde
    const key = `${N.sun.x.toFixed(2)}|${N.sun.y.toFixed(2)}|${nat.weather}`;
    const now = performance.now();
    if (key !== N.envKey && now - N.envAt > 500) {
      N.envKey = key; N.envAt = now;
      if (!world.pmrem) world.pmrem = new THREE.PMREMGenerator(renderer);
      if (!world.envScene) { world.envScene = new THREE.Scene(); world.envSky = new Sky(); world.envSky.scale.setScalar(1000); world.envScene.add(world.envSky); }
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
