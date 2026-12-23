/* SQL DDL reader (MySQL / PostgreSQL / SQLite dumps) and MySQL / PostgreSQL writers. */
(function (root) {
  const D = root.DBV;
  const ID = '(?:`[^`]*`|"[^"]*"|\\[[^\\]]*\\]|[\\p{L}_][\\p{L}\\p{N}_$]*)';
  const QID = `${ID}(?:\\s*\\.\\s*${ID})*`;
  const un = (s) => s.trim().replace(/^[`"[]|[`"\]]$/g, '');
  const last = (q) => un(q.match(new RegExp(ID, 'gu')).pop());
  const cols = (s) => D.splitTop(s, ',').map((c) => un(new RegExp(`^${ID}`, 'u').exec(c)?.[0] || c)); // drops prefix length / ASC
  const re = (src, f = 'iu') => new RegExp(src.replace(/QID/g, QID).replace(/\bID\b/g, ID), f);

  function statements(sql) {
    const out = [];
    let cur = '';
    for (let i = 0; i < sql.length; i++) {
      const c = sql[i];
      if (c === '-' && sql[i + 1] === '-' || c === '#') { while (i < sql.length && sql[i] !== '\n') i++; cur += '\n'; }
      else if (c === '/' && sql[i + 1] === '*') { const e = sql.indexOf('*/', i + 2); i = e < 0 ? sql.length : e + 1; cur += ' '; }
      else if (c === "'" || c === '"' || c === '`') { const e = D.skipString(sql, i); cur += sql.slice(i, e + 1); i = e; }
      else if (c === '$') {
        const m = /^\$\w*\$/.exec(sql.slice(i, i + 64));
        if (m) { const e = sql.indexOf(m[0], i + m[0].length); i = e < 0 ? sql.length : e + m[0].length - 1; }
        else cur += c;
      } else if (c === ';') { out.push(cur.trim()); cur = ''; }
      else cur += c;
    }
    out.push(cur.trim());
    return out.filter(Boolean);
  }

  const TYPE = /^(double\s+precision|character\s+varying|bit\s+varying|(?:national\s+)?(?:character|char|varchar)\b(?!\s+set)|(?:"?\w+"?\.)?"?[\p{L}_][\p{L}\p{N}_]*"?)/iu;
  function takeType(rest) {
    const m = TYPE.exec(rest);
    if (!m || /^(not|null|default|primary|unique|references|check|constraint|collate|generated)$/i.test(m[1])) return ['text', rest];
    let type = m[1].replace(/"/g, '').replace(/^\w+\./, '').replace(/\s+/g, ' ');
    rest = rest.slice(m[0].length).trimStart();
    if (rest[0] === '(') {
      const e = D.matchClose(rest, 0);
      type += rest.slice(0, e + 1);
      rest = rest.slice(e + 1);
    }
    const mod = /^(?:\s*(?:unsigned|signed|zerofill|with(?:out)?\s+time\s+zone|\[\d*\]))+/i.exec(rest);
    if (mod) { type += ' ' + mod[0].trim().replace(/\s+/g, ' '); rest = rest.slice(mod[0].length); }
    const enumList = /^(enum|set)\s*\(/i.test(type);
    if (!enumList) type = type.toLowerCase();
    type = type.replace(/^character varying/, 'varchar').replace(/^timestamp(\(\d+\))? without time zone/, 'timestamp$1')
      .replace(/^timestamp(\(\d+\))? with time zone/, 'timestamptz$1').replace(/ \[\]/g, '[]').replace(/ (signed|zerofill)/g, '')
      .replace(/^((?:big|small|medium)?int)\(\d+\)/, '$1').replace(/^tinyint\((?!1\))\d+\)/, 'tinyint');
    return [type, rest.trim()];
  }

  const TOKEN = re(`b?'(?:[^'\\\\]|\\\\.|'')*'|::\\s*(?:character varying|double precision|timestamp with(?:out)? time zone|[\\w".]+)(?:\\(\\d+\\))?(?:\\[\\])?|-?\\d+(?:\\.\\d+)?|QID|\\(|\\S`, 'giuy');
  function tokenize(s) {
    const out = [];
    let i = 0;
    while (i < s.length) {
      if (/\s/.test(s[i])) { i++; continue; }
      TOKEN.lastIndex = i;
      const m = TOKEN.exec(s);
      if (!m) { i++; continue; }
      if (m[0] === '(') {
        const e = D.matchClose(s, i), end = e < 0 ? s.length : e + 1;
        out.push(s.slice(i, end)); i = end;
      } else { if (!m[0].startsWith('::')) out.push(m[0]); i += m[0].length; }
    }
    return out;
  }

  function actions(str) {
    const get = (k) => (new RegExp(`on\\s+${k}\\s+(cascade|restrict|set\\s+null|set\\s+default|no\\s+action)`, 'i').exec(str)?.[1] || '').toLowerCase().replace(/\s+/g, ' ');
    return { onDelete: get('delete'), onUpdate: get('update') };
  }

  function columnDef(s, t, def) {
    const m = re('^(ID)\\s*').exec(def);
    if (!m) return null;
    let [type, rest] = takeType(def.slice(m[0].length));
    const c = D.column(un(m[1]), type, { nullable: true });
    if (/^(big|small)?serial\d?$/.test(type)) {
      c.type = { bigserial: 'bigint', serial8: 'bigint', smallserial: 'smallint' }[type] || 'integer';
      c.ai = true; c.nullable = false;
    }
    const tk = tokenize(rest);
    for (let i = 0; i < tk.length; i++) {
      const w = tk[i].toLowerCase(), n = (tk[i + 1] || '').toLowerCase();
      if (w === 'not' && n === 'null') { c.nullable = false; i++; }
      else if (w === 'primary') { c.pk = true; c.nullable = false; if (n === 'key') i++; }
      else if (w === 'unique') { c.unique = true; if (n === 'key') i++; }
      else if (w === 'auto_increment' || w === 'autoincrement' || w === 'identity') c.ai = true;
      else if (w === 'default' && n !== 'as') {
        let v = tk[++i] || '';
        if (/^b'/.test(v)) v = v.slice(2, -1);
        if (/^[\p{L}_]/u.test(v) && (tk[i + 1] || '')[0] === '(') v += tk[++i];
        setDefault(c, v);
      } else if (w === 'comment') c.note = D.unquoteSql(tk[++i] || "''");
      else if (w === 'on' && n === 'update') { i += 2; if ((tk[i + 1] || '')[0] === '(') i++; }
      else if (w === 'references') {
        const target = last(tk[++i]);
        const tc = (tk[i + 1] || '')[0] === '(' ? cols(tk[++i].slice(1, -1)) : [];
        s.refs.push(D.ref(t.name, c.name, target, tc, actions(tk.slice(i + 1).join(' '))));
        while (/^on$/i.test(tk[i + 1] || '')) i += /^(set|no)$/i.test(tk[i + 3] || '') ? 4 : 3;
      } else if (w === 'collate' || w === 'constraint') i++;
      else if (w === 'character' && n === 'set') i += 2;
    }
    return c;
  }
  function setDefault(c, v) {
    if (/^nextval\s*\(/i.test(v)) { c.ai = true; return; }
    c.default = /^current_timestamp|^now\(/i.test(v) ? 'CURRENT_TIMESTAMP' : D.normDefault(v);
  }

  /* Table-level constraint or key. Returns true when `def` was one. */
  function constraint(s, t, def) {
    let name = '';
    const cm = re('^constraint\\s+(ID)?\\s*(?=primary|unique|foreign|check|exclude)').exec(def);
    if (cm) { name = cm[1] ? un(cm[1]) : ''; def = def.slice(cm[0].length); }
    const group = (from) => { const a = def.indexOf('(', from); const b = D.matchClose(def, a); return [cols(def.slice(a + 1, b)), b + 1]; };
    let m;
    if (/^primary\s+key\b/i.test(def)) { t.indexes.push({ columns: group(0)[0], pk: true, unique: false, name: '' }); return true; }
    if (/^foreign\s+key\b/i.test(def)) {
      const [from, end] = group(0);
      m = re('^\\s*references\\s+(QID)\\s*').exec(def.slice(end));
      if (!m) return true;
      const after = def.slice(end + m[0].length);
      const tc = after[0] === '(' ? cols(after.slice(1, D.matchClose(after, 0))) : [];
      s.refs.push(D.ref(t.name, from, last(m[1]), tc, actions(after)));
      return true;
    }
    if ((m = re('^unique\\s*(?:key|index)?\\s*(ID)?\\s*\\(').exec(def))) { t.indexes.push({ columns: group(0)[0], pk: false, unique: true, name: m[1] ? un(m[1]) : name }); return true; }
    if ((m = re('^(?:(?:fulltext|spatial)\\s+)?(?:key|index)\\s*(ID)?\\s*(?:using\\s+\\w+\\s*)?\\(').exec(def)) || (m = re('^(?:fulltext|spatial)\\s+(ID)\\s*\\(').exec(def))) {
      // `key varchar(255)` is a column called key; an index holds names, not a length.
      const list = group(0)[0];
      if (list.every((c) => /^\d/.test(c))) return false;
      t.indexes.push({ columns: list, pk: false, unique: false, name: m[1] ? un(m[1]) : '' });
      return true;
    }
    return !!cm || /^(check|exclude|like)\b\s*[(\w]/i.test(def) && !/^\w+\s+(varchar|text|int|bool|char)/i.test(def);
  }

  D.parseSQL = (sql) => {
    const s = D.emptySchema(), warnings = [], enums = {};
    for (const st of statements(sql)) {
      let m;
      if ((m = re('^create\\s+(?:(?:global|local)\\s+)?(?:temp(?:orary)?\\s+|unlogged\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?(QID)\\s*\\(').exec(st))) {
        const open = m[0].length - 1, close = D.matchClose(st, open), name = last(m[1]);
        if (close < 0) { warnings.push(D.t('Table {0} has no closing bracket and was skipped', name)); continue; }
        if (D.findTable(s, name)) D.dropTable(s, name);
        const t = D.table(name);
        s.tables.push(t);
        const tc = /\bcomment\s*=?\s*('(?:[^'\\]|\\.|'')*')/i.exec(st.slice(close));
        if (tc) t.note = D.unquoteSql(tc[1]);
        for (const def of D.splitTop(st.slice(open + 1, close), ',')) {
          if (constraint(s, t, def)) continue;
          const c = columnDef(s, t, def);
          if (c) t.columns.push(c);
        }
      } else if ((m = re('^create\\s+type\\s+(QID)\\s+as\\s+enum\\s*(\\([\\s\\S]*\\))').exec(st))) enums[last(m[1]).toLowerCase()] = m[2];
      else if ((m = re('^create\\s+(unique\\s+)?index\\s+(?:concurrently\\s+)?(?:if\\s+not\\s+exists\\s+)?(QID)\\s+on\\s+(?:only\\s+)?(QID)\\s*(?:using\\s+\\w+\\s*)?\\(').exec(st))) {
        const t = D.findTable(s, last(m[3])), a = m[0].length - 1;
        const list = cols(st.slice(a + 1, D.matchClose(st, a)));
        if (t && list.every((c) => D.findColumn(t, c))) t.indexes.push({ columns: list, pk: false, unique: !!m[1] && !/\bwhere\b/i.test(st.slice(a)), name: last(m[2]) });
      } else if ((m = re('^comment\\s+on\\s+(table|column)\\s+(QID)\\s+is\\s+(\'[\\s\\S]*\')$').exec(st))) {
        const p = m[2].match(new RegExp(ID, 'gu')).map(un), col = m[1].toLowerCase() === 'column' && p.pop();
        const t = D.findTable(s, p.pop()), target = col ? D.findColumn(t, col) : t;
        if (target) target.note = D.unquoteSql(m[3]);
      } else if ((m = re('^alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(QID)\\s+').exec(st))) {
        const t = D.findTable(s, last(m[1]));
        if (t) D.splitTop(st.slice(m[0].length), ',').forEach((a) => alter(s, t, a));
      }
    }
    for (const t of s.tables) for (const c of t.columns) if (enums[c.type]) c.type = 'enum' + enums[c.type].replace(/'\s*,\s*'/g, "','");
    // MySQL adds an index per foreign key, named after it: noise in a diagram.
    for (const t of s.tables) t.indexes = t.indexes.filter((i) => i.unique || i.pk || !/_foreign$/.test(i.name) || !s.refs.some((r) => r.from.table === t.name && r.from.columns.join() === i.columns.join()));
    return { schema: D.finish(s, warnings), warnings };
  };

  function alter(s, t, a) {
    let m;
    if (/^add\s/i.test(a)) {
      const def = a.replace(/^add\s+/i, '');
      if (!/^column\b/i.test(def) && constraint(s, t, def)) return;
      const c = columnDef(s, t, def.replace(/^column\s+(if\s+not\s+exists\s+)?/i, ''));
      if (c && !D.findColumn(t, c.name)) t.columns.push(c);
    } else if ((m = re('^(modify|change)\\s+(?:column\\s+)?(ID)\\s+([\\s\\S]*)').exec(a))) {
      const old = un(m[2]), c = columnDef(s, t, m[1].toLowerCase() === 'modify' ? `${m[2]} ${m[3]}` : m[3]);
      const i = t.columns.findIndex((x) => x.name === old);
      if (i < 0 || !c) return;
      if (c.name !== old) D.renameColumn(s, t.name, old, c.name);
      t.columns[i] = { ...c, pk: t.columns[i].pk, unique: t.columns[i].unique };
    } else if ((m = re('^alter\\s+(?:column\\s+)?(ID)\\s+([\\s\\S]*)').exec(a))) {
      const c = D.findColumn(t, un(m[1]));
      if (!c) return;
      if (/^add\s+generated/i.test(m[2])) c.ai = true;
      else if (/^set\s+not\s+null/i.test(m[2])) c.nullable = false;
      else if (/^drop\s+not\s+null/i.test(m[2])) c.nullable = true;
      else if (/^set\s+default\s/i.test(m[2])) { const tk = tokenize(m[2]).slice(2); setDefault(c, tk[0] + ((tk[1] || '')[0] === '(' ? tk[1] : '')); }
    } else if ((m = re('^drop\\s+column\\s+(?:if\\s+exists\\s+)?(ID)').exec(a))) D.dropColumn(s, t.name, un(m[1]));
  }

  /* ---------- writers ---------- */
  const PG = [
    [/^bigint/, () => 'bigint'], [/^(integer|int|mediumint)\b/, () => 'integer'], [/^smallint/, () => 'smallint'],
    [/^tinyint\(1\)|^bool(ean)?$/, () => 'boolean'], [/^tinyint/, () => 'smallint'],
    [/^(datetime|timestamp)(\(\d+\))?$/, (m) => 'timestamp' + (m[2] || '')], [/^(tiny|medium|long)text/, () => 'text'],
    [/^((tiny|medium|long)?blob|(var)?binary(\(\d+\))?)$/, () => 'bytea'], [/^double(\(.*\))?/, () => 'double precision'],
    [/^float/, () => 'real'], [/^json$/, () => 'jsonb'], [/^year/, () => 'smallint'], [/^(enum|set)\s*\(/i, () => 'varchar(255)'],
  ];
  const MY = [
    [/^timestamptz(\(\d+\))?$/, (m) => 'timestamp' + (m[1] || '')], [/^timetz/, () => 'time'], [/^jsonb$/, () => 'json'], [/^uuid$/, () => 'char(36)'], [/^ulid$/, () => 'char(26)'],
    [/^bytea$/, () => 'longblob'], [/^double precision$/, () => 'double'], [/^real$/, () => 'float'], [/^boolean$|^bool$/, () => 'tinyint(1)'],
    [/^varchar$/, () => 'varchar(255)'], [/^inet$|^cidr$/, () => 'varchar(45)'], [/^citext$/, () => 'varchar(255)'], [/\[\]$/, () => 'json'],
  ];
  const mapType = (type, table) => {
    for (const [r, f] of table) { const m = r.exec(type.toLowerCase()); if (m) return f(m); }
    return type;
  };
  const short = (n) => (n.length > 60 ? n.slice(0, 52) + '_' + [...n].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36) : n);

  D.toSQL = (s, dialect) => {
    const pg = dialect === 'postgres';
    const q = pg ? (n) => '"' + n.replace(/"/g, '""') + '"' : (n) => '`' + n.replace(/`/g, '``') + '`';
    const list = (a) => a.map(q).join(', ');
    const lit = (v) => (pg ? v : v.replace(/\\/g, '\\\\'));
    const out = [], tail = [];
    for (const t of D.topo(s).order) {
      const rows = [];
      for (const c of t.columns) {
        let type = mapType(c.type, pg ? PG : MY), def = c.default;
        if (pg && c.ai) type = /^bigint/.test(type) ? 'bigserial' : /^smallint/.test(type) ? 'smallserial' : 'serial';
        if (pg && type === 'boolean' && def !== null) def = /^'?(1|true)'?$/i.test(def) ? 'true' : /^'?(0|false)'?$/i.test(def) ? 'false' : def;
        const p = [q(c.name), type];
        if (!c.nullable) p.push('NOT NULL');
        else if (!pg && /^timestamp/.test(type)) p.push('NULL');
        if (c.ai && !pg) p.push('AUTO_INCREMENT');
        if (def !== null) p.push('DEFAULT ' + (/^'/.test(def) ? lit(def) : !pg && /^[a-z]\w*\(/i.test(def) && !/^(now|current_timestamp)\(/i.test(def) ? `(${def})` : def));
        if (c.unique && !c.pk) p.push('UNIQUE');
        const en = pg && /^enum\s*\(([\s\S]*)\)$/i.exec(c.type);
        if (en) p.push(`CHECK (${q(c.name)} IN (${en[1]}))`);
        if (c.note) { if (pg) tail.push(`COMMENT ON COLUMN ${q(t.name)}.${q(c.name)} IS ${D.sqlString(c.note)};`); else p.push('COMMENT ' + lit(D.sqlString(c.note))); }
        rows.push('  ' + p.join(' '));
      }
      const pk = D.pkColumns(t);
      if (pk.length) rows.push(`  PRIMARY KEY (${list(pk)})`);
      for (const i of t.indexes) {
        if (i.pk) continue;
        const name = q(i.name || short(`${t.name}_${i.columns.join('_')}_${i.unique ? 'unique' : 'index'}`));
        if (i.unique) rows.push(pg ? `  CONSTRAINT ${name} UNIQUE (${list(i.columns)})` : `  UNIQUE KEY ${name} (${list(i.columns)})`);
        else if (pg) tail.push(`CREATE INDEX ${name} ON ${q(t.name)} (${list(i.columns)});`);
        else rows.push(`  KEY ${name} (${list(i.columns)})`);
      }
      if (t.note && pg) tail.push(`COMMENT ON TABLE ${q(t.name)} IS ${D.sqlString(t.note)};`);
      out.push(`CREATE TABLE ${q(t.name)} (\n${rows.join(',\n')}\n)${!pg && t.note ? ' COMMENT=' + lit(D.sqlString(t.note)) : ''};\n`);
    }
    if (tail.length) out.push(tail.join('\n') + '\n');
    const fks = s.refs.map((r) => (r.kind === 'm2m'
      ? `-- many-to-many ${r.from.table} <> ${r.to.table}: needs a pivot table`
      : `ALTER TABLE ${q(r.from.table)} ADD CONSTRAINT ${q(short(`${r.from.table}_${r.from.columns.join('_')}_foreign`))} FOREIGN KEY (${list(r.from.columns)}) REFERENCES ${q(r.to.table)} (${list(r.to.columns)})` +
        (r.onDelete ? ' ON DELETE ' + r.onDelete.toUpperCase() : '') + (r.onUpdate ? ' ON UPDATE ' + r.onUpdate.toUpperCase() : '') + ';'));
    if (fks.length) out.push(fks.join('\n') + '\n');
    return out.join('\n');
  };
  D.shortName = short;
})(typeof globalThis !== 'undefined' ? globalThis : window);
