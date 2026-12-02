/* ============================================================================
 * cad-core.js
 * Tarayicida (ve Node'da test icin) calisan, dis kutuphanesiz DXF araclari:
 *   - DXF okuma / yazma (ASCII, R2000 ve uzeri)
 *   - HGM mahal blok attribute okuma (HGM_Mahal_Excel.lsp karsiligi)
 *   - Birden fazla DXF'i soldan saga birlestirme (Blok_Birlestir.lsp karsiligi)
 *   - XLSX (Excel) ve CSV uretimi
 * ==========================================================================*/
(function (global) {
  'use strict';

  // ==========================================================================
  // 1. Metin kodlama
  // ==========================================================================
  function bytesToLatin1(b) {
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, b.subarray(i, Math.min(i + 0x8000, b.length)));
    }
    return s;
  }

  function codepageToEncoding(cp) {
    const m = /(\d{3,4})/.exec(cp || '');
    if (!m) return 'windows-1252';
    const n = +m[1];
    if (n === 874) return 'windows-874';
    if (n >= 1250 && n <= 1258) return 'windows-' + n;
    if (n === 932) return 'shift_jis';
    if (n === 936) return 'gbk';
    if (n === 949) return 'euc-kr';
    if (n === 950) return 'big5';
    return 'windows-1252';
  }

  /** DXF baytlarini metne cevirir. R2007+ (AC1021+) UTF-8, oncesi $DWGCODEPAGE. */
  function decodeDxfBytes(bytes) {
    if (bytes.length >= 18 && bytesToLatin1(bytes.subarray(0, 18)) === 'AutoCAD Binary DXF') {
      throw new Error('Binary DXF desteklenmiyor. Dosyayı ASCII DXF olarak kaydedin.');
    }
    const head = bytesToLatin1(bytes.subarray(0, Math.min(bytes.length, 131072)));
    const mv = /\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*(AC\d{4})/.exec(head);
    const version = mv ? mv[1] : 'AC1009';
    let encoding = 'utf-8';
    if (version < 'AC1021') {
      const mc = /\$DWGCODEPAGE\s*\r?\n\s*3\s*\r?\n\s*([^\r\n]+)/.exec(head);
      encoding = codepageToEncoding(mc ? mc[1].trim() : 'ANSI_1252');
    }
    let text;
    try {
      text = new TextDecoder(encoding).decode(bytes);
    } catch (e) {
      text = new TextDecoder('windows-1252').decode(bytes);
      encoding = 'windows-1252';
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return { text, version, encoding };
  }

  /** DXF metin kacislarini (\U+XXXX, \M+nXXXX) cozer. */
  function decodeDxfString(s) {
    if (s == null) return '';
    return s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
  }

  // ==========================================================================
  // 2. DXF okuma
  // ==========================================================================
  function parseTags(text) {
    const lines = text.split(/\r\n|\n|\r/);
    const tags = [];
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const cs = lines[i].trim();
      if (cs === '' && i + 2 >= lines.length) break;
      const c = parseInt(cs, 10);
      if (isNaN(c)) throw new Error('Geçersiz DXF yapısı (satır ' + (i + 1) + ').');
      tags.push([c, lines[i + 1]]);
    }
    return tags;
  }

  function toItems(tags) {
    const items = [];
    let cur = null;
    for (const t of tags) {
      if (t[0] === 0) {
        cur = { type: t[1].trim(), tags: [t] };
        items.push(cur);
      } else if (cur) {
        cur.tags.push(t);
      }
    }
    return items;
  }

  function parseDxf(text) {
    const tags = parseTags(text);
    const sections = [];
    let i = 0;
    while (i < tags.length) {
      const t = tags[i];
      if (t[0] === 0 && t[1].trim() === 'SECTION' && tags[i + 1] && tags[i + 1][0] === 2) {
        const name = tags[i + 1][1].trim().toUpperCase();
        i += 2;
        const body = [];
        while (i < tags.length && !(tags[i][0] === 0 && tags[i][1].trim() === 'ENDSEC')) {
          body.push(tags[i]);
          i++;
        }
        i++;
        sections.push({ name, body });
      } else if (t[0] === 0 && t[1].trim() === 'EOF') {
        break;
      } else {
        i++;
      }
    }
    const doc = {
      header: [], classes: [], tables: [], blocks: [], entities: [], objects: [],
      extraSections: [], version: 'AC1009'
    };
    for (const s of sections) {
      switch (s.name) {
        case 'HEADER': doc.header = s.body; break;
        case 'CLASSES': doc.classes = toItems(s.body); break;
        case 'TABLES': doc.tables = groupTables(toItems(s.body)); break;
        case 'BLOCKS': doc.blocks = groupBlocks(toItems(s.body)); break;
        case 'ENTITIES': doc.entities = toItems(s.body); break;
        case 'OBJECTS': doc.objects = toItems(s.body); break;
        case 'THUMBNAILIMAGE': break;
        default: doc.extraSections.push(s);
      }
    }
    const v = headerVar(doc, '$ACADVER');
    if (v) doc.version = v.trim();
    return doc;
  }

  function groupTables(items) {
    const tables = [];
    let t = null;
    for (const it of items) {
      if (it.type === 'TABLE') {
        t = { name: (getStr(it, 2) || '').toUpperCase(), head: it, records: [], end: null };
        tables.push(t);
      } else if (it.type === 'ENDTAB') {
        if (t) t.end = it;
        t = null;
      } else if (t) {
        t.records.push(it);
      }
    }
    return tables;
  }

  function groupBlocks(items) {
    const blocks = [];
    let b = null;
    for (const it of items) {
      if (it.type === 'BLOCK') {
        b = { block: it, ents: [], end: null };
        blocks.push(b);
      } else if (it.type === 'ENDBLK') {
        if (b) b.end = it;
        b = null;
      } else if (b) {
        b.ents.push(it);
      }
    }
    return blocks;
  }

  // ---- tag yardimcilari ----------------------------------------------------
  function tagIndex(it, code, from) {
    const t = it.tags;
    for (let i = from || 0; i < t.length; i++) if (t[i][0] === code) return i;
    return -1;
  }
  function xdataStart(it) {
    const t = it.tags;
    for (let i = 1; i < t.length; i++) if (t[i][0] >= 1000) return i;
    return t.length;
  }
  function getVal(it, code) {
    const i = tagIndex(it, code);
    return i < 0 ? null : it.tags[i][1];
  }
  function getStr(it, code) {
    const v = getVal(it, code);
    return v == null ? null : v.trim();
  }
  function getNum(it, code, def) {
    const v = getVal(it, code);
    if (v == null) return def;
    const n = parseFloat(v);
    return isNaN(n) ? def : n;
  }
  function handleCode(it) { return it.type === 'DIMSTYLE' ? 105 : 5; }
  function getHandle(it) {
    const i = tagIndex(it, handleCode(it));
    return i < 0 ? null : it.tags[i][1].trim().toUpperCase();
  }
  /** Sahip (owner) handle: 102 gruplari disindaki ilk 330. */
  function getOwner(it) {
    const t = it.tags, xe = xdataStart(it);
    let depth = 0;
    for (let i = 1; i < xe; i++) {
      const c = t[i][0];
      if (c === 102) {
        const v = t[i][1].trim();
        if (v.charAt(0) === '{') depth++;
        else if (v === '}') depth = Math.max(0, depth - 1);
        continue;
      }
      if (depth === 0 && c === 330) return t[i][1].trim().toUpperCase();
    }
    return null;
  }
  function ownerIndex(it) {
    const t = it.tags, xe = xdataStart(it);
    let depth = 0;
    for (let i = 1; i < xe; i++) {
      const c = t[i][0];
      if (c === 102) {
        const v = t[i][1].trim();
        if (v.charAt(0) === '{') depth++;
        else if (v === '}') depth = Math.max(0, depth - 1);
        continue;
      }
      if (depth === 0 && c === 330) return i;
    }
    return -1;
  }
  function isPtrCode(c) {
    return (c >= 320 && c <= 369) || (c >= 390 && c <= 399) || c === 480 || c === 481 || c === 1005;
  }
  function headerVarIndex(doc, name) {
    const h = doc.header;
    for (let i = 0; i < h.length; i++) {
      if (h[i][0] === 9 && h[i][1].trim() === name) return i;
    }
    return -1;
  }
  function headerVar(doc, name) {
    const i = headerVarIndex(doc, name);
    return i >= 0 && doc.header[i + 1] ? doc.header[i + 1][1] : null;
  }
  /** INSERT+ATTRIB..SEQEND ve POLYLINE+VERTEX..SEQEND gruplarini olusturur. */
  function groupEntities(items) {
    const groups = [];
    let i = 0;
    while (i < items.length) {
      const it = items[i];
      const g = [it];
      i++;
      if (it.type === 'INSERT' || it.type === 'POLYLINE') {
        while (i < items.length && (items[i].type === 'ATTRIB' || items[i].type === 'VERTEX' || items[i].type === 'SEQEND')) {
          g.push(items[i]);
          i++;
          if (g[g.length - 1].type === 'SEQEND') break;
        }
      }
      groups.push(g);
    }
    return groups;
  }

  // ==========================================================================
  // 3. DXF yazma
  // ==========================================================================
  function fmtNum(v) {
    if (!isFinite(v)) return '0.0';
    if (Math.abs(v) < 1e-12) return '0.0';
    let s = String(parseFloat(v.toPrecision(15)));
    if (/e/i.test(s)) {
      s = v.toExponential(14).toUpperCase().replace(/(\.\d*?)0+E/, '$1E').replace('.E', '.0E');
    } else if (s.indexOf('.') < 0) {
      s += '.0';
    }
    return s;
  }
  function fmtCode(c) {
    const s = String(c);
    return s.length >= 3 ? s : ('   ' + s).slice(-3);
  }
  function asciiEscape(s) {
    let out = '';
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      if (cp < 128) out += ch;
      else if (cp <= 0xffff) out += '\\U+' + cp.toString(16).toUpperCase().padStart(4, '0');
      else out += '?';
    }
    return out;
  }
  function writeDxf(doc) {
    const out = [];
    const push = (c, v) => { out.push(fmtCode(c)); out.push(v); };
    const pushItems = (items) => { for (const it of items) for (const t of it.tags) push(t[0], t[1]); };
    const sect = (name, fn) => { push(0, 'SECTION'); push(2, name); fn(); push(0, 'ENDSEC'); };
    sect('HEADER', () => { for (const t of doc.header) push(t[0], t[1]); });
    sect('CLASSES', () => pushItems(doc.classes));
    sect('TABLES', () => {
      for (const t of doc.tables) {
        pushItems([t.head]);
        pushItems(t.records);
        push(0, 'ENDTAB');
      }
    });
    sect('BLOCKS', () => {
      for (const b of doc.blocks) {
        pushItems([b.block]);
        pushItems(b.ents);
        if (b.end) pushItems([b.end]);
      }
    });
    sect('ENTITIES', () => pushItems(doc.entities));
    sect('OBJECTS', () => pushItems(doc.objects));
    for (const s of doc.extraSections) sect(s.name, () => { for (const t of s.body) push(t[0], t[1]); });
    push(0, 'EOF');
    let text = out.join('\r\n') + '\r\n';
    if (doc.version < 'AC1021') text = asciiEscape(text);
    return text;
  }

  // ==========================================================================
  // 4. Geometri
  // ==========================================================================
  const V = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
  };
  function arbitraryAxis(N) {
    const n = V.norm(N);
    let ax = (Math.abs(n[0]) < 1 / 64 && Math.abs(n[1]) < 1 / 64) ? V.cross([0, 1, 0], n) : V.cross([0, 0, 1], n);
    ax = V.norm(ax);
    const ay = V.norm(V.cross(n, ax));
    return [ax, ay, n];
  }
  function isDefaultN(N) { return Math.abs(N[0]) < 1e-12 && Math.abs(N[1]) < 1e-12 && N[2] > 0; }
  function ocsToWcs(p, N) {
    if (isDefaultN(N)) return p;
    const [ax, ay, az] = arbitraryAxis(N);
    return V.add(V.add(V.scale(ax, p[0]), V.scale(ay, p[1])), V.scale(az, p[2]));
  }
  function wcsToOcs(p, N) {
    if (isDefaultN(N)) return p;
    const [ax, ay, az] = arbitraryAxis(N);
    return [V.dot(p, ax), V.dot(p, ay), V.dot(p, az)];
  }
  // 3x4 afin matris [r00 r01 r02 t0, r10 r11 r12 t1, r20 r21 r22 t2]
  const M = {
    I: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    T: (x, y, z) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z],
    S: (x, y, z) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0],
    Rz: (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0]; },
    ocs: (N) => {
      if (isDefaultN(N)) return M.I();
      const [ax, ay, az] = arbitraryAxis(N);
      return [ax[0], ay[0], az[0], 0, ax[1], ay[1], az[1], 0, ax[2], ay[2], az[2], 0];
    },
    mul: (a, b) => {
      const r = new Array(12);
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 4; j++) {
          r[i * 4 + j] = a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j] + (j === 3 ? a[i * 4 + 3] : 0);
        }
      }
      return r;
    },
    apply: (m, p) => [
      m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
      m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
      m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11]
    ]
  };
  function chain() { let r = M.I(); for (const m of arguments) r = M.mul(r, m); return r; }

  class Box {
    constructor() { this.minx = Infinity; this.miny = Infinity; this.maxx = -Infinity; this.maxy = -Infinity; }
    get empty() { return this.minx > this.maxx; }
    addXY(x, y) {
      if (!isFinite(x) || !isFinite(y)) return;
      if (x < this.minx) this.minx = x; if (x > this.maxx) this.maxx = x;
      if (y < this.miny) this.miny = y; if (y > this.maxy) this.maxy = y;
    }
    addBox(b, m) {
      if (b.empty) return;
      if (!m) { this.addXY(b.minx, b.miny); this.addXY(b.maxx, b.maxy); return; }
      for (const [x, y] of [[b.minx, b.miny], [b.maxx, b.miny], [b.minx, b.maxy], [b.maxx, b.maxy]]) {
        const p = M.apply(m, [x, y, 0]);
        this.addXY(p[0], p[1]);
      }
    }
  }

  // ---- nokta okuma ----------------------------------------------------------
  function readPoint(tags, i) {
    const c = tags[i][0];
    const x = parseFloat(tags[i][1]);
    let y = 0, z = 0, iy = -1, iz = -1;
    if (tags[i + 1] && tags[i + 1][0] === c + 10) { iy = i + 1; y = parseFloat(tags[iy][1]); }
    const zi = iy >= 0 ? i + 2 : i + 1;
    if (tags[zi] && tags[zi][0] === c + 20) { iz = zi; z = parseFloat(tags[iz][1]); }
    return { p: [x || 0, y || 0, z || 0], iy, iz };
  }
  function getPoint(it, code) {
    const i = tagIndex(it, code);
    return i < 0 ? null : readPoint(it.tags, i).p;
  }
  function getExtrusion(it) {
    const xe = xdataStart(it);
    const i = tagIndex(it, 210);
    if (i < 0 || i >= xe) return [0, 0, 1];
    const p = readPoint(it.tags, i).p;
    if (Math.hypot(p[0], p[1], p[2]) < 1e-12) return [0, 0, 1];
    return p;
  }

  // ---- nokta rolleri (tasima ve sinir hesabi icin) ---------------------------
  // W: dunya (WCS) noktasi, O: OCS noktasi, O2: OCS 2B nokta, E: yalniz z (yukseklik),
  // V: vektor (tasinmaz), N: yok sayilir
  const ROLE_TABLE = {
    LINE: { 10: 'W', 11: 'W' },
    POINT: { 10: 'W' },
    CIRCLE: { 10: 'O' },
    ARC: { 10: 'O' },
    ELLIPSE: { 10: 'W', 11: 'V' },
    TEXT: { 10: 'O', 11: 'O' },
    INSERT: { 10: 'O' },
    SHAPE: { 10: 'O' },
    MTEXT: { 10: 'W', 11: 'V' },
    SOLID: { 10: 'O', 11: 'O', 12: 'O', 13: 'O' },
    TRACE: { 10: 'O', 11: 'O', 12: 'O', 13: 'O' },
    '3DFACE': { 10: 'W', 11: 'W', 12: 'W', 13: 'W' },
    SPLINE: { 10: 'W', 11: 'W', 12: 'V', 13: 'V' },
    RAY: { 10: 'W', 11: 'V' },
    XLINE: { 10: 'W', 11: 'V' },
    LEADER: { 10: 'W' },
    DIMENSION: { 10: 'W', 11: 'O', 12: 'N', 13: 'W', 14: 'W', 15: 'W', 16: 'O', 17: 'W' },
    ARC_DIMENSION: { 10: 'W', 11: 'O', 12: 'N', 13: 'W', 14: 'W', 15: 'W', 16: 'W', 17: 'W' },
    LARGE_RADIAL_DIMENSION: { 10: 'W', 11: 'O', 12: 'N', 13: 'W', 14: 'W', 15: 'W', 16: 'O', 17: 'W' },
    TOLERANCE: { 10: 'W', 11: 'V' },
    MLINE: { 10: 'W', 11: 'W', 12: 'V', 13: 'V' },
    IMAGE: { 10: 'W', 11: 'V', 12: 'V' },
    WIPEOUT: { 10: 'W', 11: 'V', 12: 'V' },
    PDFUNDERLAY: { 10: 'W' },
    DWFUNDERLAY: { 10: 'W' },
    DGNUNDERLAY: { 10: 'W' },
    ACAD_TABLE: { 10: 'W', 11: 'V' },
    SEQEND: {}
  };
  const SPECIAL_TYPES = new Set(['LWPOLYLINE', 'POLYLINE', 'VERTEX', 'HATCH', 'ATTRIB', 'ATTDEF']);
  const ACIS_TYPES = new Set(['3DSOLID', 'REGION', 'BODY', 'SURFACE', 'EXTRUDEDSURFACE', 'LOFTEDSURFACE',
    'REVOLVEDSURFACE', 'SWEPTSURFACE', 'PLANESURFACE', 'NURBSURFACE']);
  function isTranslatable(type) { return !!ROLE_TABLE[type] || SPECIAL_TYPES.has(type); }

  /** [[tagIndex, rol, ek], ...] dondurur. ctx: {polyFlags} (VERTEX icin). */
  function pointRoles(it, ctx) {
    const t = it.tags, xe = xdataStart(it), roles = [];
    const type = it.type;
    const isX = (c) => (c >= 10 && c <= 18);
    if (type === 'HATCH') {
      let inH = false, first10 = true, pathPoly = false, edge = 0;
      for (let i = 1; i < xe; i++) {
        const c = t[i][0];
        if (c === 100) { if (t[i][1].trim() === 'AcDbHatch') inH = true; continue; }
        if (!inH) continue;
        if (c === 92) { pathPoly = (parseInt(t[i][1], 10) & 2) !== 0; edge = 0; }
        else if (c === 72) { if (!pathPoly) edge = parseInt(t[i][1], 10); }
        else if (c === 75) { edge = 0; pathPoly = false; }
        else if (c === 10) {
          if (first10) { roles.push([i, 'E']); first10 = false; } else roles.push([i, 'O2', edge]);
        } else if (c === 11) { roles.push([i, edge === 3 ? 'V' : 'O2', edge]); }
        else if (c === 43) roles.push([i, 'PX']);
        else if (c === 44) roles.push([i, 'PY']);
      }
    } else if (type === 'LWPOLYLINE') {
      for (let i = 1; i < xe; i++) {
        const c = t[i][0];
        if (c === 10) roles.push([i, 'O2']);
        else if (c === 38) roles.push([i, 'EZ']);
      }
    } else if (type === 'POLYLINE') {
      const flags = getNum(it, 70, 0);
      const is3d = (flags & (8 | 16 | 64)) !== 0;
      const i = tagIndex(it, 10);
      if (i >= 0 && i < xe) roles.push([i, is3d ? 'N' : 'E']);
    } else if (type === 'VERTEX') {
      const pf = (ctx && ctx.polyFlags) || 0;
      const vf = getNum(it, 70, 0);
      const i = tagIndex(it, 10);
      if (i >= 0 && i < xe) {
        if (pf & (8 | 16 | 64)) {
          const faceRec = (pf & 64) && (vf & 128) && !(vf & 64);
          roles.push([i, faceRec ? 'N' : 'W']);
        } else {
          roles.push([i, 'O2']);
        }
      }
    } else if (type === 'ATTRIB' || type === 'ATTDEF') {
      let embedded = false;
      for (let i = 1; i < xe; i++) {
        const c = t[i][0];
        if (c === 101) { embedded = true; continue; }
        if (c === 10) roles.push([i, embedded ? 'W' : 'O']);
        else if (c === 11) roles.push([i, embedded ? 'V' : 'O']);
      }
    } else {
      const tbl = ROLE_TABLE[type];
      if (tbl) {
        for (let i = 1; i < xe; i++) {
          const c = t[i][0];
          if (isX(c) && tbl[c]) roles.push([i, tbl[c]]);
        }
      }
    }
    // XDATA: 1011 dunya konumu
    for (let i = xe; i < t.length; i++) if (t[i][0] === 1011) roles.push([i, 'W']);
    return roles;
  }

  // ---- tasima ---------------------------------------------------------------
  function addTo(tags, i, delta) {
    if (i < 0 || delta === 0) return;
    const v = parseFloat(tags[i][1]);
    tags[i][1] = fmtNum((isNaN(v) ? 0 : v) + delta);
  }
  function translateItem(it, d, ctx) {
    const N = getExtrusion(it);
    const dO = wcsToOcs(d, N);
    const t = it.tags;
    for (const [i, role] of pointRoles(it, ctx)) {
      if (role === 'V' || role === 'N') continue;
      if (role === 'PX') { addTo(t, i, dO[0]); continue; }
      if (role === 'PY') { addTo(t, i, dO[1]); continue; }
      if (role === 'EZ') { addTo(t, i, dO[2]); continue; }
      const rp = readPoint(t, i);
      const dd = role === 'W' ? d : dO;
      if (role === 'E') { addTo(t, rp.iz, dd[2]); continue; }
      addTo(t, i, dd[0]);
      addTo(t, rp.iy, dd[1]);
      if (role !== 'O2') addTo(t, rp.iz, dd[2]);
    }
  }
  /** Gruplanmis entity listesini tasir (POLYLINE baglami korunur). */
  function translateItems(items, d) {
    let polyFlags = 0;
    for (const it of items) {
      if (it.type === 'POLYLINE') polyFlags = getNum(it, 70, 0);
      translateItem(it, d, { polyFlags });
      if (it.type === 'SEQEND') polyFlags = 0;
    }
  }

  // ---- sinir kutusu -----------------------------------------------------------
  function arcCardinals(cx, cy, r, a1, a2) {
    // a1->a2 saat yonu tersine (radyan); uc noktalar + eksen noktalari
    const pts = [];
    const TWO = Math.PI * 2;
    let s = ((a1 % TWO) + TWO) % TWO, e = ((a2 % TWO) + TWO) % TWO;
    if (e <= s) e += TWO;
    pts.push([cx + r * Math.cos(s), cy + r * Math.sin(s)]);
    pts.push([cx + r * Math.cos(e), cy + r * Math.sin(e)]);
    for (let k = Math.ceil(s / (Math.PI / 2)); k * (Math.PI / 2) < e; k++) {
      const a = k * (Math.PI / 2);
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return pts;
  }
  function bulgePoints(p1, p2, b) {
    if (Math.abs(b) < 1e-12) return [];
    const dx = p2[0] - p1[0], dy = p2[1] - p1[1];
    const c = Math.hypot(dx, dy);
    if (c < 1e-12) return [];
    const theta = 4 * Math.atan(b);
    const r = c / (2 * Math.sin(theta / 2));
    const mx = (p1[0] + p2[0]) / 2, my = (p1[1] + p2[1]) / 2;
    const h = r * Math.cos(theta / 2);
    // merkez: kirisin ortasindan dik yonde
    const nx = -dy / c, ny = dx / c;
    const cx = mx + nx * h, cy = my + ny * h;
    const ar = Math.abs(r);
    let a1 = Math.atan2(p1[1] - cy, p1[0] - cx), a2 = Math.atan2(p2[1] - cy, p2[0] - cx);
    if (b < 0) { const tmp = a1; a1 = a2; a2 = tmp; }
    return arcCardinals(cx, cy, ar, a1, a2);
  }
  function textLen(s) { return decodeDxfString(s || '').replace(/%%[cdpCDP]/g, 'x').replace(/%%u|%%o/gi, '').length; }
  /** MTEXT bicimlendirme kodlarini temizler; \P (paragraf) -> satir sonu. */
  function stripMtext(s) {
    s = decodeDxfString(s || '');
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\' && i + 1 < s.length) {
        const n = s[i + 1];
        if (n === 'P' || n === 'N' || n === 'X') { out += '\n'; i++; continue; }
        if (n === '~') { out += ' '; i++; continue; }
        if (n === '\\' || n === '{' || n === '}') { out += n; i++; continue; }
        if ('LlOoKk'.indexOf(n) >= 0) { i++; continue; }
        const j = s.indexOf(';', i + 2);
        if (n === 'S' && j > 0) { out += s.slice(i + 2, j).replace(/[\^#]/, '/'); i = j; continue; }
        if (j > 0 && 'ACcFfHQTWpaU'.indexOf(n) >= 0) { i = j; continue; }
        i++;
        continue;
      }
      if (ch === '{' || ch === '}') continue;
      out += ch;
    }
    return out;
  }

  /**
   * Bir entity grubunun (ana + alt) sinir kutusunu, kapsayici koordinatlarinda
   * hesaplar. m: ek donusum matrisi (blok icin). ctx: belge baglami.
   */
  function groupExtents(group, ctx, m, box, depth) {
    const it = group[0];
    const type = it.type;
    const N = getExtrusion(it);
    const addW = (p) => { const q = m ? M.apply(m, p) : p; box.addXY(q[0], q[1]); };
    const addO = (p) => addW(ocsToWcs(p, N));
    switch (type) {
      case 'XLINE': case 'RAY': case 'VIEWPORT': case 'SEQEND':
        return;
      case 'CIRCLE': case 'ARC': {
        const c = getPoint(it, 10) || [0, 0, 0];
        const r = getNum(it, 40, 0);
        let pts;
        if (type === 'CIRCLE') pts = [[c[0] - r, c[1]], [c[0] + r, c[1]], [c[0], c[1] - r], [c[0], c[1] + r]];
        else pts = arcCardinals(c[0], c[1], r, getNum(it, 50, 0) * Math.PI / 180, getNum(it, 51, 360) * Math.PI / 180);
        if (!isDefaultN(N) && Math.abs(N[2]) < 0.999) {
          pts = [];
          for (let k = 0; k < 72; k++) pts.push([c[0] + r * Math.cos(k * Math.PI / 36), c[1] + r * Math.sin(k * Math.PI / 36)]);
        }
        for (const p of pts) addO([p[0], p[1], c[2]]);
        return;
      }
      case 'ELLIPSE': {
        const c = getPoint(it, 10) || [0, 0, 0];
        const maj = getPoint(it, 11) || [1, 0, 0];
        const ratio = getNum(it, 40, 1);
        const minor = V.scale(V.cross(V.norm(N), maj), ratio);
        let a1 = getNum(it, 41, 0), a2 = getNum(it, 42, Math.PI * 2);
        if (a2 <= a1) a2 += Math.PI * 2;
        for (let k = 0; k <= 64; k++) {
          const a = a1 + (a2 - a1) * k / 64;
          addW(V.add(V.add(c, V.scale(maj, Math.cos(a))), V.scale(minor, Math.sin(a))));
        }
        return;
      }
      case 'LWPOLYLINE': {
        const t = it.tags, elev = getNum(it, 38, 0);
        const verts = [];
        for (let i = 1; i < t.length; i++) {
          if (t[i][0] === 10) verts.push({ p: readPoint(t, i).p, b: 0 });
          else if (t[i][0] === 42 && verts.length) verts[verts.length - 1].b = parseFloat(t[i][1]) || 0;
        }
        const closed = (getNum(it, 70, 0) & 1) !== 0;
        verts.forEach((v, k) => {
          addO([v.p[0], v.p[1], elev]);
          const nx = verts[k + 1] || (closed ? verts[0] : null);
          if (nx && v.b) for (const q of bulgePoints(v.p, nx.p, v.b)) addO([q[0], q[1], elev]);
        });
        return;
      }
      case 'POLYLINE': {
        const flags = getNum(it, 70, 0);
        const is3d = (flags & (8 | 16 | 64)) !== 0;
        const elev = (getPoint(it, 10) || [0, 0, 0])[2];
        const verts = [];
        for (const v of group.slice(1)) {
          if (v.type !== 'VERTEX') continue;
          const vf = getNum(v, 70, 0);
          if ((flags & 64) && (vf & 128) && !(vf & 64)) continue;
          verts.push({ p: getPoint(v, 10) || [0, 0, 0], b: getNum(v, 42, 0) });
        }
        const closed = (flags & 1) !== 0;
        verts.forEach((v, k) => {
          if (is3d) { addW(v.p); return; }
          addO([v.p[0], v.p[1], elev]);
          const nx = verts[k + 1] || (closed ? verts[0] : null);
          if (nx && v.b) for (const q of bulgePoints(v.p, nx.p, v.b)) addO([q[0], q[1], elev]);
        });
        return;
      }
      case 'TEXT': case 'ATTRIB': case 'ATTDEF': {
        if ((type !== 'TEXT') && (getNum(it, 70, 0) & 1)) return; // gorunmez
        if (type === 'ATTDEF' && depth > 0) return;
        const h = getNum(it, 40, 1), wf = getNum(it, 41, 1) || 1;
        const rot = getNum(it, 50, 0) * Math.PI / 180;
        const w = h * wf * 0.75 * Math.max(1, textLen(getVal(it, 1)));
        const hj = getNum(it, 72, 0), vj = getNum(it, type === 'TEXT' ? 73 : 74, 0);
        let base = getPoint(it, 10) || [0, 0, 0];
        const al = getPoint(it, 11);
        if ((hj || vj) && al) base = al;
        let ox = 0, oy = 0;
        if (hj === 1 || hj === 4) ox = -w / 2; else if (hj === 2) ox = -w;
        if (vj === 2 || hj === 4) oy = -h / 2; else if (vj === 3) oy = -h;
        if (hj === 3 || hj === 5) ox = 0;
        const cs = Math.cos(rot), sn = Math.sin(rot);
        for (const [x, y] of [[ox, oy], [ox + w, oy], [ox, oy + h], [ox + w, oy + h]]) {
          addO([base[0] + x * cs - y * sn, base[1] + x * sn + y * cs, base[2]]);
        }
        if ((hj === 3 || hj === 5) && al) addO(al);
        return;
      }
      case 'MTEXT': {
        const p = getPoint(it, 10) || [0, 0, 0];
        const h = getNum(it, 40, 1);
        let txt = '';
        for (const tg of it.tags) if (tg[0] === 1 || tg[0] === 3) txt += tg[1];
        const lines = stripMtext(txt).split('\n');
        const maxLen = Math.max(1, ...lines.map((l) => l.length));
        const refW = getNum(it, 41, 0);
        const w = refW > 0 ? refW : maxLen * h * 0.75;
        const ht = lines.length * h * 1.667;
        const at = getNum(it, 71, 1);
        const col = (at - 1) % 3, row = Math.floor((at - 1) / 3);
        const ox = col === 0 ? 0 : col === 1 ? -w / 2 : -w;
        const oy = row === 0 ? -ht : row === 1 ? -ht / 2 : 0;
        const dir = getPoint(it, 11);
        const rot = dir ? Math.atan2(dir[1], dir[0]) : getNum(it, 50, 0) * Math.PI / 180;
        const cs = Math.cos(rot), sn = Math.sin(rot);
        for (const [x, y] of [[ox, oy], [ox + w, oy], [ox, oy + ht], [ox + w, oy + ht]]) {
          addW([p[0] + x * cs - y * sn, p[1] + x * sn + y * cs, p[2]]);
        }
        return;
      }
      case 'INSERT': {
        const name = (getStr(it, 2) || '').toUpperCase();
        const bb = depth < 16 ? blockExtents(name, ctx, depth + 1) : null;
        if (bb && !bb.box.empty) {
          const ins = getPoint(it, 10) || [0, 0, 0];
          const sx = getNum(it, 41, 1), sy = getNum(it, 42, 1), sz = getNum(it, 43, 1);
          const rot = getNum(it, 50, 0) * Math.PI / 180;
          const cols = Math.max(1, getNum(it, 70, 1)), rows = Math.max(1, getNum(it, 71, 1));
          const cs = getNum(it, 44, 0), rs = getNum(it, 45, 0);
          const offs = [[0, 0]];
          if (cols > 1 || rows > 1) offs.push([(cols - 1) * cs, 0], [0, (rows - 1) * rs], [(cols - 1) * cs, (rows - 1) * rs]);
          for (const [ox, oy] of offs) {
            const mi = chain(m || M.I(), M.ocs(N), M.T(ins[0], ins[1], ins[2]), M.Rz(rot), M.T(ox, oy, 0),
              M.S(sx, sy, sz), M.T(-bb.base[0], -bb.base[1], -bb.base[2]));
            box.addBox(bb.box, mi);
          }
        }
        for (const a of group.slice(1)) if (a.type === 'ATTRIB') groupExtents([a], ctx, m, box, depth);
        return;
      }
      case 'DIMENSION': case 'ARC_DIMENSION': case 'LARGE_RADIAL_DIMENSION': {
        const name = (getStr(it, 2) || '').toUpperCase();
        const bb = depth < 16 ? blockExtents(name, ctx, depth + 1) : null;
        if (bb && !bb.box.empty) {
          const ins = getPoint(it, 12) || [0, 0, 0];
          box.addBox(bb.box, chain(m || M.I(), M.T(ins[0], ins[1], ins[2])));
        } else {
          for (const c of [10, 13, 14]) { const p = getPoint(it, c); if (p) addW(p); }
        }
        return;
      }
      case 'ACAD_TABLE': {
        const name = (getStr(it, 2) || '').toUpperCase();
        const bb = depth < 16 ? blockExtents(name, ctx, depth + 1) : null;
        const ins = getPoint(it, 10) || [0, 0, 0];
        if (bb && !bb.box.empty) {
          const dir = getPoint(it, 11) || [1, 0, 0];
          box.addBox(bb.box, chain(m || M.I(), M.T(ins[0], ins[1], ins[2]), M.Rz(Math.atan2(dir[1], dir[0]))));
        } else addW(ins);
        return;
      }
      case 'IMAGE': case 'WIPEOUT': {
        const p = getPoint(it, 10), u = getPoint(it, 11), v = getPoint(it, 12), s = getPoint(it, 13);
        if (!p) return;
        if (!u || !v || !s) { addW(p); return; }
        const U = V.scale(u, s[0]), W = V.scale(v, s[1]);
        for (const q of [p, V.add(p, U), V.add(p, W), V.add(V.add(p, U), W)]) addW(q);
        return;
      }
      case 'MULTILEADER': case 'MLEADER': {
        const t = it.tags;
        for (let i = 1; i < t.length; i++) {
          const c = t[i][0];
          if (c === 10 || c === 12 || c === 15 || c === 110) addW(readPoint(t, i).p);
        }
        return;
      }
      case 'HATCH': {
        const t = it.tags;
        for (const [i, role, edge] of pointRoles(it)) {
          if (role !== 'O2') continue;
          const p = readPoint(t, i).p;
          if (edge === 2) {
            const ri = tagIndex(it, 40, i);
            const r = ri > 0 ? parseFloat(t[ri][1]) || 0 : 0;
            for (const q of [[p[0] - r, p[1]], [p[0] + r, p[1]], [p[0], p[1] - r], [p[0], p[1] + r]]) addO([q[0], q[1], 0]);
          } else addO([p[0], p[1], 0]);
        }
        return;
      }
      default: {
        if (ACIS_TYPES.has(type)) return;
        const t = it.tags;
        for (const [i, role] of pointRoles(it)) {
          if (role === 'W') addW(readPoint(t, i).p);
          else if (role === 'O' || role === 'O2') addO(readPoint(t, i).p);
        }
      }
    }
  }

  function blockExtents(name, ctx, depth) {
    if (ctx.blockCache.has(name)) return ctx.blockCache.get(name);
    const b = ctx.blockByName.get(name);
    if (!b) return null;
    ctx.blockCache.set(name, null); // ozyineleme korumasi
    const box = new Box();
    for (const g of groupEntities(b.ents)) {
      const lay = (getStr(g[0], 8) || '0').toUpperCase();
      if (lay !== '0' && !ctx.layerVisible(lay)) continue;
      groupExtents(g, ctx, null, box, depth);
    }
    const res = { box, base: getPoint(b.block, 10) || [0, 0, 0] };
    ctx.blockCache.set(name, res);
    return res;
  }

  // ==========================================================================
  // 5. Belge analizi
  // ==========================================================================
  function analyze(doc) {
    const a = { doc };
    a.tables = new Map();
    for (const t of doc.tables) a.tables.set(t.name, t);
    a.brByName = new Map();
    a.brByHandle = new Map();
    const brt = a.tables.get('BLOCK_RECORD');
    if (brt) for (const r of brt.records) {
      a.brByName.set((getStr(r, 2) || '').toUpperCase(), r);
      a.brByHandle.set(getHandle(r), r);
    }
    a.blockByName = new Map();
    for (const b of doc.blocks) a.blockByName.set((getStr(b.block, 2) || '').toUpperCase(), b);
    const mbr = a.brByName.get('*MODEL_SPACE');
    a.modelBR = mbr ? getHandle(mbr) : null;
    a.layers = new Map();
    const lt = a.tables.get('LAYER');
    if (lt) for (const r of lt.records) {
      const flags = getNum(r, 70, 0), color = getNum(r, 62, 7);
      a.layers.set((getStr(r, 2) || '').toUpperCase(), { visible: !(flags & 1) && color >= 0 });
    }
    a.layerVisible = (n) => { const l = a.layers.get(n); return !l || l.visible; };
    a.blockCache = new Map();
    a.objByHandle = new Map();
    for (const o of doc.objects) { const h = getHandle(o); if (h) a.objByHandle.set(h, o); }
    a.rootDict = doc.objects.find((o) => o.type === 'DICTIONARY') || null;
    return a;
  }

  /** Model uzayi ust duzey entity gruplari. */
  function modelGroups(a) {
    const out = [];
    for (const g of groupEntities(a.doc.entities)) {
      const it = g[0];
      const own = getOwner(it);
      const ps = getNum(it, 67, 0) === 1;
      if (a.modelBR ? own === a.modelBR || (!own && !ps) : !ps) out.push(g);
    }
    return out;
  }

  /** LISP ile ayni mantik: gorunur katmanlarin X siniri; yoksa tum nesneler. */
  function planExtents(a) {
    const vis = new Box(), all = new Box();
    let count = 0;
    for (const g of modelGroups(a)) {
      count++;
      const b = new Box();
      groupExtents(g, a, null, b, 0);
      if (b.empty) continue;
      all.addBox(b);
      if (a.layerVisible((getStr(g[0], 8) || '0').toUpperCase())) vis.addBox(b);
    }
    return { box: vis.empty ? all : vis, count };
  }

  // ==========================================================================
  // 6. HGM mahal attribute okuma
  // ==========================================================================
  function wcToRegex(pattern) {
    const alts = [];
    let cur = '', i = 0;
    const p = pattern || '*';
    while (i < p.length) {
      const ch = p[i];
      if (ch === '`' && i + 1 < p.length) { cur += p[i + 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); i += 2; continue; }
      if (ch === ',') { alts.push(cur); cur = ''; i++; continue; }
      if (ch === '*') cur += '.*';
      else if (ch === '?') cur += '.';
      else if (ch === '#') cur += '[0-9]';
      else if (ch === '@') cur += '[A-Za-z\\u00C0-\\u024F]';
      else if (ch === '.') cur += '[^A-Za-z0-9]';
      else if (ch === '[') {
        const j = p.indexOf(']', i + 1);
        if (j > i) {
          let inner = p.slice(i + 1, j).replace(/\\/g, '\\\\');
          if (inner.charAt(0) === '~') inner = '^' + inner.slice(1);
          cur += '[' + inner + ']';
          i = j + 1;
          continue;
        }
        cur += '\\[';
      } else cur += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i++;
    }
    alts.push(cur);
    return new RegExp('^(?:' + alts.join('|') + ')$', 'i');
  }

  function effectiveName(a, name) {
    if (!name || name.charAt(0) !== '*') return name;
    const br = a.brByName.get(name.toUpperCase());
    if (!br) return name;
    const t = br.tags;
    for (let i = 0; i < t.length; i++) {
      if (t[i][0] === 1001 && t[i][1].trim() === 'AcDbBlockRepBTag') {
        for (let j = i + 1; j < t.length && t[j][0] !== 1001; j++) {
          if (t[j][0] === 1005) {
            const org = a.brByHandle.get(t[j][1].trim().toUpperCase());
            if (org) return getStr(org, 2) || name;
          }
        }
      }
    }
    return name;
  }

  function attribTextOf(at) {
    // Gomulu MTEXT (101) oncesindeki ilk 1 kodu
    const t = at.tags;
    let val = null, tag = null;
    for (let i = 1; i < t.length; i++) {
      const c = t[i][0];
      if (c === 101 || c >= 1000) break;
      if (c === 1 && val == null) val = t[i][1];
      else if (c === 2 && tag == null) tag = t[i][1];
    }
    return { tag: tag == null ? '' : tag, val: val == null ? '' : val };
  }

  /**
   * HGM_Mahal_Excel.lsp karsiligi.
   * opts: {pattern:'*HGM*MAHAL*', requiredTag:'BLOK'}
   * Donus: {rows:[{file, name, layout, pairs:[[tag,val],...]}], scanned, matched}
   */
  function extractHgm(doc, opts, fileName) {
    const a = analyze(doc);
    const re = wcToRegex((opts && opts.pattern) || '*HGM*MAHAL*');
    const req = ((opts && opts.requiredTag) || 'BLOK').trim().toUpperCase();
    const rows = [];
    let scanned = 0, matched = 0;
    // Tum duzenlerdeki (model + kagit) ust duzey INSERT'ler (ssget "_X" gibi)
    const layoutBRs = new Set();
    for (const [n, br] of a.brByName) if (n === '*MODEL_SPACE' || n.startsWith('*PAPER_SPACE')) layoutBRs.add(getHandle(br));
    const sources = [{ items: doc.entities, layout: null }];
    for (const b of doc.blocks) {
      const n = (getStr(b.block, 2) || '').toUpperCase();
      if (n.startsWith('*PAPER_SPACE') && b.ents.length) sources.push({ items: b.ents, layout: n });
    }
    for (const src of sources) {
      for (const g of groupEntities(src.items)) {
        const it = g[0];
        if (it.type !== 'INSERT') continue;
        if (src.layout === null) {
          const own = getOwner(it);
          if (own && layoutBRs.size && !layoutBRs.has(own)) continue;
        }
        scanned++;
        const raw = getStr(it, 2) || '';
        const eff = effectiveName(a, raw);
        if (!re.test(decodeDxfString(eff))) continue;
        const atts = g.filter((x) => x.type === 'ATTRIB');
        if (!atts.length) continue;
        matched++;
        const pairs = atts.map((at) => {
          const r = attribTextOf(at);
          return [decodeDxfString(r.tag).trim().toUpperCase(), decodeDxfString(r.val)];
        });
        if (!pairs.some((p) => p[0] === req)) continue;
        rows.push({ file: fileName || '', name: decodeDxfString(eff), handle: getHandle(it), pairs });
      }
    }
    return { rows, scanned, matched };
  }

  /** Satirlari basliklar ve tablo hucrelerine cevirir (LISP sirasi korunur). */
  function hgmTable(rows, withFile) {
    const headers = [];
    for (const r of rows) for (const [t] of r.pairs) if (!headers.includes(t)) headers.push(t);
    const head = withFile ? ['DOSYA'].concat(headers) : headers.slice();
    const data = rows.map((r) => {
      const map = new Map();
      for (const [t, v] of r.pairs) if (!map.has(t)) map.set(t, v);
      const cells = headers.map((h) => (map.has(h) ? map.get(h) : ''));
      return withFile ? [r.file].concat(cells) : cells;
    });
    return { head, data };
  }

  // ==========================================================================
  // 7. DXF birlestirme
  // ==========================================================================
  const ANON_RE = /^\*([A-Za-z]+)(\d*)$/;

  function hexOf(n) { return n.toString(16).toUpperCase(); }
  function parseHex(h) { try { return BigInt('0x' + h); } catch (e) { return 0n; } }

  function dictEntries(it) {
    const t = it.tags, xe = xdataStart(it), out = [];
    for (let i = 1; i < xe - 1; i++) {
      if (t[i][0] === 3 && (t[i + 1][0] === 350 || t[i + 1][0] === 360)) {
        out.push({ name: t[i][1], code: t[i + 1][0], handle: t[i + 1][1].trim().toUpperCase(), idx: i });
      }
    }
    return out;
  }
  function isDictType(type) { return type === 'DICTIONARY' || type === 'ACDBDICTIONARYWDFLT'; }
  function insertBeforeXdata(it, newTags) {
    const xe = xdataStart(it);
    it.tags.splice(xe, 0, ...newTags);
  }
  function setTag(it, code, value, from) {
    const i = tagIndex(it, code, from || 0);
    if (i >= 0) it.tags[i][1] = value;
    return i;
  }
  function uniqueName(base, used) {
    let n = base, k = 1;
    while (used.has(n.toUpperCase())) n = base + '_' + (k++);
    used.add(n.toUpperCase());
    return n;
  }

  /** Blok adlarini isim haritasina gore yeniden adlandirir (tanimlar ve referanslar). */
  function applyBlockRenames(items, nameMap) {
    if (!nameMap.size) return;
    const REF_TYPES = new Set(['INSERT', 'DIMENSION', 'ARC_DIMENSION', 'LARGE_RADIAL_DIMENSION', 'ACAD_TABLE']);
    for (const it of items) {
      if (it.type === 'BLOCK_RECORD' || REF_TYPES.has(it.type) || it.type === 'BLOCK') {
        const xe = xdataStart(it);
        const i2 = tagIndex(it, 2);
        if (i2 > 0 && i2 < xe) {
          const nn = nameMap.get(it.tags[i2][1].trim().toUpperCase());
          if (nn != null) it.tags[i2][1] = nn;
        }
        if (it.type === 'BLOCK') {
          const i3 = tagIndex(it, 3);
          if (i3 > 0 && i3 < xe) {
            const nn = nameMap.get(it.tags[i3][1].trim().toUpperCase());
            if (nn != null) it.tags[i3][1] = nn;
          }
        }
      }
    }
  }

  function allItemsOf(doc) {
    const out = [];
    for (const t of doc.tables) { out.push(t.head); for (const r of t.records) out.push(r); }
    for (const b of doc.blocks) { out.push(b.block); for (const e of b.ents) out.push(e); if (b.end) out.push(b.end); }
    for (const e of doc.entities) out.push(e);
    for (const o of doc.objects) out.push(o);
    return out;
  }

  /** Dimstyle'larin ok bloklari (341-344) ve header $DIMBLK* adlari: yeniden adlandirilmaz. */
  function arrowBlockNames(a) {
    const names = new Set();
    const ds = a.tables.get('DIMSTYLE');
    if (ds) for (const r of ds.records) {
      for (const tg of r.tags) {
        if (tg[0] >= 341 && tg[0] <= 344) {
          const br = a.brByHandle.get(tg[1].trim().toUpperCase());
          if (br) names.add((getStr(br, 2) || '').toUpperCase());
        }
      }
    }
    for (const v of ['$DIMBLK', '$DIMBLK1', '$DIMBLK2', '$DIMLDRBLK']) {
      const s = headerVar(a.doc, v);
      if (s && s.trim()) names.add(s.trim().toUpperCase());
    }
    return names;
  }

  /**
   * Ana birlestirme.
   * files: [{name, doc}] (doc = parseDxf ciktisi; yerinde degistirilir)
   * opts: {gap:5000, prefixBlocks:true}
   */
  function mergeDocs(files, opts) {
    opts = opts || {};
    const gap = isFinite(opts.gap) && opts.gap > 0 ? +opts.gap : 5000;
    const prefixBlocks = opts.prefixBlocks !== false;
    if (!files.length) throw new Error('Birleştirilecek dosya yok.');
    for (const f of files) {
      if (f.doc.version < 'AC1015') throw new Error(f.name + ': DXF sürümü çok eski (' + f.doc.version + '). En az DXF 2000 gerekli.');
    }
    const report = { files: [], warnings: [] };
    const base = files[0].doc;
    const A = analyze(base);
    if (!A.modelBR) throw new Error(files[0].name + ': *Model_Space blok kaydı bulunamadı.');

    // --- handle sayaci
    let maxH = 0n;
    for (const it of allItemsOf(base)) { const h = getHandle(it); if (h) { const v = parseHex(h); if (v > maxH) maxH = v; } }
    const seed = headerVar(base, '$HANDSEED');
    if (seed) { const v = parseHex(seed.trim()); if (v > maxH) maxH = v - 1n; }
    let nextH = maxH + 1n;
    const newHandle = () => hexOf(nextH++);

    // --- birlesik isim kumeleri
    const usedBlockNames = new Set();
    for (const n of A.brByName.keys()) usedBlockNames.add(n);
    const anonMax = {};
    for (const n of A.brByName.keys()) {
      const m = ANON_RE.exec(n);
      if (m && m[2]) anonMax[m[1].toUpperCase()] = Math.max(anonMax[m[1].toUpperCase()] || 0, +m[2]);
    }
    const nextAnon = (letters) => { const L = letters.toUpperCase(); anonMax[L] = (anonMax[L] || 0) + 1; return '*' + letters + anonMax[L]; };

    // --- 1. dosya: blok onekleri (P1_)
    const baseArrows = arrowBlockNames(A);
    const baseExt = planExtents(A);
    if (prefixBlocks) {
      const map = new Map();
      for (const [n, br] of A.brByName) {
        if (n.charAt(0) === '*' || n.charAt(0) === '_' || baseArrows.has(n)) continue;
        const blk = A.blockByName.get(n);
        if (blk && (getNum(blk.block, 70, 0) & 4)) continue; // xref
        const orig = getStr(br, 2);
        let nn = 'P1_' + orig, k = 1;
        while (usedBlockNames.has(nn.toUpperCase())) nn = 'P1_' + (k++) + '_' + orig;
        usedBlockNames.add(nn.toUpperCase());
        map.set(n, nn);
      }
      applyBlockRenames(allItemsOf(base), map);
      // isim indekslerini guncelle
      const nb = new Map();
      for (const [n, br] of A.brByName) nb.set((getStr(br, 2) || '').toUpperCase(), br);
      A.brByName = nb;
    }
    const baseBlocksByName = new Map();
    for (const b of base.blocks) baseBlocksByName.set((getStr(b.block, 2) || '').toUpperCase(), b);

    const total = new Box();
    let curRight = null;
    if (!baseExt.box.empty) { curRight = baseExt.box.maxx; total.addBox(baseExt.box); }
    report.files.push({
      name: files[0].name, dx: 0, entities: baseExt.count,
      box: baseExt.box.empty ? null : { minx: baseExt.box.minx, miny: baseExt.box.miny, maxx: baseExt.box.maxx, maxy: baseExt.box.maxy },
      wrapped: 0, droppedAcis: 0, version: base.version
    });

    // --- taban tablo / sozluk indeksleri
    const baseTableRecByName = new Map(); // TABLO -> Map(anahtar -> kayit)
    const recKey = (tname, r) => {
      const n = (getStr(r, 2) || '');
      if (tname === 'STYLE' && n === '') return '§FONT:' + (getStr(r, 3) || '').toUpperCase();
      return n.toUpperCase();
    };
    for (const t of base.tables) {
      const m = new Map();
      for (const r of t.records) m.set(recKey(t.name, r), r);
      baseTableRecByName.set(t.name, m);
    }
    const baseObj = A.objByHandle;
    const baseRoot = A.rootDict;
    const baseUnits = (headerVar(base, '$INSUNITS') || '').trim();

    const baseClassNames = new Set(base.classes.map((c) => (getStr(c, 1) || '').toUpperCase()));

    for (let k = 1; k < files.length; k++) {
      const F = files[k], doc = F.doc, P = 'P' + (k + 1) + '_';
      const a = analyze(doc);
      const fr = { name: F.name, dx: 0, entities: 0, box: null, wrapped: 0, droppedAcis: 0, version: doc.version };
      report.files.push(fr);
      if (!a.modelBR) { report.warnings.push(F.name + ': model uzayı bulunamadı, atlandı.'); continue; }
      if (doc.version !== base.version) report.warnings.push(F.name + ': DXF sürümü (' + doc.version + ') ilk dosyadan (' + base.version + ') farklı.');
      const u = (headerVar(doc, '$INSUNITS') || '').trim();
      if (u && baseUnits && u !== baseUnits) report.warnings.push(F.name + ': çizim birimi ($INSUNITS=' + u + ') ilk dosyadan (' + baseUnits + ') farklı.');

      // --- yerlesim (LISP ile ayni)
      const ext = planExtents(a);
      fr.entities = ext.count;
      if (ext.box.empty) { report.warnings.push(F.name + ': ölçülebilir nesne yok, atlandı.'); continue; }
      let dx;
      if (curRight == null) { dx = 0; curRight = ext.box.maxx; }
      else { dx = curRight + gap - ext.box.minx; curRight = ext.box.maxx + dx; }
      fr.dx = dx;
      fr.box = { minx: ext.box.minx + dx, miny: ext.box.miny, maxx: ext.box.maxx + dx, maxy: ext.box.maxy };
      total.addXY(fr.box.minx, fr.box.miny); total.addXY(fr.box.maxx, fr.box.maxy);

      // --- tum ogeler
      const items = allItemsOf(doc);
      const byH = new Map();
      for (const it of items) { const h = getHandle(it); if (h && !byH.has(h)) byH.set(h, it); }
      const fate = new Map(); // h -> {k:'keep'|'merge'|'dedupe'|'drop', t?:targetHandle}
      const setFate = (h, f) => { if (h) fate.set(h, f); };

      // tablolar
      for (const t of doc.tables) {
        const bt = base.tables.find((x) => x.name === t.name);
        if (!bt) { report.warnings.push(F.name + ': ' + t.name + ' tablosu ilk dosyada yok, atlandı.'); setFate(getHandle(t.head), { k: 'drop' }); for (const r of t.records) setFate(getHandle(r), { k: 'drop' }); continue; }
        setFate(getHandle(t.head), { k: 'merge', t: getHandle(bt.head) });
        if (t.name === 'BLOCK_RECORD') continue;
        const bm = baseTableRecByName.get(t.name);
        for (const r of t.records) {
          const key = recKey(t.name, r);
          const ex = bm.get(key);
          if (t.name === 'VPORT') { setFate(getHandle(r), ex ? { k: 'dedupe', t: getHandle(ex) } : { k: 'drop' }); continue; }
          if (ex) setFate(getHandle(r), { k: 'dedupe', t: getHandle(ex) });
          else setFate(getHandle(r), { k: 'keep', add: t.name });
        }
      }

      // bloklar
      const arrows = arrowBlockNames(a);
      const renames = new Map();
      const keptBR = [];
      const brt = a.tables.get('BLOCK_RECORD');
      for (const br of (brt ? brt.records : [])) {
        const h = getHandle(br);
        const orig = getStr(br, 2) || '';
        const n = orig.toUpperCase();
        const blk = a.blockByName.get(n);
        if (n === '*MODEL_SPACE') {
          setFate(h, { k: 'merge', t: A.modelBR });
          if (blk) { setFate(getHandle(blk.block), { k: 'drop' }); if (blk.end) setFate(getHandle(blk.end), { k: 'drop' }); }
          continue;
        }
        if (n.startsWith('*PAPER_SPACE')) { setFate(h, { k: 'drop' }); continue; }
        const isXref = blk && (getNum(blk.block, 70, 0) & 4);
        const anon = ANON_RE.exec(orig);
        if (anon && orig.charAt(0) === '*') {
          const nn = nextAnon(anon[1]);
          usedBlockNames.add(nn.toUpperCase());
          renames.set(n, nn);
          setFate(h, { k: 'keep' });
          keptBR.push(br);
          continue;
        }
        const dedupeByName = !prefixBlocks || n.charAt(0) === '_' || arrows.has(n) || isXref;
        if (dedupeByName) {
          const ex = A.brByName.get(n);
          if (ex) { setFate(h, { k: 'dedupe', t: getHandle(ex) }); continue; }
          usedBlockNames.add(n);
          setFate(h, { k: 'keep' });
          keptBR.push(br);
          continue;
        }
        let nn = P + orig, kk = 1;
        while (usedBlockNames.has(nn.toUpperCase())) nn = P + (kk++) + '_' + orig;
        usedBlockNames.add(nn.toUpperCase());
        renames.set(n, nn);
        setFate(h, { k: 'keep' });
        keptBR.push(br);
      }

      // model uzayi entity'leri: acikca tut (ACIS istisnasi)
      const modelGs = modelGroups(a);
      const wrapGroups = [];
      const translateGroups = [];
      const dimBlocks = new Set();
      for (const g of modelGs) {
        const it = g[0];
        if (ACIS_TYPES.has(it.type) && doc.version >= 'AC1027') {
          for (const x of g) setFate(getHandle(x), { k: 'drop' });
          fr.droppedAcis++;
          continue;
        }
        // grubun tamami (ATTRIB/VERTEX/SEQEND dahil; bazi programlar bunlarin
        // sahibini INSERT yerine model uzayi olarak yazar)
        for (const x of g) setFate(getHandle(x), { k: 'keep' });
        if (isTranslatable(it.type)) {
          translateGroups.push(g);
          if (/DIMENSION$/.test(it.type)) {
            const bn = (getStr(it, 2) || '').toUpperCase();
            if (bn.startsWith('*D')) dimBlocks.add(bn);
          }
        } else wrapGroups.push(g);
      }
      if (fr.droppedAcis) report.warnings.push(F.name + ': ' + fr.droppedAcis + ' adet 3B katı/bölge (ACIS) nesnesi aktarılamadı.');

      // nesneler: kok sozluk birlestirme
      const root = doc.objects.find((o) => o.type === 'DICTIONARY');
      const dictAdds = []; // {dict: tabanSozluk, name, code, handle(eski)}
      if (root && baseRoot) {
        setFate(getHandle(root), { k: 'merge', t: getHandle(baseRoot) });
        const baseRootEntries = new Map(dictEntries(baseRoot).map((e) => [e.name.trim().toUpperCase(), e]));
        for (const e of dictEntries(root)) {
          const key = e.name.trim().toUpperCase();
          const ex = baseRootEntries.get(key);
          const sub = byH.get(e.handle);
          if (!ex) { setFate(e.handle, { k: 'keep' }); dictAdds.push({ dict: baseRoot, name: e.name, code: e.code, handle: e.handle }); continue; }
          const bsub = baseObj.get(ex.handle);
          if (sub && bsub && isDictType(sub.type) && isDictType(bsub.type)) {
            setFate(e.handle, { k: 'merge', t: ex.handle });
            const bEntries = new Map(dictEntries(bsub).map((x) => [x.name.trim().toUpperCase(), x]));
            let scaleIdx = null;
            for (const se of dictEntries(sub)) {
              const sk = se.name.trim().toUpperCase();
              const bex = bEntries.get(sk);
              if (key === 'ACAD_LAYOUT') {
                setFate(se.handle, bex ? { k: 'dedupe', t: bex.handle } : { k: 'drop' });
                continue;
              }
              if (key === 'ACAD_GROUP') {
                let nn = se.name;
                if (bex) {
                  const used = new Set([...bEntries.keys()]);
                  if (nn.charAt(0) === '*') { let q = 1; while (used.has('*A' + q)) q++; nn = '*A' + q; }
                  else nn = uniqueName(P + nn, used);
                }
                bEntries.set(nn.toUpperCase(), { name: nn, handle: se.handle });
                setFate(se.handle, { k: 'keep' });
                dictAdds.push({ dict: bsub, name: nn, code: se.code, handle: se.handle });
                continue;
              }
              if (key === 'ACAD_SCALELIST') {
                if (!scaleIdx) {
                  scaleIdx = new Map();
                  for (const x of dictEntries(bsub)) { const so = baseObj.get(x.handle); if (so) scaleIdx.set((getStr(so, 300) || '').toUpperCase(), x.handle); }
                }
                const so = byH.get(se.handle);
                const sn = so ? (getStr(so, 300) || '').toUpperCase() : '';
                if (sn && scaleIdx.has(sn)) { setFate(se.handle, { k: 'dedupe', t: scaleIdx.get(sn) }); continue; }
                const used = new Set([...bEntries.keys()]);
                let q = 0; while (used.has('A' + q)) q++;
                const nn = 'A' + q;
                bEntries.set(nn, { name: nn, handle: se.handle });
                if (sn) scaleIdx.set(sn, se.handle);
                setFate(se.handle, { k: 'keep' });
                dictAdds.push({ dict: bsub, name: nn, code: se.code, handle: se.handle });
                continue;
              }
              if (bex) setFate(se.handle, { k: 'dedupe', t: bex.handle });
              else {
                bEntries.set(sk, { name: se.name, handle: se.handle });
                setFate(se.handle, { k: 'keep' });
                dictAdds.push({ dict: bsub, name: se.name, code: se.code, handle: se.handle });
              }
            }
          } else {
            setFate(e.handle, { k: 'dedupe', t: ex.handle });
          }
        }
      } else if (root) {
        setFate(getHandle(root), { k: 'drop' });
      }

      // --- sahiplik zinciri ile kalan kararlar
      let changed = true;
      while (changed) {
        changed = false;
        for (const it of items) {
          const h = getHandle(it);
          if (!h || fate.has(h)) continue;
          const own = getOwner(it);
          if (!own || own === '0' || !byH.has(own)) { fate.set(h, { k: 'keep' }); changed = true; continue; }
          const of = fate.get(own);
          if (!of) continue;
          fate.set(h, { k: of.k === 'keep' ? 'keep' : 'drop' });
          changed = true;
        }
      }
      for (const it of items) { const h = getHandle(it); if (h && !fate.has(h)) fate.set(h, { k: 'keep' }); }

      // --- yeni handle'lar
      const newH = new Map();
      for (const [h, f] of fate) if (f.k === 'keep') newH.set(h, newHandle());
      const resolve = (v) => {
        const h = (v || '').trim().toUpperCase();
        if (!h || h === '0') return '0';
        const f = fate.get(h);
        if (!f) return '0';
        if (f.k === 'keep') return newH.get(h);
        if (f.k === 'merge' || f.k === 'dedupe') return f.t || '0';
        return '0';
      };

      // --- tutulan ogeler: handle/isaretci yeniden esleme
      const isKept = (it) => { const h = getHandle(it); return !h || (fate.get(h) || {}).k === 'keep'; };
      const remapItem = (it) => {
        const hc = handleCode(it);
        const t = it.tags;
        let hDone = false;
        const out = [t[0]];
        let depth = 0;
        for (let i = 1; i < t.length; i++) {
          const tg = t[i];
          const c = tg[0];
          if (c === 102) {
            const v = tg[1].trim();
            if (v.charAt(0) === '{') depth++; else if (v === '}') depth = Math.max(0, depth - 1);
            out.push(tg);
            continue;
          }
          if (!hDone && c === hc) { tg[1] = newH.get(tg[1].trim().toUpperCase()) || tg[1]; hDone = true; out.push(tg); continue; }
          if (isPtrCode(c)) {
            const nv = resolve(tg[1]);
            if (nv === '0' && depth > 0) continue; // 102 grubundaki kopuk isaretci
            tg[1] = nv;
          }
          out.push(tg);
        }
        it.tags = out;
        // sozluk: kopuk girisleri temizle
        if (isDictType(it.type)) {
          const tt = it.tags, cleaned = [tt[0]];
          for (let i = 1; i < tt.length; i++) {
            if (tt[i][0] === 3 && tt[i + 1] && (tt[i + 1][0] === 350 || tt[i + 1][0] === 360) && tt[i + 1][1] === '0') { i++; continue; }
            cleaned.push(tt[i]);
          }
          it.tags = cleaned;
        }
      };

      // tasima (handle degismeden once dogru grup baglami)
      const d = [dx, 0, 0];
      if (dx !== 0) {
        for (const g of translateGroups) translateItems(g.filter(isKept), d);
        for (const bn of dimBlocks) {
          const b = a.blockByName.get(bn);
          if (b) translateItems(b.ents, d);
        }
      }

      // yeniden adlandirma
      applyBlockRenames(items.filter(isKept), renames);

      // tablolar
      for (const t of doc.tables) {
        const bt = base.tables.find((x) => x.name === t.name);
        if (!bt) continue;
        const bm = baseTableRecByName.get(t.name);
        for (const r of t.records) {
          if (!isKept(r)) continue;
          remapItem(r);
          bt.records.push(r);
          bm.set(recKey(t.name, r), r);
        }
      }
      for (const br of keptBR) A.brByName.set((getStr(br, 2) || '').toUpperCase(), br);

      // bloklar
      for (const b of doc.blocks) {
        if (!isKept(b.block)) continue;
        const nb = { block: b.block, ents: b.ents.filter(isKept), end: b.end && isKept(b.end) ? b.end : null };
        remapItem(nb.block);
        for (const e of nb.ents) remapItem(e);
        if (nb.end) remapItem(nb.end);
        base.blocks.push(nb);
        baseBlocksByName.set((getStr(nb.block, 2) || '').toUpperCase(), nb);
      }

      // entity'ler
      const wrapSet = new Set();
      for (const g of wrapGroups) for (const x of g) wrapSet.add(x);
      const wrapItems = [];
      for (const e of doc.entities) {
        if (!isKept(e)) continue;
        remapItem(e);
        if (wrapSet.has(e)) wrapItems.push(e);
        else base.entities.push(e);
      }

      // desteklenmeyen tipler: ayri blok icinde dx konumuna yerlestir
      if (wrapItems.length) {
        fr.wrapped = wrapGroups.length;
        const wname = uniqueName(P + 'DIGER', usedBlockNames);
        const hBR = newHandle(), hB = newHandle(), hE = newHandle(), hI = newHandle();
        const bt = base.tables.find((x) => x.name === 'BLOCK_RECORD');
        const brItem = { type: 'BLOCK_RECORD', tags: [[0, 'BLOCK_RECORD'], [5, hBR], [330, getHandle(bt.head)], [100, 'AcDbSymbolTableRecord'], [100, 'AcDbBlockTableRecord'], [2, wname], [340, '0']] };
        if (base.version >= 'AC1018') brItem.tags.push([70, '0'], [280, '1'], [281, '0']);
        bt.records.push(brItem);
        for (const w of wrapItems) {
          const oi = ownerIndex(w);
          if (oi > 0 && getOwner(w) === A.modelBR) w.tags[oi][1] = hBR;
          const pi = tagIndex(w, 67);
          if (pi > 0) w.tags.splice(pi, 1);
        }
        base.blocks.push({
          block: { type: 'BLOCK', tags: [[0, 'BLOCK'], [5, hB], [330, hBR], [100, 'AcDbEntity'], [8, '0'], [100, 'AcDbBlockBegin'], [2, wname], [70, '0'], [10, '0.0'], [20, '0.0'], [30, '0.0'], [3, wname], [1, '']] },
          ents: wrapItems,
          end: { type: 'ENDBLK', tags: [[0, 'ENDBLK'], [5, hE], [330, hBR], [100, 'AcDbEntity'], [8, '0'], [100, 'AcDbBlockEnd']] }
        });
        base.entities.push({ type: 'INSERT', tags: [[0, 'INSERT'], [5, hI], [330, A.modelBR], [100, 'AcDbEntity'], [8, '0'], [100, 'AcDbBlockReference'], [2, wname], [10, fmtNum(dx)], [20, '0.0'], [30, '0.0']] });
        report.warnings.push(F.name + ': ' + wrapGroups.length + ' adet karmaşık nesne (ör. çok oklu yazı) "' + wname + '" bloğu içinde doğru konuma yerleştirildi.');
      }

      // nesneler
      for (const o of doc.objects) {
        if (!isKept(o)) continue;
        remapItem(o);
        base.objects.push(o);
        const h = getHandle(o);
        if (h) baseObj.set(h, o);
      }
      for (const ad of dictAdds) insertBeforeXdata(ad.dict, [[3, ad.name], [ad.code, newH.get(ad.handle) || resolve(ad.handle)]]);

      // siniflar
      for (const c of doc.classes) {
        const n = (getStr(c, 1) || '').toUpperCase();
        if (!baseClassNames.has(n)) { baseClassNames.add(n); base.classes.push(c); }
      }
    }

    // --- tablo sayaclari ve DIMSTYLE listesi
    for (const t of base.tables) {
      setTag(t.head, 70, String(t.records.length));
      if (t.name === 'DIMSTYLE') {
        const i71 = tagIndex(t.head, 71);
        if (i71 > 0) t.head.tags[i71][1] = String(t.records.length);
        const have = new Set();
        for (const tg of t.head.tags) if (tg[0] === 340) have.add(tg[1].trim().toUpperCase());
        const add = [];
        for (const r of t.records) { const h = getHandle(r); if (h && !have.has(h)) add.push([340, h]); }
        if (add.length) insertBeforeXdata(t.head, add);
      }
    }

    // --- header
    const hs = headerVarIndex(base, '$HANDSEED');
    if (hs >= 0) base.header[hs + 1][1] = hexOf(nextH);
    if (!total.empty) {
      const setPt = (name, x, y) => {
        const i = headerVarIndex(base, name);
        if (i < 0) return;
        if (base.header[i + 1]) base.header[i + 1][1] = fmtNum(x);
        if (base.header[i + 2] && base.header[i + 2][0] === 20) base.header[i + 2][1] = fmtNum(y);
      };
      setPt('$EXTMIN', total.minx, total.miny);
      setPt('$EXTMAX', total.maxx, total.maxy);
    }
    report.total = total.empty ? null : { minx: total.minx, miny: total.miny, maxx: total.maxx, maxy: total.maxy };
    return { doc: base, report };
  }

  // ==========================================================================
  // 8. ZIP (store) + XLSX + CSV
  // ==========================================================================
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function zipStore(files /* [{name, data:Uint8Array}] */) {
    const enc = new TextEncoder();
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const nameB = enc.encode(f.name);
      const crc = crc32(f.data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
      lh.setUint16(8, 0, true); lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, f.data.length, true); lh.setUint32(22, f.data.length, true);
      lh.setUint16(26, nameB.length, true); lh.setUint16(28, 0, true);
      parts.push(new Uint8Array(lh.buffer), nameB, f.data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint16(10, 0, true); ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, f.data.length, true); ch.setUint32(24, f.data.length, true);
      ch.setUint16(28, nameB.length, true); ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), nameB);
      offset += 30 + nameB.length + f.data.length;
    }
    const cdSize = central.reduce((s, p) => s + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    const all = parts.concat(central, [new Uint8Array(end.buffer)]);
    const total = all.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of all) { out.set(p, o); o += p.length; }
    return out;
  }
  function xmlEsc(s) {
    return String(s)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function colName(n) { let s = ''; n++; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

  /** Tum hucreler Metin (@) bicimli, baslik kalin, sutun genislikleri ayarli XLSX. */
  function buildXlsx(head, rows, sheetName) {
    const enc = new TextEncoder();
    const sn = xmlEsc((sheetName || 'Sayfa1').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
    const widths = head.map((h, c) => {
      let w = String(h).length;
      for (const r of rows) {
        const v = String(r[c] == null ? '' : r[c]);
        for (const line of v.split('\n')) w = Math.max(w, line.length);
      }
      return Math.min(80, Math.max(8, w + 2));
    });
    const cell = (r, c, v, s) => {
      const txt = String(v == null ? '' : v);
      return '<c r="' + colName(c) + (r + 1) + '" t="inlineStr" s="' + s + '"><is><t xml:space="preserve">' + xmlEsc(txt) + '</t></is></c>';
    };
    let sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="15"/><cols>' +
      widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1" style="1"/>').join('') +
      '</cols><sheetData>';
    sheet += '<row r="1">' + head.map((h, c) => cell(0, c, h, 2)).join('') + '</row>';
    rows.forEach((r, ri) => {
      sheet += '<row r="' + (ri + 2) + '">' + head.map((_, c) => cell(ri + 1, c, r[c], 1)).join('') + '</row>';
    });
    sheet += '</sheetData>';
    if (head.length) sheet += '<autoFilter ref="A1:' + colName(head.length - 1) + (rows.length + 1) + '"/>';
    sheet += '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>';

    const styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
      '<xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
    const workbook = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="' + sn + '" sheetId="1" r:id="rId1"/></sheets>' +
      (head.length ? '<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">\'' + sn + '\'!$A$1:$' + colName(head.length - 1) + '$' + (rows.length + 1) + '</definedName></definedNames>' : '') +
      '</workbook>';
    const files = [
      { name: '[Content_Types].xml', data: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>') },
      { name: '_rels/.rels', data: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>') },
      { name: 'xl/workbook.xml', data: enc.encode(workbook) },
      { name: 'xl/_rels/workbook.xml.rels', data: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>') },
      { name: 'xl/worksheets/sheet1.xml', data: enc.encode(sheet) },
      { name: 'xl/styles.xml', data: enc.encode(styles) }
    ];
    return zipStore(files);
  }
  function buildCsv(head, rows) {
    const esc = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const lines = [head.map(esc).join(';')].concat(rows.map((r) => head.map((_, c) => esc(r[c])).join(';')));
    return '﻿' + lines.join('\r\n') + '\r\n';
  }

  // ==========================================================================
  // 9. Onarim: LibreDWG ciktisi gibi tutarsiz DXF'leri AutoCAD'in kabul
  //    edecegi hale getirir (kopuk isaretciler, sahipsiz nesneler, eski
  //    header degiskenleri, iliskilendirme/gecmis nesneleri).
  // ==========================================================================
  const OBSOLETE_HEADER = new Set(['$AXISMODE', '$AXISUNIT']);
  // Iliskilendirme, kati gecmisi ve dinamik blok yazim nesneleri (LibreDWG bunlari
  // eksik yazar; dinamik bloklar statik gorunumleriyle (*U) korunur).
  const DROP_OBJ_RE = /^(ACDBASSOC|ACDB_ASSOC|ACDBPERSSUBENTMANAGER|ACAD_EVALUATION_GRAPH|ACSH_|ACDB_DYNAMICBLOCKPURGEPREVENTER|BLOCK(?!_RECORD)[A-Z]*(PARAMETER|GRIP|ACTION|COMPONENT|CONSTRAINT|PROPERTIESTABLE|REPRESENTATION_ACTION)|FIELD$|FIELDLIST$)/i;

  // AutoCAD sembol adlarinda gecersiz karakterler (bastaki '*' haric)
  const BAD_NAME_RE = /[<>\/\\":;?*|,=`]/;
  const NAME_REF_TABLES = { LAYER: 8, LTYPE: 6, STYLE: 7, DIMSTYLE: 3 };
  const NAME_HEADER_VARS = { LAYER: ['$CLAYER'], LTYPE: ['$CELTYPE'], STYLE: ['$TEXTSTYLE', '$DIMTXSTY'], DIMSTYLE: ['$DIMSTYLE'] };
  const DIMSTYLE_USERS = new Set(['DIMENSION', 'ARC_DIMENSION', 'LARGE_RADIAL_DIMENSION', 'LEADER', 'TOLERANCE']);

  function cleanSymbolName(name) {
    const lead = name.charAt(0) === '*' ? '*' : '';
    return lead + name.slice(lead.length).replace(/\|/g, '$0$').replace(/[<>\/\\":;?*,=`]/g, '_');
  }

  /**
   * Xref'e bagimli ("XREF|AD") veya gecersiz karakterli sembol adlarini,
   * AutoCAD BIND gibi "XREF$0$AD" bicimine cevirir; tum ad referanslarini gunceller.
   */
  function fixSymbolNames(doc, rep, keepValidXref) {
    const isEntityLike = new Set();
    for (const b of doc.blocks) { isEntityLike.add(b.block); for (const e of b.ents) isEntityLike.add(e); if (b.end) isEntityLike.add(b.end); }
    for (const e of doc.entities) isEntityLike.add(e);
    const entityItems = [...isEntityLike];
    const xs = (it) => xdataStart(it);
    const renameCode = (it, code, map, onlyFirst) => {
      const e = xs(it);
      for (let i = 1; i < e; i++) {
        if (it.tags[i][0] !== code) continue;
        const nn = map.get(it.tags[i][1].trim().toUpperCase());
        if (nn != null) it.tags[i][1] = nn;
        if (onlyFirst) break;
      }
    };
    const headerRename = (vars, map) => {
      for (const v of vars) {
        const i = headerVarIndex(doc, v);
        if (i >= 0 && doc.header[i + 1]) {
          const nn = map.get(doc.header[i + 1][1].trim().toUpperCase());
          if (nn != null) doc.header[i + 1][1] = nn;
        }
      }
    };
    const clearDepFlags = (it) => {
      const i = tagIndex(it, 70);
      if (i > 0 && i < xs(it)) {
        const f = parseInt(it.tags[i][1], 10) || 0;
        if (f & 48) it.tags[i][1] = String(f & ~48);
      }
    };
    // Dogru isaretli xref bagimli kayit: '|' tek, 70 bit 16 ve oneki bir xref blogu
    const xrefBlocks = new Set();
    for (const b of doc.blocks) if (getNum(b.block, 70, 0) & 4) xrefBlocks.add((getStr(b.block, 2) || '').toUpperCase());
    const validXrefDep = (r, name) => {
      const parts = name.split('|');
      if (parts.length !== 2 || !parts[0] || !parts[1] || BAD_NAME_RE.test(parts[0]) || BAD_NAME_RE.test(parts[1])) return false;
      return (getNum(r, 70, 0) & 16) !== 0 && xrefBlocks.has(parts[0].toUpperCase());
    };
    for (const t of doc.tables) {
      const isBR = t.name === 'BLOCK_RECORD';
      if (!isBR && !NAME_REF_TABLES[t.name]) continue;
      const used = new Set(t.records.map((r) => (getStr(r, 2) || '').toUpperCase()));
      const map = new Map();
      for (const r of t.records) {
        const i2 = tagIndex(r, 2);
        if (i2 < 0) continue;
        const name = r.tags[i2][1].trim();
        const body = name.charAt(0) === '*' ? name.slice(1) : name;
        if (!BAD_NAME_RE.test(body)) continue;
        if (keepValidXref && validXrefDep(r, name)) continue;
        let nn = cleanSymbolName(name), k = 2;
        const base = nn;
        while (used.has(nn.toUpperCase())) nn = base + '_' + (k++);
        used.add(nn.toUpperCase());
        map.set(name.toUpperCase(), nn);
        r.tags[i2][1] = nn;
        clearDepFlags(r);
        rep.renamedSymbols++;
      }
      if (!map.size) continue;
      if (isBR) {
        // blok tanimlari ve referanslari
        applyBlockRenames(entityItems, map);
        for (const b of doc.blocks) if (map.has(((getStr(b.block, 2) || '')).toUpperCase()) || [...map.values()].includes(getStr(b.block, 2))) clearDepFlags(b.block);
        continue;
      }
      const code = NAME_REF_TABLES[t.name];
      for (const it of entityItems) {
        if (code === 3 && !DIMSTYLE_USERS.has(it.type)) continue;
        renameCode(it, code, map, code !== 7);
      }
      if (t.name === 'LTYPE') {
        const lt = doc.tables.find((x) => x.name === 'LAYER');
        if (lt) for (const r of lt.records) renameCode(r, 6, map, true);
      }
      headerRename(NAME_HEADER_VARS[t.name] || [], map);
    }
  }

  /** [baslangic, bitis) : subclass isaretcisinden sonraki etiketler. */
  function subclassRange(tags, name, xe) {
    for (let i = 1; i < xe; i++) {
      if (tags[i][0] === 100 && tags[i][1].trim() === name) {
        let j = i + 1;
        while (j < xe && tags[j][0] !== 100) j++;
        return [i, j];
      }
    }
    return null;
  }

  /**
   * LibreDWG'nin AutoCAD DXF okuyucusunun reddettigi kod yerlesimlerini duzeltir:
   *  - DIMENSION: egiklik acisi (52) AcDbDimension'a ait; hizali olcude 50 yok.
   *  - SOLID/TRACE: 38 yukseklik + 2B noktalar -> 3B noktalar.
   *  - ATTRIB/ATTDEF: AcDbAttribute bolumune yazilmis 71; R2010 oncesinde 280.
   *  - MTEXT: sutunsuz (tip 0) gomulu nesne bolumu (101).
   *  - REGION/BODY: hatali AcDb3dSolid alt bolumu.
   */
  const VALID_LW = new Set([-3, -2, -1, 0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211]);
  /**
   * AcDbEntity ortak bolumundeki deger araligi disi alanlar (LibreDWG bazen
   * cop deger yazar; AutoCAD "Bad visibility value" vb. ile tum cizimi reddeder).
   * Donus: degisiklik sayisi.
   */
  function sanitizeCommon(it) {
    const t = it.tags, xe = xdataStart(it);
    // AcDbEntity bolumu: '100 AcDbEntity' ile sonraki 100 arasi
    // (isaretci yoksa ilk 100'e kadar)
    let s = 1, e = xe;
    const r = subclassRange(t, 'AcDbEntity', xe);
    if (r) { e = r[1]; } // bastan (5/330/102) AcDbEntity bolumu sonuna kadar
    else { for (let i = 1; i < xe; i++) if (t[i][0] === 100) { e = i; break; } }
    let n = 0;
    const out = [];
    for (let i = 0; i < t.length; i++) {
      if (i >= s && i < e) {
        const c = t[i][0];
        const v = parseInt(t[i][1], 10);
        let bad = false, fix = null;
        if (c === 60 || c === 67) { if (v !== 0 && v !== 1) fix = '0'; }
        else if (c === 62) { if (!(v >= 0 && v <= 257)) { const d = decodeAci(v); if (d != null) fix = String(d); else bad = true; } }
        else if (c === 370) { if (!VALID_LW.has(v)) bad = true; }
        else if (c === 284 || c === 380) { if (!(v >= 0 && v <= 3)) bad = true; }
        else if (c === 440) {
          const u = v >>> 0, kind = u >>> 24;
          if (!(kind === 1 || kind === 2 || kind === 3) || isNaN(v)) bad = true;
        } else if (c === 420) { if (isNaN(v) || v < 0 || v > 0xffffff) bad = true; }
        if (bad) { n++; continue; }
        if (fix != null) { n++; out.push([c, fix]); continue; }
      }
      out.push(t[i]);
    }
    // ATTRIB/ATTDEF: diger bolumlerde de gecersiz 60 kalmasin
    if (it.type === 'ATTRIB' || it.type === 'ATTDEF') {
      const xe2 = out.findIndex((x, i) => i > 0 && x[0] >= 1000);
      const lim = xe2 < 0 ? out.length : xe2;
      for (let i = lim - 1; i > 0; i--) {
        if (out[i][0] === 60) { const v = parseInt(out[i][1], 10); if (v !== 0 && v !== 1) { out.splice(i, 1); n++; } }
      }
    }
    if (n) it.tags = out;
    return n;
  }

  const TABLESTYLE_TEMPLATES = {"r2018":[[100,"AcDbTableStyle"],[280,"0"],[3,"Standard"],[70,"0"],[71,"0"],[40,"1.5"],[41,"1.5"],[280,"0"],[281,"0"],[7,"Standard"],[140,"4.5"],[170,"2"],[62,"0"],[63,"7"],[283,"0"],[90,"512"],[91,"0"],[1,""],[274,"-2"],[284,"1"],[64,"0"],[275,"-2"],[285,"1"],[65,"0"],[276,"-2"],[286,"1"],[66,"0"],[277,"-2"],[287,"1"],[67,"0"],[278,"-2"],[288,"1"],[68,"0"],[279,"-2"],[289,"1"],[69,"0"],[7,"Standard"],[140,"6.0"],[170,"5"],[62,"0"],[63,"7"],[283,"0"],[90,"512"],[91,"0"],[1,""],[274,"-2"],[284,"1"],[64,"0"],[275,"-2"],[285,"1"],[65,"0"],[276,"-2"],[286,"1"],[66,"0"],[277,"-2"],[287,"1"],[67,"0"],[278,"-2"],[288,"1"],[68,"0"],[279,"-2"],[289,"1"],[69,"0"],[7,"Standard"],[140,"4.5"],[170,"5"],[62,"0"],[63,"7"],[283,"0"],[90,"512"],[91,"0"],[1,""],[274,"-2"],[284,"1"],[64,"0"],[275,"-2"],[285,"1"],[65,"0"],[276,"-2"],[286,"1"],[66,"0"],[277,"-2"],[287,"1"],[67,"0"],[278,"-2"],[288,"1"],[68,"0"],[279,"-2"],[289,"1"],[69,"0"]],"r2000":[[100,"AcDbTableStyle"],[3,"Standard"],[70,"0"],[71,"0"],[40,"1.5"],[41,"1.5"],[280,"0"],[281,"0"],[7,"Standard"],[140,"4.5"],[170,"2"],[62,"0"],[63,"7"],[283,"0"],[274,"-2"],[284,"1"],[64,"0"],[275,"-2"],[285,"1"],[65,"0"],[276,"-2"],[286,"1"],[66,"0"],[277,"-2"],[287,"1"],[67,"0"],[278,"-2"],[288,"1"],[68,"0"],[279,"-2"],[289,"1"],[69,"0"],[7,"Standard"],[140,"6.0"],[170,"5"],[62,"0"],[63,"7"],[283,"0"],[274,"-2"],[284,"1"],[64,"0"],[275,"-2"],[285,"1"],[65,"0"],[276,"-2"],[286,"1"],[66,"0"],[277,"-2"],[287,"1"],[67,"0"],[278,"-2"],[288,"1"],[68,"0"],[279,"-2"],[289,"1"],[69,"0"],[7,"Standard"],[140,"4.5"],[170,"5"],[62,"0"],[63,"7"],[283,"0"],[274,"-2"],[284,"1"],[64,"0"],[275,"-2"],[285,"1"],[65,"0"],[276,"-2"],[286,"1"],[66,"0"],[277,"-2"],[287,"1"],[67,"0"],[278,"-2"],[288,"1"],[68,"0"],[279,"-2"],[289,"1"],[69,"0"]]};

  /** LibreDWG'nin CMC (0xC3......) olarak yazdigi ACI renklerini cozer; gecersizse null. */
  function decodeAci(v) {
    if (v >= 0 && v <= 257) return v;
    const u = v >>> 0, m = u >>> 24;
    if (m === 0xC3) return u & 0xff;
    if (m === 0xC0) return 256;
    if (m === 0xC1) return 0;
    return null;
  }

  /** DIMSTYLE renkleri (176-178) ve LAYER rengi (62: +-1..255). */
  function fixTableColors(doc, rep) {
    const ds = doc.tables.find((x) => x.name === 'DIMSTYLE');
    if (ds) for (const r of ds.records) for (const tg of r.tags) {
      if (tg[0] >= 176 && tg[0] <= 178) {
        const v = parseInt(tg[1], 10);
        if (!(v >= 0 && v <= 256)) { const d = decodeAci(v); tg[1] = String(d != null && d <= 256 ? d : 0); rep.normalizedEntities++; }
      }
    }
    const lt = doc.tables.find((x) => x.name === 'LAYER');
    if (lt) for (const r of lt.records) {
      const i = tagIndex(r, 62);
      if (i < 0) continue;
      const v = parseInt(r.tags[i][1], 10);
      const a = Math.abs(v);
      if (a >= 1 && a <= 255) continue;
      let d = decodeAci(v);
      if (d == null || d < 1 || d > 255) d = 7;
      r.tags[i][1] = String(v < 0 ? -d : d);
      rep.normalizedEntities++;
    }
  }

  /**
   * LibreDWG TABLESTYLE'i R2010+ ic bicimiyle (TABLEFORMAT_BEGIN...) yazar; AutoCAD
   * DXF okuyucusu bunu kabul etmez. AutoCAD'in kendi DXF bicimine (sablon) cevrilir;
   * kenar boslugu ve yazi yuksekligi korunur.
   */
  function fixTableStyle(o, doc) {
    const t = o.tags;
    if (!t.some((x) => (x[0] === 1 || x[0] === 300 || x[0] === 309) && /FORMAT_BEGIN|CELLSTYLE_BEGIN|CELLMARGIN_BEGIN/.test(x[1]))) return false;
    const i100 = t.findIndex((x) => x[0] === 100 && x[1].trim() === 'AcDbTableStyle');
    if (i100 < 0) return false;
    const name = getStr(o, 3) || 'Standard';
    let margins = [], heights = [], inMargin = false;
    for (const x of t) {
      const v = x[1].trim();
      if (/CELLMARGIN_BEGIN/.test(v)) { inMargin = true; continue; }
      if (/CELLMARGIN_END/.test(v)) { inMargin = false; continue; }
      if (inMargin && x[0] === 40) margins.push(parseFloat(v));
      if (x[0] === 144) heights.push(parseFloat(v));
    }
    const m = margins.find((v) => v > 0) || 1.5;
    const h = heights.find((v) => v > 0) || m * 3;
    const tpl = (doc.version >= 'AC1021' ? TABLESTYLE_TEMPLATES.r2018 : TABLESTYLE_TEMPLATES.r2000).map((x) => [x[0], x[1]]);
    const st = doc.tables.find((x) => x.name === 'STYLE');
    const styleName = st && st.records.some((r) => (getStr(r, 2) || '').toUpperCase() === 'STANDARD') ? 'Standard'
      : (st && st.records.length ? (getStr(st.records[0], 2) || 'Standard') : 'Standard');
    let k140 = 0;
    for (const x of tpl) {
      if (x[0] === 3) x[1] = name;
      else if (x[0] === 40 || x[0] === 41) x[1] = fmtNum(m);
      else if (x[0] === 7) x[1] = styleName;
      else if (x[0] === 140) { x[1] = fmtNum(k140 === 1 ? h * 4 / 3 : h); k140++; }
    }
    o.tags = t.slice(0, i100).concat(tpl).concat(t.slice(xdataStart(o)));
    return true;
  }

  /** Ilk 210/220/230 (extrusion/normal) birim vektor degilse duzeltir. */
  function normalizeExtrusion(it) {
    const t = it.tags, xe = xdataStart(it);
    const i = tagIndex(it, 210);
    if (i < 0 || i >= xe || !t[i + 1] || t[i + 1][0] !== 220 || !t[i + 2] || t[i + 2][0] !== 230) return 0;
    const v = [0, 1, 2].map((k) => parseFloat(t[i + k][1]));
    const L = Math.hypot(v[0], v[1], v[2]);
    if (v.every(isFinite) && Math.abs(L - 1) < 1e-6) return 0;
    const n = (v.every(isFinite) && L > 1e-9 && L < 1e100) ? v.map((x) => x / L) : [0, 0, 1];
    for (let k = 0; k < 3; k++) t[i + k][1] = fmtNum(n[k]);
    return 1;
  }

  /** TEXT/ATTRIB/ATTDEF hizalama ve bayrak alanlarini gecerli araliga ceker. */
  function sanitizeText(it) {
    if (it.type !== 'TEXT' && it.type !== 'ATTRIB' && it.type !== 'ATTDEF') return 0;
    const t = it.tags, xe = xdataStart(it);
    let n = 0, sub = '';
    const clamp = (i, ok, def) => {
      const v = parseInt(t[i][1], 10);
      if (!ok(v)) { t[i][1] = String(def); n++; }
    };
    for (let i = 1; i < xe; i++) {
      const c = t[i][0];
      if (c === 100) { sub = t[i][1].trim(); continue; }
      if (c === 101) break; // gomulu MTEXT
      if (c === 71 && sub === 'AcDbText') clamp(i, (v) => v === 0 || v === 2 || v === 4 || v === 6, 0);
      else if (c === 72 && sub === 'AcDbText') clamp(i, (v) => v >= 0 && v <= 5, 0);
      else if (c === 73 && it.type === 'TEXT' && sub === 'AcDbText') clamp(i, (v) => v >= 0 && v <= 3, 0);
      else if (c === 74 && it.type !== 'TEXT') clamp(i, (v) => v >= 0 && v <= 3, 0);
      else if (c === 70 && (sub === 'AcDbAttribute' || sub === 'AcDbAttributeDefinition')) clamp(i, (v) => v >= 0 && v <= 15, 0);
    }
    return n;
  }

  function normalizeEntity(it, version, rep) {
    if (sanitizeCommon(it) + sanitizeText(it) + normalizeExtrusion(it)) rep.normalizedEntities++;
    const t = it.tags;
    let xe = xdataStart(it);
    let changed = false;
    if (/DIMENSION$/.test(it.type)) {
      // AcDbDimension: zorunlu olcu tipi (70) eksikse alt siniflardan turet;
      // 12 noktasi (klon yerlesimi) 3B olsun.
      const dm = subclassRange(t, 'AcDbDimension', xe);
      if (dm && it.type === 'DIMENSION') {
        const has = (c) => { for (let i = dm[0] + 1; i < dm[1]; i++) if (t[i][0] === c) return i; return -1; };
        const i12 = has(12);
        if (i12 > 0 && t[i12 + 1] && t[i12 + 1][0] === 22 && !(t[i12 + 2] && t[i12 + 2][0] === 32)) {
          t.splice(i12 + 2, 0, [32, '0.0']);
          dm[1]++;
          changed = true;
        }
        if (has(70) < 0) {
          const subs = new Set(t.filter((x) => x[0] === 100).map((x) => x[1].trim()));
          let ty = 0;
          if (subs.has('AcDbRotatedDimension')) ty = 0;
          else if (subs.has('AcDbAlignedDimension')) ty = 1;
          else if (subs.has('AcDb2LineAngularDimension')) ty = 2;
          else if (subs.has('AcDbDiametricDimension')) ty = 3;
          else if (subs.has('AcDbRadialDimension')) ty = 4;
          else if (subs.has('AcDb3PointAngularDimension')) ty = 5;
          else if (subs.has('AcDbOrdinateDimension')) ty = 6;
          let at = dm[1];
          for (let i = dm[0] + 1; i < dm[1]; i++) if ([1, 71, 72, 41, 42, 73, 74, 75, 3].indexOf(t[i][0]) >= 0) { at = i; break; }
          t.splice(at, 0, [70, String(ty)]);
          changed = true;
        }
      }
      xe = xdataStart(it);
      const al = subclassRange(t, 'AcDbAlignedDimension', xe);
      if (al) {
        const rot = subclassRange(t, 'AcDbRotatedDimension', xe);
        const remove = new Set();
        let oblique = null, rotation = null;
        for (let i = al[0] + 1; i < al[1]; i++) {
          if (t[i][0] === 52) { oblique = t[i][1]; remove.add(i); }
          else if (t[i][0] === 50 && !rot) { if (oblique == null) oblique = t[i][1]; remove.add(i); }
        }
        if (rot) for (let i = rot[0] + 1; i < rot[1]; i++) {
          if (t[i][0] === 52) { oblique = t[i][1]; remove.add(i); }
          else if (t[i][0] === 50) { rotation = t[i][1]; remove.add(i); }
        }
        if (remove.size) {
          const out = [];
          for (let i = 0; i < t.length; i++) {
            if (remove.has(i)) continue;
            if (rot && i === rot[0] && rotation != null) out.push([50, rotation]);
            out.push(t[i]);
          }
          if (oblique != null && Math.abs(parseFloat(oblique) || 0) > 1e-12) {
            const tmp = { type: it.type, tags: out };
            const dm = subclassRange(out, 'AcDbDimension', xdataStart(tmp));
            if (dm && !out.slice(dm[0], dm[1]).some((x) => x[0] === 52)) {
              let at = dm[1];
              for (let i = dm[0] + 1; i < dm[1]; i++) if (out[i][0] === 53 || out[i][0] === 51 || out[i][0] === 210) { at = i; break; }
              out.splice(at, 0, [52, oblique]);
            }
          }
          it.tags = out;
          changed = true;
        }
      }
    } else if (it.type === 'SOLID' || it.type === 'TRACE') {
      const i38 = tagIndex(it, 38);
      if (i38 > 0 && i38 < xe) {
        const z = t[i38][1];
        const out = [];
        for (let i = 0; i < t.length; i++) {
          if (i === i38) continue;
          out.push(t[i]);
          const c = t[i][0];
          if (i < xe && c >= 20 && c <= 23 && !(t[i + 1] && t[i + 1][0] === c + 10)) out.push([c + 10, z]);
        }
        it.tags = out;
        changed = true;
      }
    } else if (it.type === 'ATTRIB' || it.type === 'ATTDEF') {
      const name = it.type === 'ATTRIB' ? 'AcDbAttribute' : 'AcDbAttributeDefinition';
      const r = subclassRange(t, name, xe);
      if (r) {
        // Kilit konumu (R2010+: bolumdeki ikinci 280) sonrasindaki kuyruk, LibreDWG'nin
        // cok satirli oznitelik (gomulu MTEXT) cozumlemesidir ve cogunlukla cop deger
        // icerir. Ozniteligi tek satirliya cevirip yazinin tamamini kod 1'e aliriz.
        const p280 = [];
        for (let i = r[0] + 1; i < r[1]; i++) if (t[i][0] === 280) p280.push(i);
        let cut = -1;
        if (version >= 'AC1024' && p280.length >= 2) cut = p280[1] + 1;
        else {
          for (let i = r[0] + 1; i < r[1]; i++) {
            if ([280, 2, 3, 70, 73, 74].indexOf(t[i][0]) < 0) { cut = i; break; }
          }
        }
        const remove = new Set();
        let embText = null;
        if (cut > 0 && cut < r[1]) {
          let inEmb = false, cont = '';
          for (let i = cut; i < r[1]; i++) {
            remove.add(i);
            const c = t[i][0];
            if (c === 101) { inEmb = true; continue; }
            if (inEmb && c === 3) cont += t[i][1];
            else if (inEmb && c === 1 && embText == null) embText = cont + t[i][1];
          }
        }
        if (version < 'AC1024') for (const i of p280) remove.add(i);
        const lim = cut > 0 ? cut : r[1];
        for (let i = r[0] + 1; i < lim; i++) {
          if (t[i][0] === 73) {
            const v = parseInt(t[i][1], 10);
            if (!(v >= 0 && v <= 255)) { t[i][1] = '0'; changed = true; }
          }
        }
        if (remove.size) {
          if (embText != null) {
            const plain = stripMtext(embText).split('\n').map((s) => s.trim()).filter(Boolean).join(' ');
            if (plain && !/[\u0000-\u001f]/.test(plain)) {
              const tr = subclassRange(t, 'AcDbText', xe);
              if (tr) for (let i = tr[0] + 1; i < tr[1]; i++) if (t[i][0] === 1) { t[i][1] = plain; break; }
            }
          }
          // cok satirli ozniteligin bayraklari da bozuk cozulur (AutoCAD: 0)
          if (embText != null) for (let i = r[0] + 1; i < lim; i++) if (t[i][0] === 70) t[i][1] = '0';
          it.tags = t.filter((_, i) => !remove.has(i));
          changed = true;
        }
      }
    } else if (it.type === 'MTEXT') {
      let i101 = -1;
      for (let i = 1; i < xe; i++) if (t[i][0] === 101) { i101 = i; break; }
      if (i101 > 0) {
        let colType = 0;
        for (let i = i101 + 1; i < xe; i++) if (t[i][0] === 71) { colType = parseInt(t[i][1], 10) || 0; break; }
        if (colType === 0) { it.tags = t.slice(0, i101).concat(t.slice(xe)); changed = true; }
        else {
          // AutoCAD bicimi: gomulu bolumde 10 = yazi yonu, 11 = ekleme noktasi.
          // LibreDWG ikisini ters yazar; ayrica negatif sutun yuksekligi (46) gecersiz.
          const pt = (code, from, to) => { for (let i = from; i < to; i++) if (t[i][0] === code && t[i + 1] && t[i + 1][0] === code + 10) return i; return -1; };
          const e10 = pt(10, i101 + 1, xe), e11 = pt(11, i101 + 1, xe);
          const m10 = pt(10, 1, i101);
          if (e10 > 0 && e11 > 0 && m10 > 0) {
            const P3 = (i) => [parseFloat(t[i][1]), parseFloat(t[i + 1][1]), t[i + 2] && t[i + 2][0] === t[i][0] + 20 ? parseFloat(t[i + 2][1]) : 0];
            const a10 = P3(e10), a11 = P3(e11), ins = P3(m10);
            const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6 * Math.max(1, Math.hypot(q[0], q[1]));
            if (near(a10, ins) && Math.abs(Math.hypot(a11[0], a11[1], a11[2]) - 1) < 1e-3) {
              for (let k = 0; k < 3; k++) {
                if (t[e10 + k] && t[e11 + k] && t[e10 + k][0] === 10 + 10 * k && t[e11 + k][0] === 11 + 10 * k) {
                  const tmp = t[e10 + k][1]; t[e10 + k][1] = t[e11 + k][1]; t[e11 + k][1] = tmp;
                }
              }
              changed = true;
            }
          }
          for (let i = i101 + 1; i < xe; i++) if (t[i][0] === 46 && parseFloat(t[i][1]) < 0) { t[i][1] = '0.0'; changed = true; }
        }
      }
    } else if (it.type === 'LEADER' || it.type === 'VIEWPORT') {
      // AutoCAD bos (0) baglantilari yazmaz: LEADER 340, VIEWPORT 340/345/346/332/333/361
      const codes = it.type === 'LEADER' ? [340] : [340, 345, 346, 332, 333, 361];
      const n0 = t.length;
      it.tags = t.filter((x, i) => !(i > 0 && i < xe && codes.indexOf(x[0]) >= 0 && x[1].trim() === '0'));
      if (it.tags.length !== n0) changed = true;
    } else if (it.type === 'WIPEOUT' || it.type === 'IMAGE') {
      // AutoCAD sirasi: ... 283, 290, 360, 71, 91, 14...; cokgen kirpma kapali (ilk nokta sonda tekrar)
      const sub = subclassRange(t, it.type === 'WIPEOUT' ? 'AcDbWipeout' : 'AcDbRasterImage', xe);
      if (sub) {
        let seg = t.slice(sub[0] + 1, sub[1]);
        const i290 = seg.findIndex((x) => x[0] === 290);
        const i14 = seg.findIndex((x) => x[0] === 14);
        if (i290 > 0 && i14 >= 0 && i290 > i14) {
          const tg = seg.splice(i290, 1)[0];
          let at = seg.findIndex((x) => x[0] === 360 || x[0] === 71 || x[0] === 91);
          if (at < 0) at = seg.findIndex((x) => x[0] === 14);
          seg.splice(at, 0, tg);
          changed = true;
        }
        const ty = seg.find((x) => x[0] === 71);
        const i91 = seg.findIndex((x) => x[0] === 91);
        const verts = [];
        seg.forEach((x, k) => { if (x[0] === 14 && seg[k + 1] && seg[k + 1][0] === 24) verts.push(k); });
        if (ty && parseInt(ty[1], 10) === 2 && i91 >= 0 && verts.length >= 3 && parseInt(seg[i91][1], 10) === verts.length) {
          const f = verts[0], l = verts[verts.length - 1];
          const same = Math.abs(parseFloat(seg[f][1]) - parseFloat(seg[l][1])) < 1e-12 && Math.abs(parseFloat(seg[f + 1][1]) - parseFloat(seg[l + 1][1])) < 1e-12;
          if (!same) {
            seg.splice(l + 2, 0, [14, seg[f][1]], [24, seg[f + 1][1]]);
            seg[i91][1] = String(verts.length + 1);
            changed = true;
          }
        }
        if (changed) it.tags = t.slice(0, sub[0] + 1).concat(seg, t.slice(sub[1]));
      }
    } else if (it.type === 'REGION' || it.type === 'BODY') {
      const r = subclassRange(t, 'AcDb3dSolid', xe);
      if (r) { it.tags = t.slice(0, r[0]).concat(t.slice(r[1])); changed = true; }
    }
    if (changed) rep.normalizedEntities++;
  }

  /**
   * LTYPE dash ogelerinin (74: 2=yazi, 4=sekil) 340 stil referansi kayipsa:
   * sekil icin 'ltypeshp.shx' sekil dosyasi stili olusturulur, yazi icin Standard.
   */
  function fixLinetypeStyles(doc, live, rep) {
    const lt = doc.tables.find((x) => x.name === 'LTYPE');
    const st = doc.tables.find((x) => x.name === 'STYLE');
    if (!lt || !st) return;
    let shpH = null;
    const std = st.records.find((r) => (getStr(r, 2) || '').toUpperCase() === 'STANDARD') || st.records[0];
    const stdH = std ? getHandle(std) : null;
    const newHandle = () => {
      let mx = 0n;
      for (const h of live) { const v = parseHex(h); if (v > mx) mx = v; }
      const hs = headerVar(doc, '$HANDSEED');
      if (hs) { const v = parseHex(hs.trim()); if (v > mx + 1n) mx = v - 1n; }
      const nh = hexOf(mx + 1n);
      live.add(nh);
      const i = headerVarIndex(doc, '$HANDSEED');
      if (i >= 0) doc.header[i + 1][1] = hexOf(mx + 2n);
      return nh;
    };
    const shapeStyle = () => {
      if (shpH) return shpH;
      const ex = st.records.find((r) => (getNum(r, 70, 0) & 1) && /ltypeshp/i.test(getStr(r, 3) || ''));
      if (ex) { shpH = getHandle(ex); return shpH; }
      shpH = newHandle();
      st.records.push({ type: 'STYLE', tags: [[0, 'STYLE'], [5, shpH], [330, getHandle(st.head)], [100, 'AcDbSymbolTableRecord'],
        [100, 'AcDbTextStyleTableRecord'], [2, ''], [70, '1'], [40, '0.0'], [41, '1.0'], [50, '0.0'], [71, '0'], [42, '2.5'], [3, 'ltypeshp.shx'], [4, '']] });
      setTag(st.head, 70, String(st.records.length));
      return shpH;
    };
    for (const r of lt.records) {
      let lastFlag = 0;
      for (const tg of r.tags) {
        if (tg[0] === 74) lastFlag = parseInt(tg[1], 10) || 0;
        else if (tg[0] === 340) {
          const h = tg[1].trim().toUpperCase();
          if (h !== '0' && live.has(h)) continue;
          if (lastFlag & 4) { tg[1] = shapeStyle(); rep.fixedLinetypes = (rep.fixedLinetypes || 0) + 1; }
          else if ((lastFlag & 2) && stdH) { tg[1] = stdH; rep.fixedLinetypes = (rep.fixedLinetypes || 0) + 1; }
        }
      }
    }
  }

  /**
   * opts.light = true: AutoCAD'in urettigi saglam DXF'ler icin (birlestirme ciktisi).
   *   Yalnizca gecersiz sembol adlari (dogru isaretli xref adlari korunur) ve kopuk
   *   isaretciler temizlenir; dinamik blok / iliskilendirme nesnelerine ve entity
   *   kodlarina dokunulmaz.
   * Varsayilan (tam): LibreDWG ciktisi icin tum duzeltmeler.
   */
  function repairDoc(doc, opts) {
    const light = !!(opts && opts.light);
    const rep = { droppedObjects: 0, droppedPointers: 0, droppedHeaderVars: 0, droppedComments: 0, renamedSymbols: 0, normalizedEntities: 0 };
    fixSymbolNames(doc, rep, light);
    // ayni adli CLASS kayitlari (LibreDWG bazen cift yazar)
    {
      const seen = new Set();
      const n0 = doc.classes.length;
      doc.classes = doc.classes.filter((c) => { const k = (getStr(c, 1) || '').toUpperCase(); if (seen.has(k)) return false; seen.add(k); return true; });
      rep.droppedClasses = n0 - doc.classes.length;
    }
    if (!light) {
      for (const e of doc.entities) normalizeEntity(e, doc.version, rep);
      for (const b of doc.blocks) for (const e of b.ents) normalizeEntity(e, doc.version, rep);
      for (const o of doc.objects) {
        if (o.type === 'TABLESTYLE' && fixTableStyle(o, doc)) rep.normalizedEntities++;
        if (o.type === 'MLEADERSTYLE') {
          const n0 = o.tags.length, xe = xdataStart(o);
          o.tags = o.tags.filter((x, i) => !(i < xe && (x[0] === 341 || x[0] === 343) && x[1].trim() === '0'));
          if (o.tags.length !== n0) rep.normalizedEntities++;
        }
      }
      fixTableColors(doc, rep);
    }
    // eski header degiskenleri
    const h = doc.header, nh = [];
    for (let i = 0; i < h.length;) {
      if (h[i][0] === 9 && OBSOLETE_HEADER.has(h[i][1].trim())) {
        i++;
        while (i < h.length && h[i][0] !== 9) i++;
        rep.droppedHeaderVars++;
        continue;
      }
      nh.push(h[i]);
      i++;
    }
    doc.header = nh;

    const allItems = () => {
      const out = [];
      for (const t of doc.tables) { out.push(t.head); for (const r of t.records) out.push(r); }
      for (const b of doc.blocks) { out.push(b.block); for (const e of b.ents) out.push(e); if (b.end) out.push(b.end); }
      for (const e of doc.entities) out.push(e);
      for (const o of doc.objects) out.push(o);
      return out;
    };
    // 999 yorumlari
    for (const it of allItems()) {
      const n = it.tags.length;
      it.tags = it.tags.filter((t) => t[0] !== 999);
      rep.droppedComments += n - it.tags.length;
    }
    // iliskilendirme / kati gecmisi nesneleri + sahipsiz nesneler (tekrarli)
    let live = new Set();
    for (const it of allItems()) { const hh = getHandle(it); if (hh) live.add(hh); }
    let objs = doc.objects.filter((o) => {
      if (!light && DROP_OBJ_RE.test(o.type)) { live.delete(getHandle(o)); rep.droppedObjects++; return false; }
      return true;
    });
    let changed = true;
    while (changed) {
      changed = false;
      objs = objs.filter((o) => {
        const own = getOwner(o);
        if (own && own !== '0' && !live.has(own)) { live.delete(getHandle(o)); rep.droppedObjects++; changed = true; return false; }
        return true;
      });
    }
    doc.objects = objs;
    live = new Set();
    for (const it of allItems()) { const hh = getHandle(it); if (hh) live.add(hh); }

    // karmasik cizgi tiplerinin kayip sekil/yazi stilleri
    if (!light) fixLinetypeStyles(doc, live, rep);

    // kopuk isaretciler
    const dead = (v) => { const x = (v || '').trim().toUpperCase(); return x !== '' && x !== '0' && !live.has(x); };
    for (const it of allItems()) {
      const t = it.tags, out = [t[0]];
      const isDict = isDictType(it.type);
      let grp = -1; // out icindeki acik 102 grubunun indeksi
      for (let i = 1; i < t.length; i++) {
        const c = t[i][0];
        if (c === 102) {
          const v = t[i][1].trim();
          if (v.charAt(0) === '{') { grp = out.length; out.push(t[i]); continue; }
          if (v === '}' && grp >= 0) {
            if (out.length === grp + 1) { out.length = grp; grp = -1; continue; } // bos grup
            grp = -1; out.push(t[i]); continue;
          }
        }
        if (isDict && c === 3 && t[i + 1] && (t[i + 1][0] === 350 || t[i + 1][0] === 360) && dead(t[i + 1][1])) {
          i++; rep.droppedPointers++; continue;
        }
        if (isPtrCode(c) && dead(t[i][1])) {
          rep.droppedPointers++;
          if (grp >= 0) continue;
          out.push([c, '0']);
          continue;
        }
        out.push(t[i]);
      }
      it.tags = out;
    }
    return rep;
  }

  // ==========================================================================
  const api = {
    repairDoc,
    decodeDxfBytes, decodeDxfString, parseDxf, writeDxf, analyze, planExtents,
    extractHgm, hgmTable, wcToRegex, mergeDocs, buildXlsx, buildCsv, zipStore, crc32,
    _internal: { getHandle, getOwner, getStr, getNum, groupEntities, pointRoles, translateItem, fmtNum, Box, groupExtents }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.CadCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
