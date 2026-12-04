// MaxyStudio 2.0 - processus principal Electron
// Un projet est un vrai dossier sur le disque :
//   MonJeu/
//     project.maxycode      configuration (type 2d, 3d ou app, scène principale...) ; project.scratchcode avant la 2.1
//     scenes/Main.scene     objets de la scène (JSON)
//     scripts/*.sc          un script par objet, en MaxyCode
//     assets/               modèles 3D, images, sons importés
//     MAXYCODE.md           guide de syntaxe (utile aux assistants IA) ; SCRATCHCODE.md avant la 2.1
// Un projet entier peut aussi être échangé en un seul fichier .maxycode (archive zip ; .scratchcode avant la 2.1).

const { app, BrowserWindow, ipcMain, dialog, protocol, shell, Menu, safeStorage, nativeImage } = require('electron');

// Carte graphique puissante : sur les PC à deux cartes (NVIDIA RTX, AMD), on demande la carte dédiée plutôt que celle du processeur
app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const zlib = require('zlib');
const crypto = require('crypto');
const http = require('http');
const os = require('os');
const T = require('./templates');

// ---------- Zip (écriture et lecture, sans dépendance) ----------
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function createZipBuffer(entries) {
  const localParts = [], centralParts = [];
  let offset = 0;
  for (const [name, raw] of Object.entries(entries)) {
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const compressed = zlib.deflateRawSync(data);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26); nameBuf.copy(local, 30);
    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(8, 10); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42); nameBuf.copy(central, 46);
    localParts.push(local, compressed); centralParts.push(central);
    offset += local.length + compressed.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  const count = Object.keys(entries).length;
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(count, 8); eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralBuf.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function readZipBuffer(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Ce fichier n'est pas une archive .maxycode valide.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(local + 26), lxlen = buf.readUInt16LE(local + 28);
    const data = buf.slice(local + 30 + lnlen + lxlen, local + 30 + lnlen + lxlen + csize);
    if (!name.endsWith('/')) out[name] = method === 8 ? zlib.inflateRawSync(data) : data;
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

// ---------- Chemins et protocole app:// ----------
const ROOT = __dirname;
const ENGINE_DIR = path.join(ROOT, 'engine');
const UI_DIR = path.join(ROOT, 'renderer');
const MONACO_DIR = path.join(ROOT, 'node_modules', 'monaco-editor', 'min');
const PYODIDE_DIR = path.join(ROOT, 'node_modules', 'pyodide');
const THREE_DIR = path.join(ROOT, 'node_modules', 'three');
const openDirs = new Set();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream'
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
]);

const encDir = dir => Buffer.from(dir, 'utf8').toString('base64url');
const decDir = s => Buffer.from(s, 'base64url').toString('utf8');

// Toutes les pages partagent l'origine app://studio pour que l'éditeur puisse piloter le moteur.
// Bibliothèque d'assets intégrée (packs Kenney, licence CC0) : library/library.json + fichiers.
const LIB_DIR = path.join(ROOT, 'library');

function resolveAppPath(urlPath) {
  const p = decodeURIComponent(urlPath);
  if (p.startsWith('/library/')) return safeJoin(LIB_DIR, p.slice('/library/'.length));
  if (p.startsWith('/studio/')) return path.join(UI_DIR, p.slice('/studio/'.length));
  if (p.startsWith('/monaco/')) return path.join(MONACO_DIR, p.slice('/monaco/'.length));
  // Python 3 (Pyodide, WebAssembly) pour les scripts .py
  if (p.startsWith('/pyodide/')) return safeJoin(PYODIDE_DIR, p.slice('/pyodide/'.length));
  // Les modules « examples » de three.js sont copiés dans vendor/ : electron-builder exclut les dossiers examples de node_modules.
  if (p.startsWith('/three/examples/jsm/')) return path.join(ROOT, 'vendor', 'three-addons', p.slice('/three/examples/jsm/'.length));
  if (p.startsWith('/three/')) return path.join(THREE_DIR, p.slice('/three/'.length));
  // Plugins installés : /plugins/<id>/plugin.js (chaque plugin reste dans son propre dossier).
  if (p.startsWith('/plugins/')) {
    const [, , id, ...rest] = p.split('/');
    if (!PLUGIN_ID.test(id || '')) return null;
    return safeJoin(path.join(pluginsDir(), id), rest.join('/'));
  }
  if (p.startsWith('/project/')) {
    const [, , key, ...rest] = p.split('/');
    const dir = decDir(key);
    if (!openDirs.has(dir)) return null;
    return safeJoin(dir, rest.join('/'));
  }
  return path.join(ENGINE_DIR, p === '/' ? 'index.html' : p.slice(1));
}

function registerProtocol() {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    let file;
    try { file = resolveAppPath(url.pathname); } catch { file = null; }
    if (!file) return new Response('Not found', { status: 404 });
    try {
      const stat = await fsp.stat(file).catch(() => null);
      if (stat && stat.isDirectory()) file = path.join(file, 'index.html');
      const data = await fsp.readFile(file);
      return new Response(data, { headers: { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-cache' } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

// ---------- Projets récents ----------
const recentFile = () => path.join(app.getPath('userData'), 'recent-projects.json');
// ScratchCode Studio s'appelle maintenant MaxyStudio : son dossier de données change, on reprend la liste des projets récents.
async function migrateFromScratchCodeStudio() {
  const old = path.join(app.getPath('appData'), 'ScratchCode Studio', 'recent-projects.json');
  if (fs.existsSync(recentFile()) || !fs.existsSync(old)) return;
  await fsp.mkdir(path.dirname(recentFile()), { recursive: true });
  await fsp.copyFile(old, recentFile());
}

// ---------- Plugins ----------
// Un plugin est un dossier : plugin.json (id, name, version, author, description, main) et son fichier JavaScript.
// Installés dans <données de l'appli>/plugins/<id>. Le catalogue intégré est dans plugins-catalog/ (exemples fournis).
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{1,40}$/;
const pluginsDir = () => path.join(app.getPath('userData'), 'plugins');
const pluginsStateFile = () => path.join(app.getPath('userData'), 'plugins-state.json');
const CATALOG_DIR = path.join(ROOT, 'plugins-catalog');

function checkManifest(m) {
  if (!m || typeof m !== 'object') throw new Error('plugin.json est illisible.');
  if (!PLUGIN_ID.test(m.id || '')) throw new Error('« id » doit contenir seulement des minuscules, chiffres et tirets (2 à 41 caractères).');
  if (!m.name || String(m.name).length > 60) throw new Error('« name » est obligatoire (60 caractères au plus).');
  const main = m.main || 'plugin.js';
  if (!/^[\w.-]+(\/[\w.-]+)*\.m?js$/.test(main) || main.includes('..')) throw new Error('« main » doit désigner un fichier .js du plugin.');
  return { id: m.id, name: String(m.name), version: String(m.version || '1.0.0'), author: String(m.author || ''), description: String(m.description || '').slice(0, 300), main, icon: m.icon || 'plug' };
}
async function readManifest(dir) {
  return checkManifest(JSON.parse(await fsp.readFile(path.join(dir, 'plugin.json'), 'utf8')));
}
async function pluginsState() {
  try { return JSON.parse(await fsp.readFile(pluginsStateFile(), 'utf8')); } catch { return {}; }
}
async function listPlugins() {
  const state = await pluginsState();
  const out = [];
  for (const e of await fsp.readdir(pluginsDir(), { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue;
    try { const m = await readManifest(path.join(pluginsDir(), e.name)); out.push({ ...m, enabled: state[m.id] !== false }); } catch (err) { out.push({ id: e.name, name: e.name, broken: String(err.message || err), enabled: false }); }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
async function copyDir(from, to) {
  await fsp.mkdir(to, { recursive: true });
  for (const e of await fsp.readdir(from, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    if (e.isDirectory()) await copyDir(path.join(from, e.name), path.join(to, e.name));
    else await fsp.copyFile(path.join(from, e.name), path.join(to, e.name));
  }
}
async function installPluginDir(src) {
  const m = await readManifest(src);
  const dest = path.join(pluginsDir(), m.id);
  await fsp.rm(dest, { recursive: true, force: true });
  await copyDir(src, dest);
  return m;
}
async function installPluginArchive(file) {
  const files = readZipBuffer(await fsp.readFile(file));
  // L'archive peut contenir le plugin à la racine ou dans un seul dossier.
  const names = Object.keys(files);
  const manifestName = names.find(n => n === 'plugin.json') || names.find(n => /^[^/]+\/plugin\.json$/.test(n));
  if (!manifestName) throw new Error('Aucun plugin.json dans ce fichier.');
  const prefix = manifestName.slice(0, -'plugin.json'.length);
  const m = checkManifest(JSON.parse(files[manifestName].toString('utf8')));
  const dest = path.join(pluginsDir(), m.id);
  await fsp.rm(dest, { recursive: true, force: true });
  for (const [name, data] of Object.entries(files)) {
    if (!name.startsWith(prefix)) continue;
    const target = safeJoin(dest, name.slice(prefix.length));
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, data);
  }
  return m;
}
async function readRecent() {
  try { return JSON.parse(await fsp.readFile(recentFile(), 'utf8')); } catch { return []; }
}
async function addRecent(dir, name, type) {
  let list = (await readRecent()).filter(p => p.path !== dir);
  list.unshift({ path: dir, name, type, openedAt: Date.now() });
  list = list.slice(0, 16);
  await fsp.mkdir(path.dirname(recentFile()), { recursive: true });
  await fsp.writeFile(recentFile(), JSON.stringify(list, null, 2));
}

// ---------- Création, lecture et migration ----------
const safeName = n => String(n || 'MonProjet').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim() || 'MonProjet';

async function createProject({ parentDir, name, type, template }) {
  const safe = safeName(name);
  const dir = path.join(parentDir, safe);
  if (fs.existsSync(dir) && (await fsp.readdir(dir)).length) throw new Error(`Le dossier "${dir}" existe déjà et n'est pas vide.`);
  const tpl = T.build(type, template, safe);
  for (const [rel, content] of Object.entries(tpl.files)) {
    const full = path.join(dir, rel);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    await fsp.writeFile(full, content);
  }
  await fsp.mkdir(path.join(dir, 'assets'), { recursive: true });
  const config = {
    format: 'scratchcode', version: 2, engine: '1.2', name: safe, type: tpl.type, template: template || 'vide',
    mainScene: 'scenes/Main.scene', settings: { title: safe }, created: new Date().toISOString()
  };
  await fsp.writeFile(path.join(dir, CFG), JSON.stringify(config, null, 2));
  await fsp.writeFile(path.join(dir, 'MAXYCODE.md'), T.guide(tpl.type));
  return dir;
}

// Les projets 1.0 / 1.1 (stage.sc + sprites/*.sc + .sb3) deviennent des projets 2D avec une scène.
async function migrate(dir, config) {
  const scenePath = path.join(dir, config.mainScene || 'scenes/Main.scene');
  if (config.version >= 2 && fs.existsSync(scenePath)) {
    // Projets convertis par la 1.2.2 : leurs lutins n'avaient pas reçu de costume
    if (config.migratedFrom) {
      try {
        const scene = JSON.parse(await fsp.readFile(scenePath, 'utf8'));
        const bare = (scene.objects || []).filter(o => o.kind === 'sprite' && !(o.costumes || []).length);
        if (bare.length) {
          if (!fs.existsSync(path.join(dir, 'assets', 'Lutin.svg'))) {
            await fsp.mkdir(path.join(dir, 'assets'), { recursive: true });
            await fsp.writeFile(path.join(dir, 'assets', 'Lutin.svg'), T.SVG.lutin);
          }
          for (const o of bare) o.costumes = ['assets/Lutin.svg'];
          await fsp.writeFile(scenePath, JSON.stringify(scene, null, 2));
        }
      } catch { /* scène illisible : l'éditeur affichera l'erreur */ }
    }
    return config;
  }
  const spritesDir = path.join(dir, 'sprites');
  const names = fs.existsSync(spritesDir) ? (await fsp.readdir(spritesDir)).filter(f => f.endsWith('.sc')).map(f => f.slice(0, -3)) : [];
  const scene = T.legacyScene(names, fs.existsSync(path.join(dir, 'stage.sc')));
  await fsp.mkdir(path.join(dir, 'scenes'), { recursive: true });
  await fsp.mkdir(path.join(dir, 'assets'), { recursive: true });
  // Les anciens lutins n'avaient pas de costume enregistré : ils reçoivent le costume par défaut
  if (names.length) {
    if (!fs.existsSync(path.join(dir, 'assets', 'Lutin.svg'))) await fsp.writeFile(path.join(dir, 'assets', 'Lutin.svg'), T.SVG.lutin);
    for (const o of scene.objects) o.costumes = ['assets/Lutin.svg'];
  }
  await fsp.writeFile(path.join(dir, 'scenes', 'Main.scene'), JSON.stringify(scene, null, 2));
  const next = { format: 'scratchcode', version: 2, engine: '1.2', name: config.name || path.basename(dir), type: '2d', mainScene: 'scenes/Main.scene', settings: { title: config.title || config.name }, created: config.created || new Date().toISOString(), migratedFrom: config.version || 1 };
  await fsp.writeFile(path.join(dir, CFG), JSON.stringify(next, null, 2));
  return next;
}

// Format des projets : project.maxycode depuis MaxyStudio 2.1 (project.scratchcode avant).
const CFG = 'project.maxycode', OLD_CFG = 'project.scratchcode';
const isProjectDir = dir => fs.existsSync(path.join(dir, CFG)) || fs.existsSync(path.join(dir, OLD_CFG));
/** Chemin du fichier de configuration ; un ancien project.scratchcode est renommé en project.maxycode. */
async function configFile(dir) {
  const cfg = path.join(dir, CFG), old = path.join(dir, OLD_CFG);
  if (!fs.existsSync(cfg) && fs.existsSync(old)) await fsp.rename(old, cfg).catch(() => {});
  return fs.existsSync(cfg) ? cfg : old;
}

/**
 * Les scripts MaxyCode s'appellent maintenant .mc (avant : .sc). À l'ouverture, les .sc du projet sont renommés
 * et leurs références mises à jour : scripts des objets et de la scène (.scene, .prefab) et lignes import [...].
 */
async function migrateScriptsToMc(dir) {
  const files = [];
  const walk = async rel => {
    for (const e of await fsp.readdir(path.join(dir, rel), { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(r); else files.push(r);
    }
  };
  await walk('');
  const renames = new Map();
  for (const r of files) if (/\.sc$/i.test(r)) { const to = r.replace(/\.sc$/i, '.mc'); if (!files.includes(to)) renames.set(r, to); }
  if (!renames.size) return 0;
  for (const [from, to] of renames) await fsp.rename(path.join(dir, from), path.join(dir, to));
  const fix = v => (typeof v === 'string' ? (renames.get(v) || v) : Array.isArray(v) ? v.map(fix) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)])) : v);
  const after = files.map(r => renames.get(r) || r);
  for (const r of after) {
    const full = path.join(dir, r);
    if (/\.(scene|prefab)$/i.test(r)) {
      try {
        const txt = await fsp.readFile(full, 'utf8');
        const out = JSON.stringify(fix(JSON.parse(txt)), null, 2);
        if (out !== JSON.stringify(JSON.parse(txt), null, 2)) await fsp.writeFile(full, out);
      } catch { /* fichier illisible : laissé tel quel */ }
    } else if (/\.mc$/i.test(r)) {
      let txt = await fsp.readFile(full, 'utf8'), changed = false;
      for (const [from, to] of renames) if (txt.includes(from)) { txt = txt.split(from).join(to); changed = true; }
      if (changed) await fsp.writeFile(full, txt);
    }
  }
  return renames.size;
}

async function readProject(dir) {
  const cfgPath = await configFile(dir);
  if (!fs.existsSync(cfgPath)) throw new Error('Ce dossier ne contient pas de projet MaxyStudio (project.maxycode).');
  let config = JSON.parse(await fsp.readFile(cfgPath, 'utf8'));
  config = await migrate(dir, config);
  await migrateScriptsToMc(dir).catch(e => console.warn('migration .mc', e));
  openDirs.add(dir);
  return { dir, config, tree: await listTree(dir), assetBase: `app://studio/project/${encDir(dir)}/` };
}

async function listTree(dir, rel = '') {
  const out = [];
  const entries = await fsp.readdir(path.join(dir, rel), { withFileTypes: true });
  entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) out.push({ type: 'dir', path: r, name: e.name, children: await listTree(dir, r) });
    else {
      const st = await fsp.stat(path.join(dir, r)).catch(() => null);
      out.push({ type: 'file', path: r, name: e.name, size: st ? st.size : 0 });
    }
  }
  return out;
}

function safeJoin(dir, rel) {
  const full = path.resolve(dir, rel);
  if (full !== path.resolve(dir) && !full.startsWith(path.resolve(dir) + path.sep)) throw new Error('Chemin invalide');
  return full;
}

async function walkFiles(dir, rel = '', out = []) {
  for (const e of await fsp.readdir(path.join(dir, rel), { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) await walkFiles(dir, r, out); else out.push(r);
  }
  return out;
}

// ---------- Archive Scratch construite en mémoire pour le mode Jeu ----------
const EMPTY_SVG = '<svg version="1.1" width="2" height="2" viewBox="0 0 2 2" xmlns="http://www.w3.org/2000/svg"></svg>';
function imageSize(buf, ext) {
  try {
    if (ext === 'png') return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    if (ext === 'gif') return [buf.readUInt16LE(6), buf.readUInt16LE(8)];
    if (ext === 'jpg' || ext === 'jpeg') {
      let i = 2;
      while (i < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const m = buf[i + 1];
        if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
    if (ext === 'svg') {
      const s = buf.toString('utf8', 0, 4000);
      const vb = s.match(/viewBox\s*=\s*"\s*[-\d.]+[ ,]+[-\d.]+[ ,]+([\d.]+)[ ,]+([\d.]+)/);
      const w = s.match(/\swidth\s*=\s*"([\d.]+)/), h = s.match(/\sheight\s*=\s*"([\d.]+)/);
      if (w && h) return [+w[1], +h[1]];
      if (vb) return [+vb[1], +vb[2]];
    }
  } catch { /* taille inconnue */ }
  return [96, 96];
}
async function buildPlayArchive(dir, spec) {
  // project.json doit être le premier fichier de l'archive pour le lecteur de projets Scratch
  const files = { 'project.json': '' };
  const addAsset = async (rel, kind) => {
    let data, ext;
    if (rel) {
      try { data = await fsp.readFile(safeJoin(dir, rel)); ext = path.extname(rel).slice(1).toLowerCase(); } catch { data = null; }
    }
    if (!data) { data = Buffer.from(kind === 'sound' ? '' : EMPTY_SVG); ext = 'svg'; }
    if (ext === 'jpeg') ext = 'jpg';
    const md5 = crypto.createHash('md5').update(data).digest('hex');
    files[`${md5}.${ext}`] = data;
    return { md5, ext, data };
  };
  const costume = async (c) => {
    const a = await addAsset(c.rel, 'image');
    const [w, h] = imageSize(a.data, a.ext);
    return { name: c.name || 'costume', dataFormat: a.ext, assetId: a.md5, md5ext: `${a.md5}.${a.ext}`, bitmapResolution: 1, rotationCenterX: w / 2, rotationCenterY: h / 2 };
  };
  const sound = async (s) => {
    const a = await addAsset(s.rel, 'sound');
    return { name: s.name || 'son', dataFormat: a.ext === 'mp3' ? 'mp3' : 'wav', assetId: a.md5, md5ext: `${a.md5}.${a.ext}`, rate: 48000, sampleCount: 0 };
  };
  const stageCostumes = [];
  for (const c of (spec.stage && spec.stage.costumes && spec.stage.costumes.length ? spec.stage.costumes : [{ name: 'fond' }])) stageCostumes.push(await costume(c));
  const targets = [{
    isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {}, currentCostume: 0, costumes: stageCostumes,
    sounds: [], volume: 100, layerOrder: 0, tempo: 60, videoTransparency: 50, videoState: 'off', textToSpeechLanguage: null
  }];
  let layer = 1;
  for (const sp of spec.sprites || []) {
    const costumes = [];
    for (const c of (sp.costumes && sp.costumes.length ? sp.costumes : [{ name: 'vide' }])) costumes.push(await costume(c));
    const sounds = [];
    for (const s of sp.sounds || []) if (s.rel && fs.existsSync(safeJoin(dir, s.rel))) sounds.push(await sound(s));
    targets.push({
      isStage: false, name: sp.name, variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {}, currentCostume: 0, costumes, sounds,
      volume: 100, layerOrder: layer++, visible: sp.visible !== false, x: +sp.x || 0, y: +sp.y || 0, size: sp.size == null ? 100 : +sp.size,
      direction: sp.direction == null ? 90 : +sp.direction, draggable: !!sp.draggable, rotationStyle: sp.rotationStyle || 'all around'
    });
  }
  files['project.json'] = JSON.stringify({ targets, monitors: [], extensions: [], meta: { semver: '3.0.0', vm: '0.2.0', agent: 'MaxyStudio 2.0' } });
  return createZipBuffer(files).toString('base64');
}

// ---------- Fenêtres ----------
let hubWin = null;
const watchers = new Map();
const projectWins = new Map(); // id de fenêtre -> dossier du projet
let lastProjectWin = null;

function createHub() {
  if (hubWin && !hubWin.isDestroyed()) { hubWin.focus(); return; }
  hubWin = new BrowserWindow({
    width: 980, height: 660, minWidth: 800, minHeight: 540, title: 'MaxyStudio',
    backgroundColor: '#1e1f22', icon: path.join(ROOT, 'build', 'icon.png'),
    webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true }
  });
  hubWin.loadURL('app://studio/studio/hub.html');
  hubWin.on('closed', () => { hubWin = null; });
}

async function openProjectWindow(dir) {
  const project = await readProject(dir);
  await addRecent(dir, project.config.name, project.config.type);
  const win = new BrowserWindow({
    width: 1500, height: 920, minWidth: 1080, minHeight: 680, title: `${project.config.name} - MaxyStudio`,
    backgroundColor: '#1e1f22', icon: path.join(ROOT, 'build', 'icon.png'),
    webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true }
  });
  win.loadURL('app://studio/studio/studio.html?dir=' + encodeURIComponent(dir));
  projectWins.set(win.id, dir); lastProjectWin = win;
  win.on('focus', () => { lastProjectWin = win; });
  // Les changements faits par un autre outil (éditeur, assistant IA) sont envoyés à l'éditeur.
  let timer = null; const changed = new Set();
  try {
    const w = fs.watch(dir, { recursive: true }, (_evt, file) => {
      if (!file) return;
      changed.add(String(file).split(path.sep).join('/'));
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!win.isDestroyed()) win.webContents.send('project:changed', [...changed]);
        changed.clear();
      }, 150);
    });
    watchers.set(win.id, w);
  } catch (e) { console.warn('watch', e); }
  win.on('closed', () => { const w = watchers.get(win.id); if (w) w.close(); watchers.delete(win.id); projectWins.delete(win.id); if (lastProjectWin === win) lastProjectWin = null; });
  if (hubWin && !hubWin.isDestroyed()) hubWin.close();
}

async function importArchive(file, parentDir) {
  const entries = readZipBuffer(await fsp.readFile(file));
  const cfgName = Object.keys(entries).find(k => [CFG, OLD_CFG].some(c => k === c || k.endsWith('/' + c)));
  if (!cfgName) throw new Error("Cette archive ne contient pas de projet MaxyStudio (project.maxycode manquant).");
  const prefix = cfgName.slice(0, cfgName.lastIndexOf('project.'));
  let cfg = {};
  try { cfg = JSON.parse(entries[cfgName].toString('utf8')); } catch { /* nom par défaut */ }
  const base = safeName(cfg.name || path.basename(file, path.extname(file)));
  let dir = path.join(parentDir, base), i = 2;
  while (fs.existsSync(dir) && (await fsp.readdir(dir)).length) dir = path.join(parentDir, `${base} (${i++})`);
  for (const [name, data] of Object.entries(entries)) {
    if (!name.startsWith(prefix)) continue;
    const full = safeJoin(dir, name.slice(prefix.length));
    await fsp.mkdir(path.dirname(full), { recursive: true });
    await fsp.writeFile(full, data);
  }
  return dir;
}

async function openPathArg(p) {
  if (!p || !fs.existsSync(p)) return false;
  const st = await fsp.stat(p);
  if (st.isDirectory()) { await openProjectWindow(p); return true; }
  if ([CFG, OLD_CFG].includes(path.basename(p))) { await openProjectWindow(path.dirname(p)); return true; }
  if (/\.(maxycode|scratchcode)$/i.test(p)) {
    const dir = await importArchive(p, path.join(app.getPath('documents'), 'MaxyStudio Projects'));
    await openProjectWindow(dir);
    return true;
  }
  return false;
}

// ---------- IPC ----------
const defaultLocation = () => path.join(app.getPath('documents'), 'MaxyStudio Projects');
ipcMain.handle('recent:list', async () => (await readRecent()).filter(p => isProjectDir(p.path)));
ipcMain.handle('recent:remove', async (_e, dir) => {
  const list = (await readRecent()).filter(p => p.path !== dir);
  await fsp.writeFile(recentFile(), JSON.stringify(list, null, 2));
  return true;
});
ipcMain.handle('dialog:pickFolder', async (e, title) => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: title || 'Choisir un dossier', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('app:defaultLocation', () => defaultLocation());
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('project:create', async (_e, opts) => {
  await fsp.mkdir(opts.parentDir, { recursive: true });
  const dir = await createProject(opts);
  await openProjectWindow(dir);
  return dir;
});
ipcMain.handle('project:open', async (_e, dir) => { await openProjectWindow(dir); return true; });
ipcMain.handle('project:openAny', async (e) => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
    title: 'Ouvrir un projet MaxyStudio', properties: ['openFile'],
    filters: [{ name: 'Projet MaxyStudio (.maxycode)', extensions: ['maxycode', 'scratchcode'] }]
  });
  if (r.canceled || !r.filePaths[0]) return false;
  return openPathArg(r.filePaths[0]);
});
ipcMain.handle('project:read', (_e, dir) => readProject(dir));
ipcMain.handle('project:export', async (e, dir, name) => {
  const r = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), {
    title: 'Exporter le projet', defaultPath: path.join(app.getPath('documents'), `${safeName(name)}.maxycode`),
    filters: [{ name: 'Projet MaxyStudio (.maxycode)', extensions: ['maxycode'] }]
  });
  if (r.canceled || !r.filePath) return null;
  await fsp.writeFile(r.filePath, await projectArchive(dir));
  return r.filePath;
});
/** Le projet en archive .maxycode (zip). */
async function projectArchive(dir) {
  const entries = {};
  for (const rel of await walkFiles(dir)) {
    if (/\.sb3$/i.test(rel)) continue;
    entries[rel] = await fsp.readFile(path.join(dir, rel));
  }
  return createZipBuffer(entries);
}
ipcMain.handle('play:archive', (_e, dir, spec) => buildPlayArchive(dir, spec));

// ---------- Export du jeu en application (Windows .exe, macOS .app, Linux) ----------
// Le moteur Electron de MaxyStudio est réutilisé : le jeu tourne hors ligne, sans rien installer.
function copyTree(from, to) {
  // Copie fichier par fichier : marche aussi depuis l'archive app.asar de MaxyStudio
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyTree(a, b); else fs.writeFileSync(b, fs.readFileSync(a));
  }
}
async function exportGame(win, dir) {
  const cfg = JSON.parse(await fsp.readFile(path.join(dir, CFG), 'utf8'));
  const name = String(cfg.name || 'Jeu').trim() || 'Jeu';
  const safe = safeName(name) || 'Jeu';
  // MAXY_EXPORT_DIR : tests automatiques uniquement (pas de fenêtre de choix)
  const r = process.env.MAXY_EXPORT_DIR ? { canceled: false, filePaths: [process.env.MAXY_EXPORT_DIR] } : await dialog.showOpenDialog(win, { title: `Où créer le jeu « ${name} » ?`, defaultPath: app.getPath('desktop'), properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const plat = process.platform;
  const folder = path.join(r.filePaths[0], plat === 'darwin' ? `${safe} (macOS)` : plat === 'win32' ? `${safe} (Windows)` : `${safe} (Linux)`);
  if (fs.existsSync(folder)) await fsp.rm(folder, { recursive: true, force: true });
  const send = (text, pct) => { if (!win.isDestroyed()) win.webContents.send('export:progress', text, pct); };
  let appDir, launcher;
  send('Copie du moteur…', 5);
  if (plat === 'darwin') {
    const bundle = path.resolve(process.execPath, '..', '..', '..');
    const out = path.join(folder, `${safe}.app`);
    await fsp.mkdir(folder, { recursive: true });
    const prev = process.noAsar; process.noAsar = true;
    try { await fsp.cp(bundle, out, { recursive: true, verbatimSymlinks: true, filter: src => !/\/Contents\/Resources\/(app\.asar|app\.asar\.unpacked|default_app\.asar)$/.test(src) }); }
    finally { process.noAsar = prev; }
    const plist = path.join(out, 'Contents', 'Info.plist');
    if (fs.existsSync(plist)) {
      let p = await fsp.readFile(plist, 'utf8');
      p = p.replace(/(<key>CFBundle(?:Display)?Name<\/key>\s*<string>)[^<]*/g, `$1${name.replace(/[<&]/g, '')}`).replace(/(<key>CFBundleIdentifier<\/key>\s*<string>)[^<]*/, `$1com.maxygame.${safe.toLowerCase().replace(/[^a-z0-9]+/g, '')}`);
      await fsp.writeFile(plist, p);
    }
    appDir = path.join(out, 'Contents', 'Resources', 'app');
    launcher = out;
  } else {
    const exeDir = path.dirname(process.execPath);
    await fsp.mkdir(folder, { recursive: true });
    // Les .asar ne doivent pas être ouverts comme des dossiers pendant la copie ; resources/ (MaxyStudio lui-même) n'est pas copié
    const prev = process.noAsar; process.noAsar = true;
    try {
      for (const e of await fsp.readdir(exeDir, { withFileTypes: true })) {
        if (e.name === 'resources' || /^Uninstall/i.test(e.name)) continue;
        await fsp.cp(path.join(exeDir, e.name), path.join(folder, e.name), { recursive: true });
      }
    } finally { process.noAsar = prev; }
    const exe = path.basename(process.execPath);
    launcher = path.join(folder, plat === 'win32' ? `${safe}.exe` : safe);
    await fsp.rename(path.join(folder, exe), launcher);
    if (plat !== 'win32') await fsp.chmod(launcher, 0o755);
    appDir = path.join(folder, 'resources', 'app');
  }
  send('Copie du lecteur de jeu…', 55);
  const www = path.join(appDir, 'www');
  for (const d of ['assets', 'lib', 'icons']) copyTree(path.join(ROOT, 'engine', d), path.join(www, d));
  fs.writeFileSync(path.join(www, 'moteur.html'), fs.readFileSync(path.join(ROOT, 'engine', 'index.html')));
  fs.writeFileSync(path.join(www, 'favicon.svg'), fs.readFileSync(path.join(ROOT, 'engine', 'favicon.svg')));
  fs.mkdirSync(path.join(www, 'studio'), { recursive: true });
  // Tous les modules du moteur (sc3d-core importe sc3d-nature, maxyjs importe maxynet) : un oubli empêche le jeu de démarrer
  for (const f of ['sc3d-core.js', 'sc3d-nature.js', 'sc3d-ext.js', 'scui-ext.js', 'maxycode.js', 'maxyjs.js', 'maxypy.js', 'maxynet.js']) fs.writeFileSync(path.join(www, 'studio', f), fs.readFileSync(path.join(UI_DIR, f)));
  fs.mkdirSync(path.join(www, 'three', 'build'), { recursive: true });
  fs.writeFileSync(path.join(www, 'three', 'build', 'three.module.min.js'), fs.readFileSync(path.join(THREE_DIR, 'build', 'three.module.min.js')));
  copyTree(path.join(ROOT, 'vendor', 'three-addons'), path.join(www, 'three', 'examples', 'jsm'));
  // Scripts Python : Python 3 (Pyodide) est livré avec le jeu, seulement s'il en a besoin
  if ((await walkFiles(dir)).some(r => /\.py$/i.test(r))) {
    fs.mkdirSync(path.join(www, 'pyodide'), { recursive: true });
    for (const f of ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json']) fs.writeFileSync(path.join(www, 'pyodide', f), fs.readFileSync(path.join(PYODIDE_DIR, f)));
  }
  copyTree(path.join(ROOT, 'export', 'www'), www);
  send('Ajout de ton jeu…', 80);
  const entries = {};
  for (const rel of await walkFiles(dir)) {
    if (/\.sb3$/i.test(rel) || /^(types\/|jsconfig\.json$)/.test(rel)) continue;
    entries[rel] = await fsp.readFile(path.join(dir, rel));
  }
  fs.writeFileSync(path.join(www, 'game.maxycode'), createZipBuffer(entries));
  fs.writeFileSync(path.join(www, 'game.json'), JSON.stringify({ name, type: cfg.type, madeWith: `MaxyStudio ${app.getVersion()}` }, null, 2));
  fs.writeFileSync(path.join(appDir, 'main.js'), fs.readFileSync(path.join(ROOT, 'export', 'app-main.js')));
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: safe.toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'jeu', productName: name, version: '1.0.0', main: 'main.js', private: true }, null, 2));
  send('Terminé.', 100);
  return { folder, launcher };
}
ipcMain.handle('export:game', async (e, dir) => {
  if (!openDirs.has(dir)) throw new Error('Projet non ouvert.');
  return exportGame(BrowserWindow.fromWebContents(e.sender), dir);
});
ipcMain.handle('assets:import', async (e, dir, folder) => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
    title: 'Importer des assets', properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Tous les assets', extensions: ['glb', 'gltf', 'bin', 'obj', 'mtl', 'fbx', 'stl', 'ply', 'dae', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'mp3', 'wav', 'ogg', 'm4a', 'sc'] },
      { name: 'Modèles 3D', extensions: ['glb', 'gltf', 'bin', 'obj', 'mtl', 'fbx', 'stl', 'ply', 'dae'] },
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'] },
      { name: 'Sons', extensions: ['mp3', 'wav', 'ogg', 'm4a'] }
    ]
  });
  if (r.canceled) return [];
  return copyAssets(dir, folder, r.filePaths);
});
ipcMain.handle('assets:importPaths', (_e, dir, folder, paths) => copyAssets(dir, folder, paths));
async function copyAssets(dir, folder, paths) {
  const out = [];
  for (const src of paths) {
    if (!fs.existsSync(src) || (await fsp.stat(src)).isDirectory()) continue;
    const ext = path.extname(src);
    const base = path.basename(src, ext);
    let rel = `${folder || 'assets'}/${base}${ext}`, i = 2;
    while (fs.existsSync(safeJoin(dir, rel))) rel = `${folder || 'assets'}/${base} ${i++}${ext}`;
    await fsp.mkdir(path.dirname(safeJoin(dir, rel)), { recursive: true });
    await fsp.copyFile(src, safeJoin(dir, rel));
    out.push(rel);
  }
  return out;
}
ipcMain.handle('file:read', (_e, dir, rel) => fsp.readFile(safeJoin(dir, rel), 'utf8'));
ipcMain.handle('file:write', async (_e, dir, rel, content) => {
  const full = safeJoin(dir, rel);
  await fsp.mkdir(path.dirname(full), { recursive: true });
  await fsp.writeFile(full, content, 'utf8');
  return true;
});
// ---------- Bibliothèque d'assets ----------
let libIndex = null;
ipcMain.handle('library:index', async () => {
  if (!libIndex) libIndex = JSON.parse(await fsp.readFile(path.join(LIB_DIR, 'library.json'), 'utf8'));
  return libIndex;
});
/** Copie un élément de la bibliothèque dans le projet (assets/bibliotheque/...), avec ses textures et fichiers liés. Renvoie son chemin. */
ipcMain.handle('library:import', async (_e, dir, file) => {
  if (!openDirs.has(dir)) throw new Error('Projet non ouvert.');
  return require('./maxy-tools.js').importLibraryFile(LIB_DIR, dir, file);
});

ipcMain.handle('file:writeBinary', async (_e, dir, rel, base64) => {
  const full = safeJoin(dir, rel);
  await fsp.mkdir(path.dirname(full), { recursive: true });
  await fsp.writeFile(full, Buffer.from(base64, 'base64'));
  return full;
});
ipcMain.handle('file:mkdir', (_e, dir, rel) => fsp.mkdir(safeJoin(dir, rel), { recursive: true }));
ipcMain.handle('file:delete', (_e, dir, rel) => shell.trashItem(safeJoin(dir, rel)).catch(() => fsp.rm(safeJoin(dir, rel), { recursive: true, force: true })));
ipcMain.handle('file:rename', async (_e, dir, from, to) => {
  await fsp.mkdir(path.dirname(safeJoin(dir, to)), { recursive: true });
  return fsp.rename(safeJoin(dir, from), safeJoin(dir, to));
});
ipcMain.handle('shell:reveal', (_e, dir, rel) => rel ? shell.showItemInFolder(safeJoin(dir, rel)) : shell.openPath(dir));
ipcMain.handle('hub:show', () => createHub());

ipcMain.handle('plugins:list', () => listPlugins());
ipcMain.handle('plugins:catalog', async () => {
  const installed = new Map((await listPlugins()).map(p => [p.id, p.version]));
  const out = [];
  for (const e of await fsp.readdir(CATALOG_DIR, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue;
    try { const m = await readManifest(path.join(CATALOG_DIR, e.name)); out.push({ ...m, installed: installed.get(m.id) || null }); } catch { /* exemple invalide : ignoré */ }
  }
  return out;
});
ipcMain.handle('plugins:installCatalog', async (_e, id) => {
  if (!PLUGIN_ID.test(id || '')) throw new Error('Plugin inconnu.');
  return installPluginDir(path.join(CATALOG_DIR, id));
});
ipcMain.handle('plugins:installFrom', async (e, kind) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (kind === 'folder') {
    const r = await dialog.showOpenDialog(win, { title: 'Dossier du plugin (avec plugin.json)', properties: ['openDirectory'] });
    return r.canceled ? null : installPluginDir(r.filePaths[0]);
  }
  const r = await dialog.showOpenDialog(win, { title: 'Ajouter un plugin', properties: ['openFile'], filters: [{ name: 'Plugin MaxyStudio', extensions: ['maxyplugin', 'zip'] }] });
  return r.canceled ? null : installPluginArchive(r.filePaths[0]);
});
ipcMain.handle('plugins:remove', async (_e, id) => {
  if (!PLUGIN_ID.test(id || '')) throw new Error('Plugin inconnu.');
  await fsp.rm(path.join(pluginsDir(), id), { recursive: true, force: true });
});
ipcMain.handle('plugins:setEnabled', async (_e, id, on) => {
  const state = await pluginsState();
  state[id] = !!on;
  await fsp.mkdir(path.dirname(pluginsStateFile()), { recursive: true });
  await fsp.writeFile(pluginsStateFile(), JSON.stringify(state, null, 2));
});
ipcMain.handle('plugins:openFolder', async () => { await fsp.mkdir(pluginsDir(), { recursive: true }); return shell.openPath(pluginsDir()); });
ipcMain.handle('shell:openExternal', (_e, url) => /^https:\/\//.test(url) ? shell.openExternal(url) : null);


// ---------- Assistants IA (MCP) : Claude Desktop, Codex (ChatGPT), Antigravity (Gemini) ----------
// mcp-server.js est lancé par l'assistant ; il parle à MaxyStudio par ce pont local (127.0.0.1 + jeton aléatoire).
const bridgeFile = () => path.join(app.getPath('userData'), 'mcp-bridge.json');
const mcpWaits = new Map();
let mcpSeq = 0;
function activeProjectWin() {
  if (lastProjectWin && !lastProjectWin.isDestroyed()) return lastProjectWin;
  const id = [...projectWins.keys()].pop();
  return id ? BrowserWindow.fromId(id) : null;
}
function askRenderer(win, method, params, timeout = 25000) {
  return new Promise((resolve, reject) => {
    const id = ++mcpSeq;
    const t = setTimeout(() => { mcpWaits.delete(id); reject(new Error('MaxyStudio ne répond pas.')); }, timeout);
    mcpWaits.set(id, { resolve: v => { clearTimeout(t); resolve(v); }, reject: e => { clearTimeout(t); reject(e); } });
    win.webContents.send('mcp:req', id, method, params);
  });
}
ipcMain.handle('mcp:res', (_e, id, ok, value) => {
  const w = mcpWaits.get(id); if (!w) return;
  mcpWaits.delete(id);
  ok ? w.resolve(value) : w.reject(new Error(String(value)));
});
/** Actions dans une fenêtre de projet : lancer, arrêter, console, capture (serveur MCP). */
async function bridgeCall(win, method, params = {}) {
  if (method === 'screenshot') {
    const r = await askRenderer(win, 'viewRect', {});
    const img = await win.webContents.capturePage(r.rect);
    return { png: img.toPNG().toString('base64'), view: r.view };
  }
  if (!['play', 'stop', 'console'].includes(method)) throw new Error('Méthode inconnue.');
  return askRenderer(win, method, params);
}
function startBridge() {
  const token = crypto.randomBytes(24).toString('hex');
  const server = http.createServer((req, res) => {
    const reply = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method !== 'POST' || req.url !== '/mcp' || req.headers.origin) return reply(404, { error: 'introuvable' });
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      let msg;
      try { msg = JSON.parse(body); } catch { return reply(400, { error: 'JSON invalide' }); }
      if (!msg || typeof msg.token !== 'string' || msg.token.length !== token.length || !crypto.timingSafeEqual(Buffer.from(msg.token), Buffer.from(token))) return reply(403, { error: 'Jeton refusé.' });
      try {
        if (msg.method === 'status') {
          const win = activeProjectWin();
          return reply(200, { result: { active: win ? projectWins.get(win.id) || null : null, open: [...projectWins.values()], version: app.getVersion() } });
        }
        const win = activeProjectWin();
        if (!win) throw new Error("Aucun projet n'est ouvert dans MaxyStudio.");
        reply(200, { result: await bridgeCall(win, msg.method, msg.params || {}) });
      } catch (e) { reply(200, { error: e.message || String(e) }); }
    });
  });
  server.listen(0, '127.0.0.1', () => {
    const info = { port: server.address().port, token, recent: recentFile(), pid: process.pid };
    try { fs.writeFileSync(bridgeFile(), JSON.stringify(info), { mode: 0o600 }); } catch (e) { console.warn('bridge', e); }
  });
  app.on('will-quit', () => { try { const b = JSON.parse(fs.readFileSync(bridgeFile(), 'utf8')); if (b.pid === process.pid) fs.unlinkSync(bridgeFile()); } catch { /* déjà supprimé */ } });
}
// Commande que l'assistant lance : MaxyStudio lui-même en mode Node, avec mcp-server.js
function mcpCommand() {
  const script = path.join(ROOT, 'mcp-server.js');
  const args = app.isPackaged ? [script] : [script];
  return { command: process.execPath, args, env: { ELECTRON_RUN_AS_NODE: '1', MAXY_BRIDGE: bridgeFile() } };
}
// Commandes installées dans le PATH (claude, gemini)
function whichCmd(name) {
  const { spawnSync } = require('child_process');
  const r = process.platform === 'win32' ? spawnSync('where', [name], { encoding: 'utf8', windowsHide: true }) : spawnSync('which', [name], { encoding: 'utf8' });
  const lines = (r.stdout || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  return lines.find(l => /\.(cmd|exe)$/i.test(l)) || lines[0] || null;
}
function claudeAppInstalled() {
  if (process.platform === 'win32') {
    try { if (fs.readdirSync(path.join(process.env.LOCALAPPDATA || '', 'Packages')).some(n => /^Claude_/i.test(n))) return true; } catch { /* pas de paquets */ }
    return fs.existsSync(path.join(process.env.LOCALAPPDATA || '', 'AnthropicClaude'));
  }
  if (process.platform === 'darwin') return fs.existsSync('/Applications/Claude.app');
  return fs.existsSync(path.join(os.homedir(), '.config', 'Claude'));
}
function codexAppInstalled() {
  if (process.platform !== 'win32') return process.platform === 'darwin' && fs.existsSync('/Applications/Codex.app');
  try { return fs.readdirSync(path.join(process.env.LOCALAPPDATA || '', 'Packages')).some(n => /^OpenAI\.Codex_/i.test(n)); } catch { return false; }
}
/** Codex (application et CLI) : bloc [mcp_servers.maxystudio] dans ~/.codex/config.toml, le reste du fichier est gardé tel quel. */
function tomlSansMaxy(txt) {
  const out = []; let skip = false;
  for (const line of txt.split(/\r?\n/)) {
    const h = line.match(/^\s*\[([^\]]+)\]\s*(#.*)?$/);
    if (h) skip = /^mcp_servers\.("maxystudio"|maxystudio)(\.|$)/.test(h[1].trim());
    if (!skip) out.push(line);
  }
  return out.join('\n');
}
function editToml(file, cmd) {
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (old) fs.writeFileSync(file + '.avant-maxystudio.bak', old);
  let txt = tomlSansMaxy(old).replace(/\s*$/, '');
  if (cmd) {
    const q = v => JSON.stringify(String(v));
    txt += (txt ? '\n\n' : '') + '[mcp_servers.maxystudio]\ncommand = ' + q(cmd.command) + '\nargs = [' + cmd.args.map(q).join(', ') + ']\n';
    const env = Object.entries(cmd.env || {});
    if (env.length) txt += '\n[mcp_servers.maxystudio.env]\n' + env.map(([k, v]) => k + ' = ' + q(v)).join('\n') + '\n';
  } else txt += '\n';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, txt);
}
/** Assistants pris en charge, par famille. Claude Code (application et CLI) partagent ~/.claude.json. */
function aiTargets() {
  const home = os.homedir();
  const claudeCli = whichCmd('claude');
  const geminiCli = whichCmd('gemini');
  const codexCli = whichCmd('codex');
  const codexFile = path.join(home, '.codex', 'config.toml');
  const claudeFile = path.join(home, '.claude.json');
  return [
    { id: 'claude-code', group: 'Claude', label: 'Claude Code (application)', installed: claudeAppInstalled() || fs.existsSync(claudeFile), file: claudeFile, kind: 'claude', cli: claudeCli, note: 'Ouvre une nouvelle session Claude Code : les outils maxystudio y sont.' },
    { id: 'claude-cli', group: 'Claude', label: 'Claude Code CLI', installed: !!claudeCli, file: claudeFile, kind: 'claude', cli: claudeCli, note: 'Relance claude dans ton terminal : les outils maxystudio y sont (/mcp pour vérifier).' },
    { id: 'antigravity', group: 'Gemini', label: 'Antigravity', installed: fs.existsSync(path.join(home, '.gemini', 'antigravity')) || fs.existsSync(path.join(home, '.gemini', 'config')), file: path.join(home, '.gemini', 'config', 'mcp_config.json'), kind: 'json', note: 'Redémarre Antigravity pour voir les outils maxystudio.' },
    { id: 'gemini-cli', group: 'Gemini', label: 'Gemini CLI', installed: !!geminiCli, file: path.join(home, '.gemini', 'settings.json'), kind: 'json', note: 'Relance gemini dans ton terminal : les outils maxystudio y sont (/mcp pour vérifier).' },
    { id: 'codex-app', group: 'ChatGPT', label: 'Codex (application)', installed: codexAppInstalled() || fs.existsSync(path.join(home, '.codex')), file: codexFile, kind: 'toml', note: 'Ouvre une nouvelle conversation dans Codex : les outils maxystudio y sont.' },
    { id: 'codex-cli', group: 'ChatGPT', label: 'Codex CLI', installed: !!codexCli, file: codexFile, kind: 'toml', note: 'Relance codex dans ton terminal : les outils maxystudio y sont (/mcp pour vérifier).' }
  ];
}
function aiConnected(t) {
  if (!fs.existsSync(t.file)) return false;
  if (t.kind === 'toml') { try { return /^\s*\[mcp_servers\.("maxystudio"|maxystudio)\]/m.test(fs.readFileSync(t.file, 'utf8')); } catch { return false; } }
  try { return !!(JSON.parse(fs.readFileSync(t.file, 'utf8')).mcpServers || {}).maxystudio; } catch { return false; }
}
function editJson(file, fn) {
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  let cfg = {};
  if (old.trim()) { try { cfg = JSON.parse(old); } catch { throw new Error(`Ce fichier de configuration n'est pas un JSON valide, rien n'a été modifié : ${file}`); } }
  if (old) fs.writeFileSync(file + '.avant-maxystudio.bak', old);
  fn(cfg);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
}
/** Claude Code : par la commande officielle « claude mcp add » (portée utilisateur), sinon dans ~/.claude.json. */
function claudeCliRun(cli, args) {
  const { spawnSync } = require('child_process');
  const q = a => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
  const r = process.platform === 'win32' && /\.cmd$/i.test(cli)
    ? spawnSync(`"${cli}" ${args.map(q).join(' ')}`, { shell: true, encoding: 'utf8', windowsHide: true, timeout: 30000 })
    : spawnSync(cli, args, { encoding: 'utf8', timeout: 30000 });
  return r.status === 0;
}
function connectAi(id) {
  const t = aiTargets().find(x => x.id === id);
  if (!t) throw new Error('Assistant inconnu.');
  if (!t.installed) throw new Error(`${t.label} n'est pas installé sur cet ordinateur.`);
  const cmd = mcpCommand();
  if (t.kind === 'toml') { editToml(t.file, cmd); return { ok: true, label: t.label, file: t.file, note: t.note }; }
  if (t.kind === 'claude' && t.cli) {
    claudeCliRun(t.cli, ['mcp', 'remove', '-s', 'user', 'maxystudio']);
    const args = ['mcp', 'add', '-s', 'user', ...Object.entries(cmd.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), 'maxystudio', '--', cmd.command, ...cmd.args];
    if (claudeCliRun(t.cli, args) && aiConnected(t)) return { ok: true, label: t.label, file: t.file, note: t.note };
  }
  editJson(t.file, cfg => {
    cfg.mcpServers = cfg.mcpServers || {};
    cfg.mcpServers.maxystudio = t.kind === 'claude' ? { type: 'stdio', command: cmd.command, args: cmd.args, env: cmd.env } : { command: cmd.command, args: cmd.args, env: cmd.env };
  });
  return { ok: true, label: t.label, file: t.file, note: t.note };
}
function disconnectAi(id) {
  const t = aiTargets().find(x => x.id === id);
  if (!t || !fs.existsSync(t.file)) return { ok: true };
  if (t.kind === 'toml') { editToml(t.file, null); return { ok: true }; }
  if (t.kind === 'claude' && t.cli && claudeCliRun(t.cli, ['mcp', 'remove', '-s', 'user', 'maxystudio']) && !aiConnected(t)) return { ok: true };
  editJson(t.file, cfg => { if (cfg.mcpServers) delete cfg.mcpServers.maxystudio; });
  return { ok: true };
}
require('./maxy-publish.js')({ app, ipcMain, shell, safeStorage, BrowserWindow, nativeImage, buildArchive: projectArchive });
ipcMain.handle('ai:list', () => aiTargets().map(t => ({ id: t.id, group: t.group, label: t.label, installed: t.installed, connected: aiConnected(t), file: t.file })));
ipcMain.handle('ai:connect', (_e, id) => connectAi(id));
ipcMain.handle('ai:disconnect', (_e, id) => disconnectAi(id));
ipcMain.handle('ai:config', () => { const c = mcpCommand(); return JSON.stringify({ mcpServers: { maxystudio: c } }, null, 2); });

// ---------- Éditeurs de code externes (VS Code, VS Code Insiders, Visual Studio 2022) ----------
function findEditors() {
  const out = [];
  const add = (id, label, exe, kind) => { if (exe && fs.existsSync(exe) && !out.some(e => e.id === id)) out.push({ id, label, exe, kind }); };
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || '', pf = process.env.ProgramFiles || 'C:\Program Files', pf86 = process.env['ProgramFiles(x86)'] || 'C:\Program Files (x86)';
    for (const base of [path.join(local, 'Programs'), pf]) {
      add('code', 'VS Code', path.join(base, 'Microsoft VS Code', 'Code.exe'), 'code');
      add('insiders', 'VS Code Insiders', path.join(base, 'Microsoft VS Code Insiders', 'Code - Insiders.exe'), 'code');
    }
    for (const base of [pf, pf86]) for (const ed of ['Community', 'Professional', 'Enterprise', 'Preview']) {
      add('vs2022', 'Visual Studio 2022', path.join(base, 'Microsoft Visual Studio', '2022', ed, 'Common7', 'IDE', 'devenv.exe'), 'vs');
    }
  } else if (process.platform === 'darwin') {
    add('code', 'VS Code', '/Applications/Visual Studio Code.app', 'mac');
    add('insiders', 'VS Code Insiders', '/Applications/Visual Studio Code - Insiders.app', 'mac');
  } else {
    for (const p of ['/usr/bin/code', '/usr/share/code/bin/code', '/snap/bin/code', '/var/lib/flatpak/exports/bin/com.visualstudio.code']) add('code', 'VS Code', p, 'code');
    for (const p of ['/usr/bin/code-insiders', '/usr/share/code-insiders/bin/code-insiders', '/snap/bin/code-insiders']) add('insiders', 'VS Code Insiders', p, 'code');
  }
  return out;
}
ipcMain.handle('editors:list', () => findEditors().map(({ id, label }) => ({ id, label })));
ipcMain.handle('editors:open', (_e, id, dir, rel, line) => {
  const ed = findEditors().find(x => x.id === id);
  if (!ed) throw new Error('Éditeur introuvable.');
  if (!fs.existsSync(path.join(dir, CFG))) throw new Error('Projet introuvable.');
  const file = rel ? safeJoin(dir, rel) : null;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  let cmd = ed.exe, args;
  if (ed.kind === 'mac') { cmd = 'open'; args = ['-a', ed.exe, dir, ...(file ? [file] : [])]; }
  else if (ed.kind === 'vs') args = [dir];
  else args = [dir, ...(file ? ['-g', `${file}:${line || 1}`] : [])];
  const child = require('child_process').spawn(cmd, args, { detached: true, stdio: 'ignore', env, windowsHide: false });
  child.on('error', err => console.warn('editor', err));
  child.unref();
  return true;
});

app.whenReady().then(async () => {
  await migrateFromScratchCodeStudio().catch(() => {});
  registerProtocol();
  Menu.setApplicationMenu(null);
  startBridge();
  const arg = process.argv.slice(1).find(a => /\.(maxycode|scratchcode)$/i.test(a));
  if (!(arg && await openPathArg(arg).catch(() => false))) createHub();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createHub(); });
});
app.on('open-file', (e, p) => { e.preventDefault(); app.whenReady().then(() => openPathArg(p).catch(() => createHub())); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
