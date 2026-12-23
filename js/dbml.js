/* DBML (dbdiagram.io syntax) reader and writer – the text side of the editor. */
(function (root) {
  const D = root.DBV;
  const ACTIONS = ['cascade', 'restrict', 'set null', 'set default', 'no action'];

  const Q = '"(?:[^"\\\\]|\\\\.)*"';
  const IDENT = `(?:${Q}|[\\p{L}\\p{N}_$]+)`;
  const QNAME = `${IDENT}(?:\\.${IDENT})*`;
  const un = (s) => (s[0] === '"' ? s.slice(1, -1).replace(/\\(.)/g, '$1') : s);
  const parts = (s) => s.match(new RegExp(IDENT, 'gu')).map(un);
  const text = (s) => {
    s = s.trim();
    if (s.startsWith("'''")) return s.slice(3, -3).trim();
    return /^['"]/.test(s) ? s.slice(1, -1).replace(/\\(.)/g, '$1') : s;
  };

  class DbmlError extends Error {
    constructor(msg, line) { super(msg); this.line = line; }
  }

  /* Blank out comments, keeping offsets and newlines so line numbers stay right. */
  function stripComments(src) {
    let out = '';
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (src.startsWith("'''", i)) {
        const e = src.indexOf("'''", i + 3), end = e < 0 ? src.length : e + 3;
        // Fold to one ordinary string so the line-based reader sees a single value.
        const raw = src.slice(i, end);
        const body = raw.slice(3, -3).trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n\s*/g, ' ');
        out += "'" + body + "'" + '\n'.repeat((raw.match(/\n/g) || []).length);
        i = end - 1;
      } else if (c === "'" || c === '"' || c === '`') {
        const nl = src.indexOf('\n', i), e = D.skipString(src, i);
        const end = nl >= 0 && e > nl ? nl - 1 : e; // unterminated: do not eat the file
        out += src.slice(i, end + 1); i = end;
      } else if (c === '/' && src[i + 1] === '/') {
        while (i < src.length && src[i] !== '\n') i++;
        if (i < src.length) out += '\n';
      } else if (c === '/' && src[i + 1] === '*') {
        const e = src.indexOf('*/', i + 2), end = e < 0 ? src.length : e + 2;
        out += src.slice(i, end).replace(/[^\n]/g, ' '); i = end - 1;
      } else out += c;
    }
    return out;
  }

  function settings(str) {
    const o = {};
    for (const p of D.splitTop(str, ',')) {
      const m = /^([\w ]+?)\s*:\s*([\s\S]+)$/.exec(p);
      if (m) {
        const k = m[1].toLowerCase();
        if (k === 'ref') (o.refs = o.refs || []).push(m[2]);
        else o[k] = m[2].trim();
      } else o[p.toLowerCase().replace(/\s+/g, ' ')] = true;
    }
    return o;
  }

  D.parseDBML = (src) => {
    const code = stripComments(src);
    const s = D.emptySchema(), enums = {}, alias = {}, pending = [], grouped = [], warnings = [];
    const lineAt = (i) => code.slice(0, i).split('\n').length;
    const fail = (msg, i) => { throw new DbmlError(msg, lineAt(i)); };

    const endpoint = (str, pos) => {
      const m = new RegExp(`^(${QNAME})\\.\\(([^)]*)\\)$`, 'u').exec(str);
      if (m) return { table: parts(m[1]).pop(), columns: m[2].split(',').map((x) => un(x.trim())) };
      const p = new RegExp(`^${QNAME}$`, 'u').test(str) ? parts(str) : [];
      if (p.length < 2) fail(D.t('A relation end must be table.column: {0}', str), pos);
      return { table: p[p.length - 2], columns: [p[p.length - 1]] };
    };
    const addRef = (a, op, b, set, pos) => {
      const o = { onDelete: act(set.delete), onUpdate: act(set.update) };
      if (op === '<') [a, b] = [b, a];
      o.kind = op === '-' ? 'one' : op === '<>' ? 'm2m' : 'many';
      pending.push({ ref: D.ref(a.table, a.columns, b.table, b.columns, o), pos });
    };
    const act = (v) => (v && ACTIONS.includes(String(v).toLowerCase()) ? String(v).toLowerCase() : '');
    const END = `(?:${QNAME}\\.\\([^)]*\\)|${QNAME})`;
    const REL = new RegExp(`^(${END})\\s*(<>|<|>|-)\\s*(${END})\\s*(?:\\[([\\s\\S]*)\\])?$`, 'u');
    const relation = (str, pos) => {
      const m = REL.exec(str.trim());
      if (!m) fail(D.t('Cannot read relation: {0}', str.trim()), pos);
      addRef(endpoint(m[1], pos), m[2], endpoint(m[3], pos), settings(m[4] || ''), pos);
    };

    /* Yields [line, absolute offset]; joins lines while a [ or ( is still open. */
    function* lines(body, base) {
      let i = 0;
      while (i < body.length) {
        let j = i, depth = 0;
        for (; j < body.length; j++) {
          const c = body[j];
          if (c === "'" || c === '"' || c === '`') j = D.skipString(body, j);
          else if ('[({'.includes(c)) depth++;
          else if ('])}'.includes(c)) depth--;
          else if (c === '\n' && depth <= 0) break;
        }
        const raw = body.slice(i, j), t = raw.trim();
        if (t) yield [t, base + i + raw.indexOf(t[0])];
        i = j + 1;
      }
    }

    const tableBody = (t, body, base) => {
      for (const [ln, pos] of lines(body, base)) {
        let m;
        if ((m = /^note\s*:\s*([\s\S]+)$/i.exec(ln)) || (m = /^note\s*\{([\s\S]*)\}$/i.exec(ln))) { t.note = text(m[1]); continue; }
        if ((m = /^indexes\s*\{([\s\S]*)\}$/i.exec(ln))) {
          for (const [il, ip] of lines(m[1], pos)) {
            const im = new RegExp(`^(\\([^)]*\\)|${IDENT}|\`[^\`]*\`)\\s*(?:\\[([\\s\\S]*)\\])?$`, 'u').exec(il);
            if (!im) fail(D.t('Cannot read index: {0}', il), ip);
            const set = settings(im[2] || '');
            const cols = im[1].replace(/^\(|\)$/g, '').split(',').map((x) => un(x.trim())).filter((c) => !c.startsWith('`'));
            if (cols.length) t.indexes.push({ columns: cols, pk: !!set.pk, unique: !!set.unique, name: set.name ? text(set.name) : '', pos: ip });
          }
          continue;
        }
        m = new RegExp(`^(${IDENT})\\s+(${Q}|[^\\s\\[(]+(?:\\s*\\([\\s\\S]*?\\)(?=\\s*(?:\\[|$)))?(?:\\[\\])*)\\s*(?:\\[([\\s\\S]*)\\])?$`, 'u').exec(ln);
        if (!m) fail(D.t('Cannot read column (format: name type [settings]): {0}', ln), pos);
        const name = un(m[1]), set = settings(m[3] || '');
        if (D.findColumn(t, name)) fail(D.t('Duplicate column "{0}" in {1}', name, t.name), pos);
        let def = null;
        if (set.default !== undefined && set.default !== true) {
          def = /^['"]/.test(set.default) ? D.sqlString(text(set.default)) : D.normDefault(set.default.replace(/^`|`$/g, ''));
        }
        const pk = !!(set.pk || set['primary key']);
        t.columns.push(D.column(name, un(m[2]), {
          pk, ai: !!set.increment, unique: !!set.unique, nullable: !pk && !set['not null'], default: def, note: set.note ? text(set.note) : '',
        }));
        for (const r of set.refs || []) {
          const rm = /^(<>|<|>|-)\s*([\s\S]+)$/.exec(r.trim());
          if (!rm) fail(D.t('Cannot read ref: {0}', r), pos);
          addRef({ table: t.name, columns: [name] }, rm[1], endpoint(rm[2].trim(), pos), {}, pos);
        }
      }
      for (const i of t.indexes) {
        const bad = i.columns.find((c) => !D.findColumn(t, c));
        if (bad) fail(D.t('Index uses a missing column: {0}', bad), i.pos);
        delete i.pos;
      }
    };

    let i = 0;
    while (true) {
      while (i < code.length && /\s/.test(code[i])) i++;
      if (i >= code.length) break;
      const rest = code.slice(i);
      let m;
      if ((m = /^ref\b[^:{\n]*:([^\n]*)/i.exec(rest))) {
        let len = m[0].length;
        const open = m[1].indexOf('[');
        if (open >= 0) {
          const at = i + len - m[1].length + open, close = D.matchClose(code, at);
          if (close < 0) fail(D.t('Unclosed ['), at);
          len = close + 1 - i;
        }
        relation(code.slice(i + m[0].length - m[1].length, i + len), i);
        i += len;
        continue;
      }
      const kw = /^(tablegroup|tablepartial|table|ref|enum|project|note|records)\b/i.exec(rest);
      if (!kw) fail(D.t('Unexpected: {0}', rest.split('\n')[0].slice(0, 40)), i);
      const open = headerEnd(rest);
      if (open < 0) fail(D.t('Missing { after {0}', kw[1]), i);
      const close = D.matchClose(code, i + open);
      if (close < 0) fail(D.t('Missing } to close {0}', kw[1]), i);
      const head = rest.slice(kw[0].length, open).trim(), body = code.slice(i + open + 1, close), base = i + open + 1;
      const kind = kw[1].toLowerCase();
      if (kind === 'table') {
        const hm = new RegExp(`^(${QNAME})(?:\\s+as\\s+(${IDENT}))?\\s*(?:\\[([\\s\\S]*)\\])?$`, 'iu').exec(head);
        if (!hm) fail(D.t('Cannot read table name: {0}', head), i);
        const name = parts(hm[1]).pop(), set = settings(hm[3] || '');
        if (D.findTable(s, name)) fail(D.t('Duplicate table "{0}"', name), i);
        const color = /^#[0-9a-f]{3,8}$/i.test(set.headercolor || '') ? set.headercolor : '';
        const t = D.table(name, { color, note: set.note ? text(set.note) : '' });
        s.tables.push(t);
        if (hm[2]) alias[un(hm[2])] = name;
        tableBody(t, body, base);
      } else if (kind === 'enum') {
        enums[parts(head).pop()] = [...lines(body, base)].map(([l]) => un(new RegExp(`^${IDENT}`, 'u').exec(l)?.[0] || l));
      } else if (kind === 'tablegroup') {
        const gm = new RegExp(`^(${QNAME})\\s*(?:\\[([\\s\\S]*)\\])?$`, 'iu').exec(head);
        if (!gm) fail(D.t('Cannot read group name: {0}', head), i);
        const name = parts(gm[1]).pop(), color = settings(gm[2] || '').color;
        if (s.groups.some((g) => g.name === name)) fail(D.t('Duplicate group "{0}"', name), i);
        s.groups.push({ name, color: /^#[0-9a-f]{6}$/i.test(color || '') ? color : D.nextColor(s) });
        for (const [l, p] of lines(body, base)) {
          if (/^note\s*[:{]/i.test(l)) continue;
          if (!new RegExp(`^${QNAME}$`, 'u').test(l)) fail(D.t('Cannot read table name in group: {0}', l), p);
          grouped.push({ table: parts(l).pop(), group: name, pos: p });
        }
      } else if (kind === 'ref') {
        for (const [l, p] of lines(body, base)) relation(l, p);
      }
      i = close + 1;
    }

    for (const t of s.tables) for (const c of t.columns) {
      const e = enums[c.type.split('.').pop()];
      if (e) c.type = `enum(${e.map(D.sqlString).join(',')})`;
    }
    for (const { table, group, pos } of grouped) {
      const t = D.findTable(s, alias[table] || table);
      if (!t) fail(D.t('Group "{0}" lists a missing table: {1}', group, table), pos);
      t.group = group;
    }
    s.groups = s.groups.filter((g) => s.tables.some((t) => t.group === g.name));
    for (const { ref, pos } of pending) {
      for (const e of [ref.from, ref.to]) {
        e.table = alias[e.table] || e.table;
        const t = D.findTable(s, e.table);
        if (!t) fail(D.t('Relation points to a missing table: {0}', e.table), pos);
        const bad = e.columns.find((c) => !D.findColumn(t, c));
        if (bad !== undefined) fail(D.t('Column {0}.{1} does not exist', e.table, bad), pos);
      }
      s.refs.push(ref);
    }
    D.finish(s, warnings);
    return { schema: s, warnings };
  };

  /* First { outside brackets and quotes – a header can carry [note: '{'] */
  function headerEnd(str) {
    for (let i = 0; i < str.length; i++) {
      const c = str[i];
      if (c === "'" || c === '"') i = D.skipString(str, i);
      else if (c === '[') { const e = D.matchClose(str, i); if (e < 0) return -1; i = e; }
      else if (c === '{') return i;
    }
    return -1;
  }

  const id = (n) => (/^[\p{L}\p{N}_]+$/u.test(n) ? n : '"' + n.replace(/(["\\])/g, '\\$1') + '"');
  const str = (v) => "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' ') + "'";
  const def = (v) => (/^'/.test(v) ? str(D.unquoteSql(v)) : /^(-?[\d.]+|true|false)$/i.test(v) ? v : '`' + v + '`');
  const type = (v) => (/^[\w]+(\([\d, ]*\))?$/.test(v) ? v.replace(/,\s*/g, ',') : '"' + v.replace(/(["\\])/g, '\\$1') + '"');

  D.toDBML = (s) => {
    const out = [];
    for (const t of s.tables) {
      const wn = Math.max(0, ...t.columns.map((c) => id(c.name).length)), wt = Math.max(0, ...t.columns.map((c) => Math.min(24, type(c.type).length)));
      out.push(`Table ${id(t.name)}${t.color ? ` [headercolor: ${t.color}]` : ''} {`);
      for (const c of t.columns) {
        const set = [];
        if (c.pk) set.push('pk');
        if (c.ai) set.push('increment');
        if (!c.nullable && !c.pk) set.push('not null');
        if (c.unique) set.push('unique');
        if (c.default !== null) set.push('default: ' + def(c.default));
        if (c.note) set.push('note: ' + str(c.note));
        out.push(`  ${id(c.name).padEnd(wn)} ${type(c.type).padEnd(wt)}${set.length ? ` [${set.join(', ')}]` : ''}`.trimEnd());
      }
      if (t.indexes.length) {
        out.push('', '  indexes {');
        for (const i of t.indexes) {
          const set = [i.pk && 'pk', i.unique && 'unique', i.name && 'name: ' + str(i.name)].filter(Boolean);
          out.push(`    (${i.columns.map(id).join(', ')})${set.length ? ` [${set.join(', ')}]` : ''}`);
        }
        out.push('  }');
      }
      if (t.note) out.push('', `  Note: ${str(t.note)}`);
      out.push('}', '');
    }
    const end = (e) => id(e.table) + '.' + (e.columns.length > 1 ? `(${e.columns.map(id).join(', ')})` : id(e.columns[0]));
    for (const r of s.refs) {
      const set = [r.onDelete && 'delete: ' + r.onDelete, r.onUpdate && 'update: ' + r.onUpdate].filter(Boolean);
      out.push(`Ref: ${end(r.from)} ${{ one: '-', m2m: '<>' }[r.kind] || '>'} ${end(r.to)}${set.length ? ` [${set.join(', ')}]` : ''}`);
    }
    for (const g of s.groups) out.push('', `TableGroup ${id(g.name)} [color: ${g.color}] {`, ...s.tables.filter((t) => t.group === g.name).map((t) => '  ' + id(t.name)), '}');
    return out.join('\n').trimEnd() + '\n';
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
