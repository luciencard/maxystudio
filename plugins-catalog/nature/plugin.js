// Nature : plugin fourni avec MaxyStudio (projets 3D).
// 1. Terrain réaliste : relief déformé, crêtes, puis érosion par la pluie (des milliers de gouttes creusent les vallées
//    et déposent le sable en bas). 2. Forêt : arbres de l'objet « Arbre », choisis selon l'altitude et la pente.

export function activate(api) {
  api.ui.addButton({ label: 'Terrain', icon: 'mountain', title: 'Nature : générer un terrain réaliste', onClick: () => terrainDialog() });
  api.ui.addButton({ label: 'Forêt', icon: 'tree', title: 'Nature : planter une forêt sur le terrain', onClick: () => forestDialog() });
  api.ui.addMenuItem({ label: 'Générer un terrain réaliste…', icon: 'mountain', onClick: () => terrainDialog() });
  api.ui.addMenuItem({ label: 'Planter une forêt…', icon: 'tree', onClick: () => forestDialog() });

  const field = (label, html) => `<label style="display:grid;grid-template-columns:170px 1fr;align-items:center;gap:8px;margin:6px 0;font-size:13px">${label}${html}</label>`;
  const read = (body, k) => { const el = body.querySelector(`[data-k="${k}"]`); return el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value; };
  const only3d = () => { if (api.project.type !== '3d') { api.ui.toast('Ce plugin marche dans les projets 3D.', true); return false; } return true; };

  async function terrainDialog() {
    if (!only3d()) return;
    const last = api.storage.get('terrain', { type: 'ile', size: 300, height: 40, seed: 7, erosion: 'forte', ocean: true, forest: true, trees: 160 });
    const sel = (k, v, opts) => `<select class="f" data-k="${k}">${opts.map(([a, b]) => `<option value="${a}"${a === v ? ' selected' : ''}>${b}</option>`).join('')}</select>`;
    const html = field('Paysage', sel('type', last.type, [['ile', 'Île avec plages'], ['montagnes', 'Montagnes'], ['collines', 'Collines'], ['vallee', 'Vallée et rivière'], ['desert', 'Désert de dunes']])) +
      field('Taille (m)', `<input class="f" data-k="size" type="number" min="60" max="2000" value="${last.size}">`) +
      field('Hauteur max (m)', `<input class="f" data-k="height" type="number" min="2" max="300" value="${last.height}">`) +
      field('Graine', `<input class="f" data-k="seed" type="number" min="1" max="99999" value="${last.seed}">`) +
      field('Érosion par la pluie', sel('erosion', last.erosion, [['aucune', 'Aucune'], ['douce', 'Douce'], ['forte', 'Forte']])) +
      field('Océan autour', `<input data-k="ocean" type="checkbox"${last.ocean ? ' checked' : ''}>`) +
      field('Planter une forêt', `<input data-k="forest" type="checkbox"${last.forest ? ' checked' : ''}>`) +
      field('Nombre d\'arbres', `<input class="f" data-k="trees" type="number" min="0" max="600" value="${last.trees}">`) +
      '<p style="font-size:12px;opacity:.75;margin:8px 0 0">Le calcul de l\'érosion prend quelques secondes. Ctrl+Z annule tout.</p>';
    let body = null;
    if (!(await api.ui.dialog('Terrain réaliste', html, { ok: 'Générer', onOpen: b => { body = b; } })) || !body) return;
    const o = {}; for (const k of Object.keys(last)) o[k] = read(body, k);
    o.size = clamp(o.size, 60, 2000); o.height = clamp(o.height, 2, 300); o.seed = Math.round(clamp(o.seed, 1, 99999)); o.trees = Math.round(clamp(o.trees, 0, 600));
    api.storage.set('terrain', o);
    api.ui.toast('Calcul du relief et de l\'érosion…');
    await new Promise(r => setTimeout(r, 30));
    const res = o.size > 600 ? 192 : 160, N = res + 1;
    const H = makeRelief(o, N);
    if (o.erosion !== 'aucune') erode(H, N, o.seed, o.erosion === 'forte' ? 90000 : 35000, o.size / res);
    const sea = o.type === 'ile' || o.ocean;
    const terrain = {
      preset: 'collines', seed: o.seed, size: o.size, res, height: o.height,
      colors: o.type === 'desert' ? { sand: '#d8b57a', grass: '#c9a467', rock: '#9b6f4c', snow: '#f2f4f7' } : { sand: '#d6c49a', grass: '#4f7f35', rock: '#7c766c', snow: '#f1f3f6' },
      levels: { sand: sea ? 1.1 : (o.type === 'desert' ? o.height : 0.4), snow: o.type === 'montagnes' ? o.height * 0.72 : o.height * 2 },
      data: encode(H)
    };
    const tid = uid();
    const objs = [base('terrain', 'Terrain réaliste', null, [0, 0, 0], { id: tid, terrain, collider: true })];
    if (sea) objs.push(base('water', 'Océan', null, [0, 0, 0], { collider: false, water: { size: Math.max(400, o.size * 2), horizon: true } }));
    if (o.forest && o.trees > 0 && o.type !== 'desert') objs.push(...forest({ terrain, position: [0, 0, 0], scale: [1, 1, 1] }, o.trees, o.seed, sea));
    await api.scene.update(scene => { scene.objects.push(...objs); });
    api.selection.set(tid);
    api.console.ok(`Terrain de ${o.size} m généré${objs.length > 2 ? ` avec ${objs.length - (sea ? 3 : 2)} arbres` : ''}. Active « Ciel réaliste » (Nature) pour le soleil, les nuages et les vagues sur la plage.`);
    api.ui.toast('Terrain généré.');
  }

  async function forestDialog() {
    if (!only3d()) return;
    const scene = api.scene.get();
    const sel = api.selection.get(), terrains = scene.objects.filter(x => x.kind === 'terrain');
    const t = terrains.find(x => x.id === sel) || terrains[0];
    if (!t) return api.ui.toast('Ajoute d\'abord un terrain (ou génère-en un avec ce plugin).', true);
    const last = api.storage.get('forest', { trees: 120, seed: 3 });
    const html = field('Terrain', `<b>${esc(t.name)}</b>`) +
      field('Nombre d\'arbres', `<input class="f" data-k="trees" type="number" min="1" max="600" value="${last.trees}">`) +
      field('Graine', `<input class="f" data-k="seed" type="number" min="1" max="99999" value="${last.seed}">`) +
      '<p style="font-size:12px;opacity:.75;margin:8px 0 0">Palmiers près des plages, chênes et bouleaux dans les plaines, pins et sapins en altitude. Pas d\'arbres sur les pentes raides ni dans l\'eau.</p>';
    let body = null;
    if (!(await api.ui.dialog('Planter une forêt', html, { ok: 'Planter', onOpen: b => { body = b; } })) || !body) return;
    const o = { trees: Math.round(clamp(read(body, 'trees'), 1, 600)), seed: Math.round(clamp(read(body, 'seed'), 1, 99999)) };
    api.storage.set('forest', o);
    const sea = scene.objects.some(x => x.kind === 'water');
    const objs = forest(t, o.trees, o.seed, sea);
    if (!objs.length) return api.ui.toast('Aucune place pour des arbres sur ce terrain.', true);
    await api.scene.update(sc => { sc.objects.push(...objs); });
    api.console.ok(`${objs.length - 1} arbres plantés sur « ${t.name} ». Ctrl+Z pour annuler.`);
    api.ui.toast('Forêt plantée.');
  }
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, Number.isFinite(v) ? v : a));
const uid = () => Math.random().toString(36).slice(2, 10);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function base(kind, name, parent, position, extra) {
  return Object.assign({ id: uid(), name, kind, parent, active: true, position, rotation: [0, 0, 0], scale: [1, 1, 1], script: '', collider: true, rigidbody: { enabled: false, gravity: 1, bounce: 0 } }, extra);
}
const rng = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// ---------- Relief
function noise2(seed) {
  const P = new Uint8Array(512), r = rng(seed * 31 + 7), p = [...Array(256).keys()];
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) P[i] = p[i & 255];
  const G = [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
  const f = t => t * t * t * (t * (t * 6 - 15) + 10);
  return (x, y) => {
    const X = Math.floor(x) & 255, Y = Math.floor(y) & 255, xf = x - Math.floor(x), yf = y - Math.floor(y), u = f(xf), v = f(yf);
    const g = (h, dx, dy) => { const q = G[h & 7]; return q[0] * dx + q[1] * dy; };
    const a = g(P[P[X] + Y], xf, yf), b = g(P[P[X + 1] + Y], xf - 1, yf), c = g(P[P[X] + Y + 1], xf, yf - 1), d = g(P[P[X + 1] + Y + 1], xf - 1, yf - 1);
    return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 0.7071 + 0.5;
  };
}
function makeRelief(o, N) {
  const n = noise2(o.seed), m = noise2(o.seed + 101), w = noise2(o.seed + 202);
  const fbm = (x, y, oct, fn = n) => { let s = 0, a = 0.5, f = 1, t = 0; for (let i = 0; i < oct; i++) { s += a * fn(x * f, y * f); t += a; a *= 0.5; f *= 2.03; } return s / t; };
  const ridge = (x, y, oct) => { let s = 0, a = 0.5, f = 1, t = 0, prev = 1; for (let i = 0; i < oct; i++) { let r = 1 - Math.abs(2 * m(x * f, y * f) - 1); r *= r; s += a * r * prev; prev = r; t += a; a *= 0.5; f *= 2.1; } return s / t; };
  const H = new Float32Array(N * N), sc = o.size / 300;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const u = i / (N - 1), v = j / (N - 1);
    // Déformation du domaine : formes moins régulières, comme de vrais reliefs
    const qx = u * 3 * sc + 1.7 * (w(u * 2 * sc, v * 2 * sc) - 0.5), qy = v * 3 * sc + 1.7 * (w(u * 2 * sc + 5.2, v * 2 * sc + 1.3) - 0.5);
    const d = Math.hypot(u - 0.5, v - 0.5) * 2;
    let h;
    switch (o.type) {
      case 'montagnes': h = Math.pow(ridge(qx * 0.8, qy * 0.8, 7), 1.4) * 0.85 + fbm(qx, qy, 5) * 0.25 - 0.12; break;
      case 'collines': h = Math.pow(fbm(qx * 0.7, qy * 0.7, 6), 1.6) * 1.1 + ridge(qx * 0.6, qy * 0.6, 4) * 0.12 - 0.08; break;
      case 'vallee': { const rv = Math.abs(v - 0.5 - 0.12 * Math.sin(u * 6.3 + fbm(u * 3, 0.5, 2) * 3)); h = Math.pow(ridge(qx * 0.7, qy * 0.7, 6), 1.3) * 0.7 * Math.min(1, rv * 3.2) + rv * 0.5 - 0.02 - (rv < 0.035 ? 0.04 : 0); break; }
      case 'desert': h = (Math.sin((u * 7 * sc + fbm(qx, qy, 3) * 2.4) * Math.PI) * 0.5 + 0.5) * 0.35 * fbm(qx * 0.5, qy * 0.5, 3) + fbm(qx * 0.6, qy * 0.6, 4) * 0.35; break;
      default: { // île : un massif au centre, plages qui descendent sous l'eau
        const mask = 1 - smooth(0.3, 0.92, d + (fbm(qx * 0.6, qy * 0.6, 4) - 0.5) * 0.55);
        h = (Math.pow(ridge(qx * 0.7, qy * 0.7, 6), 1.3) * 0.75 + fbm(qx, qy, 5) * 0.35) * mask * mask + mask * 0.08 - 0.07;
      }
    }
    H[j * N + i] = h * o.height;
  }
  if (o.ocean && o.type !== 'ile') for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { // bords qui plongent sous la mer
    const e = Math.min(i, j, N - 1 - i, N - 1 - j) / (N - 1);
    H[j * N + i] = H[j * N + i] * smooth(0.0, 0.12, e) - (1 - smooth(0.0, 0.12, e)) * 3 + (o.type === 'desert' ? 0 : 0.6) * smooth(0.0, 0.12, e);
  }
  return H;
}
function smooth(a, b, x) { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
// Érosion : chaque goutte coule vers le bas, arrache de la terre où elle va vite, la dépose où elle ralentit
function erode(H, N, seed, drops, cell) {
  const r = rng(seed * 13 + 5), inertia = 0.05, cap = 4, minSlope = 0.01, depo = 0.3, ero = 0.3, evap = 0.012, g = 4, R = 2;
  const brush = []; let wsum = 0;
  for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) { const d = Math.hypot(x, y); if (d <= R) { const w = 1 - d / R; brush.push([x, y, w]); wsum += w; } }
  for (const b of brush) b[2] /= wsum;
  const scale = 1 / cell; // les hauteurs sont en mètres, les pas en cases
  const grad = (x, y) => {
    const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, k = j * N + i;
    const a = H[k], b = H[k + 1], c = H[k + N], d = H[k + N + 1];
    return [((b - a) * (1 - v) + (d - c) * v) * scale, ((c - a) * (1 - u) + (d - b) * u) * scale, a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v];
  };
  for (let n = 0; n < drops; n++) {
    let x = 1 + r() * (N - 3), y = 1 + r() * (N - 3), dx = 0, dy = 0, sp = 1, wat = 1, sed = 0;
    for (let life = 0; life < 40; life++) {
      const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j;
      const [gx, gy, h0] = grad(x, y);
      dx = dx * inertia - gx * (1 - inertia); dy = dy * inertia - gy * (1 - inertia);
      const l = Math.hypot(dx, dy); if (l < 1e-6) break;
      dx /= l; dy /= l; x += dx; y += dy;
      if (x < 1 || y < 1 || x >= N - 2 || y >= N - 2) break;
      const dh = grad(x, y)[2] - h0;
      const c = Math.max(-dh * scale, minSlope) * sp * wat * cap * cell;
      const k = j * N + i;
      if (sed > c || dh > 0) {
        const amt = dh > 0 ? Math.min(dh, sed) : (sed - c) * depo;
        sed -= amt;
        H[k] += amt * (1 - u) * (1 - v); H[k + 1] += amt * u * (1 - v); H[k + N] += amt * (1 - u) * v; H[k + N + 1] += amt * u * v;
      } else {
        const amt = Math.min((c - sed) * ero, -dh);
        for (const [bx, by, w] of brush) { const q = (j + by) * N + (i + bx); if (q < 0 || q >= H.length) continue; const take = amt * w; H[q] -= take; sed += take; }
      }
      sp = Math.sqrt(Math.max(0, sp * sp + dh * scale * -g)); wat *= 1 - evap;
    }
  }
  // Un léger lissage : retire les petites aiguilles laissées par le calcul
  const T = H.slice();
  for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) { const k = j * N + i; H[k] = T[k] * 0.6 + (T[k - 1] + T[k + 1] + T[k - N] + T[k + N]) * 0.1; }
}
function encode(H) {
  const i16 = new Int16Array(H.length);
  for (let i = 0; i < H.length; i++) i16[i] = Math.max(-32768, Math.min(32767, Math.round(H[i] * 100)));
  const b = new Uint8Array(i16.buffer); let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
function decode(str) {
  const bin = atob(str), b = new Uint8Array(bin.length & ~1);
  for (let i = 0; i < b.length; i++) b[i] = bin.charCodeAt(i);
  const i16 = new Int16Array(b.buffer), out = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) out[i] = i16[i] / 100;
  return out;
}

// ---------- Forêt
function forest(tObj, count, seed, sea) {
  const t = tObj.terrain; if (!t || !t.data) return [];
  const H = decode(t.data), N = Math.round(Math.sqrt(H.length)), size = +t.size || 60;
  const sx = +(tObj.scale || [1])[0] || 1, sy = +(tObj.scale || [1, 1])[1] || 1, sz = +(tObj.scale || [1, 1, 1])[2] || 1, P = tObj.position || [0, 0, 0];
  const at = (u, v) => { const gx = u * (N - 1), gz = v * (N - 1), i = Math.min(N - 2, Math.floor(gx)), j = Math.min(N - 2, Math.floor(gz)), fx = gx - i, fz = gz - j;
    return (H[j * N + i] * (1 - fx) + H[j * N + i + 1] * fx) * (1 - fz) + (H[(j + 1) * N + i] * (1 - fx) + H[(j + 1) * N + i + 1] * fx) * fz; };
  let maxH = -1e9; for (const h of H) if (h > maxH) maxH = h;
  const r = rng(seed * 97 + 11), cellM = size / (N - 1), placed = [], minD = Math.max(2.2, size / Math.sqrt(count) * 0.42);
  const sandL = t.levels && t.levels.sand != null ? +t.levels.sand : 0.4, snowL = t.levels && t.levels.snow != null ? +t.levels.snow : 1e9;
  const groupId = uid(), out = [base('empty', 'Forêt', null, [0, 0, 0], { id: groupId, collider: false })];
  for (let tries = 0; tries < count * 40 && placed.length < count; tries++) {
    const u = 0.02 + r() * 0.96, v = 0.02 + r() * 0.96, h = at(u, v);
    const e = 1 / (N - 1), slope = Math.hypot(at(Math.min(1, u + e), v) - at(Math.max(0, u - e), v), at(u, Math.min(1, v + e)) - at(u, Math.max(0, v - e))) / (2 * cellM);
    if (slope > 0.7 || h > snowL - 1) continue;
    if (sea && h < 0.5) continue;
    const near = h < sandL + 1.2, alt = (h - sandL) / Math.max(1, maxH - sandL);
    // Bosquets : plus d'arbres là où un bruit lent est haut (clairières entre les deux)
    const clump = Math.sin(u * 13.1 + seed) * Math.sin(v * 11.7 + seed * 0.7);
    if (clump < -0.35 && r() < 0.7) continue;
    if (near && !sea) continue;
    if (near && sea && r() < 0.45) continue;
    const x = (u - 0.5) * size, z = (v - 0.5) * size;
    if (placed.some(([a, b]) => (a - x) ** 2 + (b - z) ** 2 < minD * minD)) continue;
    placed.push([x, z]);
    let species;
    if (near) species = 'palmier';
    else if (alt > 0.55) species = r() < 0.7 ? 'sapin' : 'pin';
    else if (alt > 0.3) species = ['pin', 'sapin', 'chene', 'bouleau'][Math.floor(r() * 4)];
    else species = r() < 0.62 ? 'chene' : 'bouleau';
    const hgt = { chene: 8 + r() * 6, bouleau: 9 + r() * 6, pin: 11 + r() * 8, sapin: 9 + r() * 10, palmier: 7 + r() * 5 }[species];
    out.push(base('tree', species[0].toUpperCase() + species.slice(1), groupId,
      [+(P[0] + x * sx).toFixed(2), +(P[1] + (h - 0.15) * sy).toFixed(2), +(P[2] + z * sz).toFixed(2)],
      { rotation: [0, Math.round(r() * 360), 0], tree: { species, seed: 1 + Math.floor(r() * 12), height: +hgt.toFixed(1) } }));
  }
  return out.length > 1 ? out : [];
}
