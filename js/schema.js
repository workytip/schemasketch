/* Shared schema model + string helpers. Every file attaches to the global DBV,
   so the tool runs from file:// (ES modules do not) and also loads in Node. */
(function (root) {
  const D = (root.DBV = root.DBV || {});

  D.emptySchema = () => ({ tables: [], refs: [], groups: [] });
  D.table = (name, o) => ({ name, x: null, y: null, color: '', note: '', group: '', columns: [], indexes: [], ...o });
  D.column = (name, type, o) => ({
    name, type: type || 'varchar(255)', pk: false, ai: false, nullable: false,
    unique: false, default: null, note: '', ...o,
  });
  /* `from` is always the side holding the foreign key. kind: many | one | m2m */
  D.ref = (fromTable, fromCols, toTable, toCols, o) => ({
    from: { table: fromTable, columns: [].concat(fromCols) },
    to: { table: toTable, columns: [].concat(toCols || []) },
    kind: '', onDelete: '', onUpdate: '', ...o,
  });

  D.findTable = (s, name) => s.tables.find((t) => t.name === name);
  D.findColumn = (t, name) => t && t.columns.find((c) => c.name === name);
  D.clone = (v) => JSON.parse(JSON.stringify(v));
  D.isPk = (t, col) => {
    const c = D.findColumn(t, col);
    return !!(c && c.pk) || t.indexes.some((i) => i.pk && i.columns.includes(col));
  };
  D.pkColumns = (t) => {
    const idx = t.indexes.find((i) => i.pk);
    return idx ? idx.columns.slice() : t.columns.filter((c) => c.pk).map((c) => c.name);
  };

  D.renameTable = (s, oldName, newName) => {
    const t = D.findTable(s, oldName);
    if (!t) return;
    t.name = newName;
    for (const r of s.refs) for (const e of [r.from, r.to]) if (e.table === oldName) e.table = newName;
  };
  D.renameColumn = (s, table, oldName, newName) => {
    const t = D.findTable(s, table);
    const c = D.findColumn(t, oldName);
    if (!c) return;
    c.name = newName;
    const swap = (a) => a.map((n) => (n === oldName ? newName : n));
    t.indexes.forEach((i) => (i.columns = swap(i.columns)));
    for (const r of s.refs) for (const e of [r.from, r.to]) if (e.table === table) e.columns = swap(e.columns);
  };
  D.dropTable = (s, name) => {
    s.tables = s.tables.filter((t) => t.name !== name);
    s.refs = s.refs.filter((r) => r.from.table !== name && r.to.table !== name);
  };
  D.dropColumn = (s, table, name) => {
    const t = D.findTable(s, table);
    if (!t) return;
    t.columns = t.columns.filter((c) => c.name !== name);
    t.indexes = t.indexes.filter((i) => !i.columns.includes(name));
    s.refs = s.refs.filter((r) => ![r.from, r.to].some((e) => e.table === table && e.columns.includes(name)));
  };

  /* Normalise after a parse: fill implied columns, drop broken refs, infer cardinality. */
  D.finish = (s, warnings) => {
    const seen = new Set();
    for (const t of s.tables) {
      // A single-column primary/unique index is the same thing as the column flag.
      t.indexes = t.indexes.filter((i) => {
        const c = i.columns.length === 1 && D.findColumn(t, i.columns[0]);
        if (c && i.pk) { c.pk = true; return false; }
        if (c && i.unique) { c.unique = true; return false; }
        return true;
      });
      const pks = t.columns.filter((c) => c.pk);
      if (pks.length > 1) {
        if (!t.indexes.some((i) => i.pk)) t.indexes.unshift({ columns: pks.map((c) => c.name), pk: true, unique: false, name: '' });
        pks.forEach((c) => (c.pk = false));
      }
      t.columns.forEach((c) => { if (D.isPk(t, c.name)) c.nullable = false; });
    }
    s.refs = s.refs.filter((r) => {
      const a = D.findTable(s, r.from.table);
      const b = D.findTable(s, r.to.table);
      const label = `${r.from.table}.${r.from.columns.join(',')} → ${r.to.table}`;
      if (!a || !b) { warnings.push(D.t('Relation dropped, table missing: {0}', label)); return false; }
      if (!r.to.columns.length) {
        const pk = D.pkColumns(b);
        r.to.columns = pk.length ? pk : ['id'];
      }
      if (r.from.columns.length !== r.to.columns.length ||
          !r.from.columns.every((c) => D.findColumn(a, c)) || !r.to.columns.every((c) => D.findColumn(b, c))) {
        warnings.push(D.t('Relation dropped, column missing: {0}.{1}', label, r.to.columns.join(',')));
        return false;
      }
      const key = JSON.stringify([r.from, r.to]);
      if (seen.has(key)) return false;
      seen.add(key);
      if (!r.kind) r.kind = D.inferKind(a, r.from.columns);
      return true;
    });
    return s;
  };
  D.inferKind = (t, cols) => {
    const same = (list) => list.length === cols.length && cols.every((c) => list.includes(c));
    const single = cols.length === 1 && D.findColumn(t, cols[0]);
    return (single && single.unique) || same(D.pkColumns(t)) || t.indexes.some((i) => i.unique && same(i.columns)) ? 'one' : 'many';
  };

  /* Merge `incoming` into `base`; same-named tables are replaced but keep their place. */
  D.merge = (base, incoming) => {
    const names = new Set(incoming.tables.map((t) => t.name));
    base.refs = base.refs.filter((r) => !names.has(r.from.table));
    for (const t of incoming.tables) {
      const i = base.tables.findIndex((x) => x.name === t.name);
      if (i < 0) base.tables.push(t);
      else base.tables[i] = { ...t, x: base.tables[i].x, y: base.tables[i].y, color: t.color || base.tables[i].color, group: t.group || base.tables[i].group };
    }
    for (const g of incoming.groups) if (!base.groups.some((x) => x.name === g.name)) base.groups.push(g);
    base.refs.push(...incoming.refs);
    return base;
  };

  /* Relations implied by naming (user_id → users.id) that are not declared. */
  D.suggestRefs = (s) => {
    const out = [];
    for (const t of s.tables) for (const c of t.columns) {
      const m = /^(.+)_id$/.exec(c.name);
      if (!m || s.refs.some((r) => r.from.table === t.name && r.from.columns.includes(c.name))) continue;
      if (D.findColumn(t, m[1] + '_type')) continue; // polymorphic
      const target = D.findTable(s, D.plural(m[1])) || D.findTable(s, m[1]) || (m[1] === 'parent' ? t : null);
      if (target && D.findColumn(target, 'id')) out.push(D.ref(t.name, c.name, target.name, 'id', { kind: D.inferKind(t, [c.name]) }));
    }
    return out;
  };

  /* ---------- words ---------- */
  const IRREGULAR = { person: 'people', child: 'children', man: 'men', woman: 'women', foot: 'feet', tooth: 'teeth', mouse: 'mice', goose: 'geese' };
  const SAME = new Set(['equipment', 'information', 'series', 'species', 'money', 'news', 'fish', 'sheep', 'data', 'metadata', 'feedback', 'media', 'staff', 'software', 'hardware', 'content_metadata']);
  D.plural = (w) => {
    const i = w.lastIndexOf('_') + 1;
    const head = w.slice(0, i), last = w.slice(i);
    if (SAME.has(last)) return w;
    if (IRREGULAR[last]) return head + IRREGULAR[last];
    if (/(quiz)$/.test(last)) return w + 'zes';
    if (/[^aeiou]y$/.test(last)) return w.slice(0, -1) + 'ies';
    if (/(ss|sh|ch|x|z|us)$/.test(last)) return w + 'es';
    if (/sis$/.test(last)) return w.slice(0, -2) + 'es';
    if (/s$/.test(last)) return w;
    return w + 's';
  };
  D.snake = (w) => w.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').toLowerCase();

  /* ---------- scanning (quote and bracket aware) ---------- */
  D.skipString = (s, i) => {
    const q = s[i];
    for (i++; i < s.length; i++) {
      if (s[i] === '\\' && q !== '`') i++;
      else if (s[i] === q) return i;
    }
    return s.length;
  };
  D.matchClose = (s, i) => {
    let depth = 0;
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === "'" || c === '"' || c === '`') i = D.skipString(s, i);
      else if (c === '(' || c === '[' || c === '{') depth++;
      else if ((c === ')' || c === ']' || c === '}') && --depth === 0) return i;
    }
    return -1;
  };
  D.splitTop = (s, sep) => {
    const out = [];
    let start = 0, depth = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === "'" || c === '"' || c === '`') i = D.skipString(s, i);
      else if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      else if (c === sep && depth === 0) { out.push(s.slice(start, i)); start = i + 1; }
    }
    out.push(s.slice(start));
    return out.map((x) => x.trim()).filter(Boolean);
  };

  /* Defaults are stored as SQL expressions: 'text', 0, true, CURRENT_TIMESTAMP, now() */
  D.normDefault = (v) => {
    if (v === null || v === undefined) return null;
    v = String(v).trim();
    if (!v || /^null$/i.test(v)) return null;
    if (/^-?\d+(\.\d+)?$/.test(v) || /^(true|false)$/i.test(v) || /^'[\s\S]*'$/.test(v)) return v;
    if (/^"[\s\S]*"$/.test(v)) return D.sqlString(v.slice(1, -1));
    if (/^current_(timestamp|date|time)\b/i.test(v) || /^\(?[\w.]+\s*\(.*\)$/.test(v) || /^\(.*\)$/.test(v)) return v;
    return D.sqlString(v);
  };
  D.sqlString = (v) => "'" + String(v).replace(/'/g, "''") + "'";
  D.unquoteSql = (v) => v.slice(1, -1).replace(/''/g, "'").replace(/\\(['"\\])/g, '$1');

  /* Referenced tables first. Returns { order, deferred } – deferred refs close a cycle. */
  D.topo = (s) => {
    const state = {}, order = [], deferred = new Set();
    const visit = (t) => {
      state[t.name] = 1;
      for (const r of s.refs) {
        if (r.kind === 'm2m' || r.from.table !== t.name || r.to.table === t.name) continue;
        const st = state[r.to.table];
        if (st === 1) deferred.add(r);
        else if (!st) visit(D.findTable(s, r.to.table));
      }
      state[t.name] = 2;
      order.push(t);
    };
    s.tables.forEach((t) => state[t.name] || visit(t));
    return { order, deferred };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
