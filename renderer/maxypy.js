// Scripts Python de MaxyStudio : Python 3 complet (Pyodide, WebAssembly, hors ligne) dans le moteur.
// Le paquet « maxycode » est déjà installé : pas besoin de « pip install maxycode ».
//
//   from maxycode import Script, maxy
//
//   class Joueur(Script):
//       def start(self):
//           self.speed = 5
//       def update(self, dt):
//           self.move_forward(maxy.axis('vertical') * self.speed * dt)
//
// Les méthodes et propriétés de l'objet (x, y, rotate, move_forward…) s'écrivent en Python
// (snake_case) ou comme en JavaScript (camelCase).

export const MAXYCODE_PY = `"""maxycode : le moteur MaxyStudio en Python (déjà installé dans l'éditeur et dans les jeux exportés)."""
import js
from pyodide.ffi import to_js, JsProxy

__version__ = "1.0.0"
__all__ = ["Script", "maxy", "vars"]


def _camel(n):
    p = n.split("_")
    return p[0] + "".join(x[:1].upper() + x[1:] for x in p[1:])


def _py(v):
    if isinstance(v, JsProxy) and js.Array.isArray(v):
        return v.to_py()
    return v


def _js(v):
    return to_js(v, dict_converter=js.Object.fromEntries) if isinstance(v, (list, tuple, dict)) else v


class _Vars:
    """Variables de la Scène, partagées avec MaxyCode et JavaScript : vars["score"] += 1"""
    def __getitem__(self, k):
        return _py(js.Reflect.get(js.Maxy.vars, k))

    def __setitem__(self, k, v):
        js.Reflect.set(js.Maxy.vars, k, _js(v))

    def __contains__(self, k):
        return bool(js.Reflect.has(js.Maxy.vars, k))

    def get(self, k, default=None):
        return self[k] if k in self else default


vars = _Vars()


class _Maxy:
    """L'API globale du moteur (Maxy en JavaScript) : maxy.key("d"), maxy.axis("horizontal"), maxy.find("Porte")…"""
    vars = vars

    def __getattr__(self, k):
        for n in (k, _camel(k)):
            if js.Reflect.has(js.Maxy, n):
                return getattr(js.Maxy, n)
        raise AttributeError(f"maxy.{k} n'existe pas")


maxy = _Maxy()


def __getattr__(k):
    return getattr(maxy, k)


_SHARED = set()


class Script:
    """Classe de base d'un script Python attaché à un objet (ou à la Scène)."""

    def __getattr__(self, k):
        j = self.__dict__.get("_js")
        if j is None or k.startswith("__"):
            raise AttributeError(k)
        for n in (k, _camel(k)):
            if js.Reflect.has(j, n):
                return getattr(j, n)
        raise AttributeError(f"{type(self).__name__} : « {k} » n'existe pas (ni sur l'objet {j.name})")

    def __setattr__(self, k, v):
        j = self.__dict__.get("_js")
        if j is not None and k != "_js":
            for n in (k, _camel(k)):
                if n in _SHARED:
                    setattr(j, n, _js(v))
                    return
        object.__setattr__(self, k, v)


def _make(cls, j, shared):
    _SHARED.update(shared)
    o = cls.__new__(cls)
    o.__dict__["_js"] = j
    o.__init__()
    return o


def _find(ns):
    found = None
    for v in list(ns.values()):
        if isinstance(v, type) and issubclass(v, Script) and v is not Script and v.__module__ == ns.get("__name__"):
            found = v
    return found
`;

let PY = null;
let who = 'Python';

/** Charge Python (une seule fois par page) et installe le paquet maxycode. */
export function loadPython(print) {
  if (PY) return PY;
  PY = (async () => {
    const base = new URL('/pyodide/', location.href).href;
    const { loadPyodide } = await import(base + 'pyodide.mjs');
    const py = await loadPyodide({ indexURL: base });
    py.setStdout({ batched: s => print(s, 'log', who) });
    py.setStderr({ batched: s => print(s, 'warn', who) });
    const site = py.runPython('import site; site.getsitepackages()[0]');
    py.FS.mkdirTree(site + '/maxycode');
    py.FS.writeFile(site + '/maxycode/__init__.py', MAXYCODE_PY);
    py.FS.mkdirTree(site + '/maxycode-1.0.0.dist-info');
    py.FS.writeFile(site + '/maxycode-1.0.0.dist-info/METADATA', 'Metadata-Version: 2.1\nName: maxycode\nVersion: 1.0.0\nSummary: Le moteur MaxyStudio en Python\n');
    py.FS.writeFile(site + '/maxycode-1.0.0.dist-info/INSTALLER', 'maxystudio\n');
    py.FS.writeFile(site + '/maxycode-1.0.0.dist-info/RECORD', '');
    py.runPython('import importlib; importlib.invalidate_caches(); import maxycode');
    return py;
  })();
  PY.catch(() => { PY = null; });
  return PY;
}

/** Message d'erreur Python lisible : « ligne 12 : NameError: name 'x' is not defined ». */
export function pyMessage(e, rel) {
  const s = String(e && e.message || e);
  const lines = s.trim().split('\n');
  const last = lines[lines.length - 1];
  const esc = rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const all = [...s.matchAll(new RegExp(`File "${esc}", line (\\d+)`, 'g'))];
  return (all.length ? `ligne ${all[all.length - 1][1]} : ` : '') + last;
}

/**
 * Crée l'instance d'un script Python : renvoie un objet JavaScript (start, update, onMessage, onClick)
 * relié à la classe Python, ou lève une erreur lisible.
 */
export async function pythonScript({ src, rel, name, base, print, makeBase, sharedProps }) {
  const py = await loadPython(print);
  who = name;
  const mod = 'maxy_' + rel.replace(/\.py$/i, '').replace(/[^A-Za-z0-9_]/g, '_');
  const ns = py.toPy({ __name__: mod, __file__: rel });
  try {
    py.runPython(src, { globals: ns, filename: rel });
  } catch (e) { ns.destroy(); throw new Error(pyMessage(e, rel)); }
  const mc = py.pyimport('maxycode');
  const cls = mc._find(ns);
  if (!cls) { ns.destroy(); throw new Error('le script doit définir une classe qui hérite de Script (from maxycode import Script).'); }
  const j = makeBase();
  let inst;
  try { inst = mc._make(cls, j, py.toPy(sharedProps)); } catch (e) { throw new Error(pyMessage(e, rel)); }
  const has = n => py.runPython(`lambda o, n: callable(getattr(type(o), n, None))`)(inst, n);
  const wrap = (js, ...names) => {
    const n = names.find(has);
    if (!n) return;
    const f = inst[n];
    j[js] = (...a) => {
      who = name;
      try { return f(...a); } catch (e) { const err = new Error(pyMessage(e, rel)); err.py = true; throw err; }
    };
  };
  wrap('start', 'start');
  wrap('update', 'update');
  wrap('onMessage', 'on_message', 'onMessage');
  wrap('onClick', 'on_click', 'onClick');
  j.__py = inst;
  return j;
}
