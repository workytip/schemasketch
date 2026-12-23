/* Laravel migrations: static reader (no PHP is executed) and writer. */
(function (root) {
  const D = root.DBV;

  function stripPhp(src) {
    let out = '';
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (c === "'" || c === '"') { const e = D.skipString(src, i); out += src.slice(i, e + 1); i = e; }
      else if ((c === '/' && src[i + 1] === '/') || (c === '#' && src[i + 1] !== '[')) { while (i < src.length && src[i] !== '\n') i++; out += '\n'; }
      else if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 1; out += ' '; }
      else out += c;
    }
    return out;
  }

  /* Literal value of a PHP argument, or { unknown } when it needs PHP to resolve. */
  function value(a, vars) {
    a = a.trim();
    let m;
    if (/^'(?:[^'\\]|\\.)*'$/.test(a) || /^"(?:[^"\\$]|\\.)*"$/.test(a)) return a.slice(1, -1).replace(/\\(['"\\])/g, '$1');
    if (/^-?\d[\d_]*(\.\d+)?$/.test(a)) return Number(a.replace(/_/g, ''));
    if (/^(true|false)$/i.test(a)) return /^true$/i.test(a);
    if (/^null$/i.test(a)) return null;
    if ((a[0] === '[' && D.matchClose(a, 0) === a.length - 1) || /^array\s*\(/.test(a)) {
      return D.splitTop(a.slice(a.search(/[[(]/) + 1, -1), ',').map((x) => value(x.replace(/^[^=]*=>\s*/, ''), vars));
    }
    if ((m = /^\\?([\w\\]+)::class$/.exec(a))) return { cls: m[1].split('\\').pop() };
    if ((m = /^(?:\\?DB::raw|new\s+\\?(?:\w+\\)*Expression)\s*\(([\s\S]*)\)$/.exec(a))) { const v = value(m[1], vars); return typeof v === 'string' ? { raw: v } : { unknown: a }; }
    if ((m = /\?\?\s*('[^']*'|"[^"]*")\)?$/.exec(a))) return m[1].slice(1, -1);
    if ((m = /^\$\w+\[\s*['"]([\w.]+)['"]\s*\]$/.exec(a)) || (m = /^config\(\s*['"]([\w.\-]+)['"]\s*\)$/.exec(a))) {
      // spatie/laravel-permission style: $tableNames['roles'], config('x.table_names.roles')
      const k = m[1].split('.').pop();
      return { model_morph_key: 'model_id', team_foreign_key: 'team_id' }[k] || k;
    }
    if ((m = /^config\(\s*['"][^'"]+['"]\s*,\s*(['"][^'"]*['"])\s*\)$/.exec(a))) return m[1].slice(1, -1);
    if ((m = /^\$(?:this->)?(\w+)$/.exec(a)) || (m = /^(?:self|static)::(\w+)$/.exec(a))) if (m[1] in vars) return vars[m[1]];
    return { unknown: a };
  }

  function args(str, vars) {
    const list = [];
    list.named = {};
    for (const a of D.splitTop(str, ',')) {
      const m = /^(\w+)\s*:(?!:)\s*([\s\S]+)$/.exec(a);
      if (m) list.named[m[1]] = value(m[2], vars);
      else list.push(value(a, vars));
    }
    return list;
  }

  /* $table->a(..)->b(..) starting right after the variable name */
  function chain(src, i, vars) {
    const calls = [];
    for (let m; (m = /^\s*\??->\s*(\w+)\s*\(/.exec(src.slice(i, i + 400))); ) {
      const open = i + m[0].length - 1, close = D.matchClose(src, open);
      if (close < 0) break;
      calls.push({ fn: CANON[m[1].toLowerCase()] || m[1], args: args(src.slice(open + 1, close), vars) });
      i = close + 1;
    }
    return calls;
  }

  const TS = (a) => (a[1] > 0 ? `(${a[1]})` : '');
  const uint = (t) => () => t + ' unsigned';
  const T = {
    char: (a) => `char(${a[1] ?? 255})`, string: (a) => `varchar(${a[1] ?? a.named.length ?? 255})`,
    tinyText: 'tinytext', text: 'text', mediumText: 'mediumtext', longText: 'longtext',
    integer: 'int', tinyInteger: 'tinyint', smallInteger: 'smallint', mediumInteger: 'mediumint', bigInteger: 'bigint',
    unsignedInteger: uint('int'), unsignedTinyInteger: uint('tinyint'), unsignedSmallInteger: uint('smallint'), unsignedMediumInteger: uint('mediumint'), unsignedBigInteger: uint('bigint'),
    foreignId: uint('bigint'), foreignUuid: 'uuid', foreignUlid: 'ulid',
    decimal: (a) => `decimal(${a[1] ?? a.named.total ?? 8},${a[2] ?? a.named.places ?? 2})`, unsignedDecimal: (a) => `decimal(${a[1] ?? 8},${a[2] ?? 2}) unsigned`,
    float: 'float', double: 'double', boolean: 'boolean', date: 'date', dateTime: (a) => 'datetime' + TS(a), dateTimeTz: (a) => 'datetime' + TS(a),
    time: 'time', timeTz: 'time', timestamp: (a) => 'timestamp' + TS(a), timestampTz: (a) => 'timestamp' + TS(a), year: 'year',
    json: 'json', jsonb: 'jsonb', binary: 'blob', uuid: 'uuid', ulid: 'ulid', ipAddress: 'varchar(45)', macAddress: 'varchar(17)',
    geometry: 'geometry', geography: 'geography', point: 'point', polygon: 'polygon', lineString: 'linestring', vector: (a) => `vector(${a[1] ?? 1536})`,
  };
  const DEFAULT_NAME = { uuid: 'uuid', ulid: 'ulid', ipAddress: 'ip_address', macAddress: 'mac_address' };
  const INC = { id: 'bigint', bigIncrements: 'bigint', increments: 'int', integerIncrements: 'int', mediumIncrements: 'mediumint', smallIncrements: 'smallint', tinyIncrements: 'tinyint' };
  // PHP method names are case-insensitive: datetime() is dateTime().
  const CANON = Object.fromEntries([...Object.keys(T), ...Object.keys(INC), 'nullable', 'default', 'constrained', 'references', 'on', 'onDelete', 'onUpdate',
    'cascadeOnDelete', 'nullOnDelete', 'useCurrent', 'foreignIdFor', 'rememberToken', 'dropColumn', 'softDeletes'].map((k) => [k.toLowerCase(), k]));
  const isName = (v) => typeof v === 'string' && v !== '';

  D.parseLaravel = (files) => {
    files = files.slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const s = D.emptySchema(), warnings = [];
    for (const f of files) {
      const src = stripPhp(f.text), vars = {};
      for (const m of src.matchAll(/(?:\$|\bconst\s+(?:string\s+)?)(\w+)\s*=\s*([^;=][^;]*);/g)) {
        const v = value(m[2], vars);
        if (typeof v === 'string') vars[m[1]] = v;
      }
      let bodies = [...src.matchAll(/function\s+up\s*\(/g)].map((m) => { const o = src.indexOf('{', m.index); return src.slice(o, D.matchClose(src, o) + 1); });
      if (!bodies.length) bodies = [src.split(/function\s+down\s*\(/)[0]];
      for (const b of bodies) run(s, b, vars, f.name, warnings);
    }
    return { schema: D.finish(s, warnings), warnings };
  };

  function run(s, src, vars, file, warnings) {
    const warn = (m) => warnings.push(`${file}: ${m}`);
    if (/DB::(statement|unprepared)\s*\(\s*['"]\s*(alter|create)\s+table/i.test(src)) warn(D.t('raw SQL (DB::statement) was not read'));
    for (const m of src.matchAll(/Schema::(?:connection\([^)]*\)\s*->\s*)?(create|table|rename|dropIfExists|drop|dropColumns)\s*\(/g)) {
      const open = m.index + m[0].length - 1, close = D.matchClose(src, open);
      if (close < 0) continue;
      const parts = D.splitTop(src.slice(open + 1, close), ',');
      const name = value(parts[0] || '', vars);
      if (!isName(name)) { warn(D.t('dynamic table name was not read: {0}', parts[0])); continue; }
      if (m[1] === 'rename') { const to = value(parts[1] || '', vars); if (isName(to)) D.renameTable(s, name, to); continue; }
      if (m[1].startsWith('drop') && m[1] !== 'dropColumns') { D.dropTable(s, name); continue; }
      if (m[1] === 'dropColumns') { [].concat(value(parts[1] || '', vars)).forEach((c) => D.dropColumn(s, name, c)); continue; }
      let t = D.findTable(s, name);
      if (!t) {
        if (m[1] === 'table') { warn(D.t('changes table "{0}", but the migration creating it is missing', name)); }
        t = D.table(name);
        s.tables.push(t);
      }
      const body = src.slice(open + 1, close), pm = /(?:function|fn)\s*\(\s*(?:[\w\\]+\s+)?\$(\w+)/.exec(body);
      if (!pm) continue;
      const re = new RegExp(`\\$${pm[1]}(?=\\s*->)`, 'g');
      re.lastIndex = pm.index + pm[0].length;
      for (let c; (c = re.exec(body)); ) blueprint(s, t, chain(body, c.index + c[0].length, vars), warn);
    }
  }

  function blueprint(s, t, calls, warn) {
    if (!calls.length) return;
    const { fn, args: a } = calls[0], mods = calls.slice(1);
    const mod = (n) => mods.find((x) => x.fn === n);
    const list = (v) => [].concat(v ?? []).filter(isName);
    const nullable = () => { const n = mod('nullable'); return !!n && n.args[0] !== false; };
    const add = (name, type, o) => {
      if (!isName(name)) { warn(D.t('dynamic column in {0} was not read', t.name)); return null; }
      const c = D.column(name, type, o), i = t.columns.findIndex((x) => x.name === name);
      if (i >= 0) {
        if (mod('change')) t.columns[i] = { ...c, pk: t.columns[i].pk, unique: t.columns[i].unique || c.unique };
        return t.columns[i];
      }
      const after = mod('after'), at = after ? t.columns.findIndex((x) => x.name === after.args[0]) : -1;
      if (mod('first')) t.columns.unshift(c);
      else if (at >= 0) t.columns.splice(at + 1, 0, c);
      else t.columns.push(c);
      return c;
    };
    const fkActions = () => {
      const o = { onDelete: '', onUpdate: '' };
      for (const x of mods) {
        const v = isName(x.args[0]) ? x.args[0].toLowerCase() : '', k = /Update$/.test(x.fn) ? 'onUpdate' : 'onDelete';
        if (x.fn === 'onDelete' || x.fn === 'onUpdate') o[k] = v;
        else if (/^(cascade|restrict|null|noAction)On(Delete|Update)$/.test(x.fn)) o[k] = { cascade: 'cascade', restrict: 'restrict', null: 'set null', noAction: 'no action' }[x.fn.split('On')[0]];
      }
      return o;
    };
    const index = (o, idxName) => o.columns.length && t.indexes.push({ pk: false, unique: false, name: isName(idxName) ? idxName : '', ...o });

    if (INC[fn]) { add(a[0] ?? 'id', INC[fn] + ' unsigned', { ai: true, pk: true }); return; }
    if (/^(nullableTimestamps|timestamps|timestampsTz|datetimes)$/.test(fn)) { ['created_at', 'updated_at'].forEach((n) => add(n, fn === 'datetimes' ? 'datetime' : 'timestamp', { nullable: true })); return; }
    if (/^softDeletes/.test(fn)) { add(a[0] ?? 'deleted_at', fn === 'softDeletesDatetime' ? 'datetime' : 'timestamp', { nullable: true }); return; }
    if (fn === 'rememberToken') { add('remember_token', 'varchar(100)', { nullable: true }); return; }
    const mo = /^(nullable)?(numeric|uuid|ulid)?morphs$/i.exec(fn);
    if (mo) {
      const n = !!mo[1];
      if (!isName(a[0])) return warn(D.t('dynamic morphs in {0} was not read', t.name));
      add(a[0] + '_type', 'varchar(255)', { nullable: n });
      add(a[0] + '_id', { uuid: 'uuid', ulid: 'ulid' }[(mo[2] || '').toLowerCase()] || 'bigint unsigned', { nullable: n });
      index({ columns: [a[0] + '_type', a[0] + '_id'] }, a[1]);
      return;
    }
    switch (fn) {
      case 'primary': index({ columns: list(a[0]), pk: true }); return;
      case 'unique': index({ columns: list(a[0]), unique: true }, a[1]); return;
      case 'index': case 'fullText': case 'spatialIndex': index({ columns: list(a[0]) }, a[1]); return;
      case 'foreign': {
        const on = mod('on')?.args[0], to = list(mod('references')?.args[0]);
        if (isName(on)) s.refs.push(D.ref(t.name, list(a[0]), on, to, fkActions()));
        else if (mod('constrained') || on) warn(D.t('dynamic foreign key in {0} was not read', t.name));
        return;
      }
      case 'comment': if (isName(a[0])) t.note = a[0]; return;
      case 'rename': if (isName(a[0])) D.renameTable(s, t.name, a[0]); return;
      case 'renameColumn': if (isName(a[1])) D.renameColumn(s, t.name, a[0], a[1]); return;
      case 'dropColumn': case 'removeColumn': (Array.isArray(a[0]) ? a[0] : a).filter(isName).forEach((c) => D.dropColumn(s, t.name, c)); return;
      case 'dropConstrainedForeignId': D.dropColumn(s, t.name, a[0]); return;
      case 'dropTimestamps': case 'dropTimestampsTz': ['created_at', 'updated_at'].forEach((c) => D.dropColumn(s, t.name, c)); return;
      case 'dropSoftDeletes': case 'dropSoftDeletesTz': D.dropColumn(s, t.name, 'deleted_at'); return;
      case 'dropRememberToken': D.dropColumn(s, t.name, 'remember_token'); return;
      case 'dropMorphs': ['_type', '_id'].forEach((x) => D.dropColumn(s, t.name, a[0] + x)); return;
      case 'dropForeign': case 'dropUnique': case 'dropIndex': case 'dropPrimary': {
        // A string is the constraint name (table_col_suffix), an array is the columns.
        const suffix = { dropForeign: 'foreign', dropUnique: 'unique', dropIndex: 'index', dropPrimary: 'primary' }[fn];
        const hit = (cols, name) => (Array.isArray(a[0]) ? cols.join() === list(a[0]).join() : isName(a[0]) ? a[0] === name || a[0] === `${t.name}_${cols.join('_')}_${suffix}` : fn === 'dropPrimary');
        if (fn === 'dropForeign') s.refs = s.refs.filter((r) => !(r.from.table === t.name && hit(r.from.columns, '')));
        else {
          t.indexes = t.indexes.filter((i) => !(hit(i.columns, i.name) && (fn === 'dropIndex' ? !i.unique && !i.pk : fn === 'dropUnique' ? i.unique : i.pk)));
          t.columns.forEach((c) => { if (hit([c.name], '')) { if (fn === 'dropUnique') c.unique = false; if (fn === 'dropPrimary') c.pk = false; } });
        }
        return;
      }
    }

    let name = a[0] ?? DEFAULT_NAME[fn], type, note = '', guessed = null;
    if (fn === 'foreignIdFor') {
      const cls = a[0]?.cls;
      if (!cls) return warn(D.t('dynamic foreignIdFor in {0} was not read', t.name));
      name = a[1] ?? a.named.column ?? D.snake(cls) + '_id';
      type = 'bigint unsigned';
      guessed = D.plural(D.snake(cls));
    } else if (fn === 'enum' || fn === 'set') {
      const vals = a[1] ?? a.named.allowed;
      if (Array.isArray(vals) && vals.length && vals.every((v) => ['string', 'number'].includes(typeof v))) type = `${fn}(${vals.map(D.sqlString).join(',')})`;
      else { type = 'varchar(255)'; note = fn + ': ' + (vals?.cls || vals?.unknown || 'dynamic'); }
    } else if (fn === 'rawColumn' || fn === 'addColumn') {
      if (fn === 'addColumn') name = a[1];
      type = fn === 'rawColumn' ? a[1] : T[a[0]] ? (typeof T[a[0]] === 'function' ? T[a[0]](['', undefined]) : T[a[0]]) : a[0];
      if (!isName(type)) return;
    } else if (T[fn]) type = typeof T[fn] === 'function' ? T[fn]([...a].length ? a : Object.assign([], { named: a.named })) : T[fn];
    else { if (!/^(engine|charset|collation|temporary|drop|after|getTable|getColumns)/.test(fn)) warn(D.t('unknown method in {0}: {1}()', t.name, fn)); return; }

    if (mod('unsigned') && !/unsigned/.test(type)) type += ' unsigned';
    const d = mod('default');
    let def = null;
    if (mod('useCurrent')) def = 'CURRENT_TIMESTAMP';
    else if (d) {
      const v = d.args[0];
      if (typeof v === 'string') def = D.sqlString(v);
      else if (typeof v === 'number' || typeof v === 'boolean') def = String(v);
      else if (v?.raw) def = D.normDefault(v.raw);
      else if (v?.unknown) note = [note, 'default: ' + v.unknown].filter(Boolean).join(' · ');
    }
    const cm = mod('comment');
    if (cm && isName(cm.args[0])) note = cm.args[0];
    const pk = mod('primary'), ai = !!mod('autoIncrement');
    const c = add(name, type, { nullable: nullable(), default: def, note, unique: !!mod('unique'), pk: !!pk || ai, ai });
    if (!c) return;
    if (mod('index') && !mod('change')) index({ columns: [c.name] }, mod('index').args[0]);
    const con = mod('constrained'), on = mod('on');
    if (con || on) {
      const target = con ? con.args[0] ?? con.args.named.table ?? guessed ?? D.plural(c.name.replace(/_(id|uuid|ulid)$/, '')) : on.args[0];
      const tc = con ? con.args[1] ?? con.args.named.column ?? 'id' : list(mod('references')?.args[0]);
      if (isName(target)) s.refs.push(D.ref(t.name, c.name, target, tc, fkActions()));
      else warn(D.t('dynamic constrained in {0}.{1} was not read', t.name, c.name));
    }
  }

  /* ---------- writer ---------- */
  const php = (v) => "'" + String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
  const arr = (a) => (a.length === 1 ? php(a[0]) : '[' + a.map(php).join(', ') + ']');

  function method(c) {
    const type = c.type.trim(), low = type.toLowerCase(), n = php(c.name);
    let m;
    if ((m = /^(enum|set)\s*\(([\s\S]*)\)$/i.exec(type))) return `${m[1].toLowerCase()}(${n}, [${D.splitTop(m[2], ',').map((v) => php(D.unquoteSql(v))).join(', ')}])`;
    m = /^([a-z0-9 _]+?)\s*(?:\(([^)]*)\))?(\s+unsigned)?$/.exec(low);
    if (!m) return `rawColumn(${n}, ${php(type)})`;
    const base = m[1].replace(/ unsigned$/, ''), p = (m[2] || '').split(',').map((x) => x.trim()).filter(Boolean), u = !!m[3] || / unsigned$/.test(m[1]);
    if (base === 'tinyint' && p[0] === '1') return `boolean(${n})`;
    const ints = { bigint: 'BigInteger', int: 'Integer', integer: 'Integer', mediumint: 'MediumInteger', smallint: 'SmallInteger', tinyint: 'TinyInteger' };
    if (ints[base]) return (u ? 'unsigned' + ints[base] : ints[base][0].toLowerCase() + ints[base].slice(1)) + `(${n})`;
    if (base === 'varchar') return `string(${n}${p[0] && p[0] !== '255' ? ', ' + p[0] : ''})`;
    if (base === 'char') return `char(${n}${p[0] ? ', ' + p[0] : ''})`;
    if (base === 'decimal' || base === 'numeric') return `decimal(${[n, ...(p.length ? [p[0], p[1] || 0] : [])].join(', ')})` + (u ? '->unsigned()' : '');
    const simple = {
      text: 'text', tinytext: 'tinyText', mediumtext: 'mediumText', longtext: 'longText', bool: 'boolean', boolean: 'boolean', date: 'date', time: 'time', year: 'year',
      json: 'json', jsonb: 'jsonb', uuid: 'uuid', ulid: 'ulid', float: 'float', real: 'float', double: 'double', 'double precision': 'double',
      blob: 'binary', tinyblob: 'binary', mediumblob: 'binary', longblob: 'binary', binary: 'binary', varbinary: 'binary', bytea: 'binary', inet: 'ipAddress', geometry: 'geometry', geography: 'geography',
    };
    if (simple[base]) return `${simple[base]}(${n})`;
    const time = { datetime: 'dateTime', timestamp: 'timestamp', timestamptz: 'timestampTz' };
    if (time[base]) return `${time[base]}(${n}${p[0] > 0 ? ', ' + p[0] : ''})`;
    return `rawColumn(${n}, ${php(type)})`;
  }
  const defaultPhp = (v) => (/^current_timestamp|^now\(/i.test(v) ? '->useCurrent()'
    : `->default(${/^'/.test(v) ? php(D.unquoteSql(v)) : /^(-?[\d.]+|true|false)$/i.test(v) ? v.toLowerCase() : `DB::raw(${php(v)})`})`);
  const onActions = (r) => {
    const f = (v, k) => (v ? { cascade: `->cascadeOn${k}()`, restrict: `->restrictOn${k}()`, 'set null': `->nullOn${k}()` }[v] : '') ?? `->on${k}(${php(v)})`;
    return f(r.onDelete, 'Delete') + (r.onUpdate === 'set null' ? "->onUpdate('set null')" : f(r.onUpdate, 'Update'));
  };
  const foreign = (r) => `$table->foreign(${arr(r.from.columns)}${longFk(r)})->references(${arr(r.to.columns)})->on(${php(r.to.table)})${onActions(r)};`;
  // MySQL caps identifiers at 64 characters; Laravel's generated name can pass that.
  const fkName = (r) => `${r.from.table}_${r.from.columns.join('_')}_foreign`;
  const longFk = (r) => (fkName(r).length > 64 ? ', ' + php(D.shortName(fkName(r))) : '');
  const wrap = (up, down, raw) => `<?php

use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
${raw ? 'use Illuminate\\Support\\Facades\\DB;\n' : ''}use Illuminate\\Support\\Facades\\Schema;

return new class extends Migration
{
    public function up(): void
    {
${up}
    }

    public function down(): void
    {
${down}
    }
};
`;

  D.toLaravel = (s, date = new Date()) => {
    const { order, deferred } = D.topo(s), files = [];
    const p2 = (n) => String(n).padStart(2, '0');
    const stamp = `${date.getFullYear()}_${p2(date.getMonth() + 1)}_${p2(date.getDate())}_`;
    const seq = () => stamp + String(files.length + 1).padStart(6, '0');
    for (const t of order) {
      const L = [], has = (n) => { const c = D.findColumn(t, n); return c && c.type === 'timestamp' && c.nullable && c.default === null && !c.note && !c.unique && !c.pk; };
      const stamps = has('created_at') && has('updated_at');
      const refs = s.refs.filter((r) => r.kind !== 'm2m' && r.from.table === t.name && !deferred.has(r)), later = [];
      for (const c of t.columns) {
        if (stamps && (c.name === 'created_at' || c.name === 'updated_at')) { if (c.name === 'created_at') L.push('$table->timestamps();'); continue; }
        if (c.name === 'deleted_at' && has('deleted_at')) { L.push('$table->softDeletes();'); continue; }
        const low = c.type.toLowerCase(), inc = c.ai && c.pk && /^(big|medium|small|tiny)?int/.exec(low);
        if (inc) {
          const k = inc[1] ? inc[1] + 'Increments' : 'increments';
          L.push((k === 'bigIncrements' ? `$table->id(${c.name === 'id' ? '' : php(c.name)})` : `$table->${k}(${php(c.name)})`) + (c.note ? `->comment(${php(c.note)})` : '') + ';');
          continue;
        }
        const mine = refs.filter((r) => r.from.columns.length === 1 && r.from.columns[0] === c.name), r = mine[0];
        const fk = { 'bigint unsigned': 'foreignId', uuid: 'foreignUuid', ulid: 'foreignUlid' }[low];
        const inline = r && fk && !longFk(r);
        let line = `$table->${inline ? `${fk}(${php(c.name)})` : method(c)}`;
        if (c.ai) line += '->autoIncrement()';
        if (c.nullable) line += '->nullable()';
        if (c.default !== null) line += defaultPhp(c.default);
        if (c.pk && !c.ai) line += '->primary()';
        if (c.unique && !c.pk) line += '->unique()';
        if (c.note) line += `->comment(${php(c.note)})`;
        if (inline) line += `->constrained(${r.to.columns[0] === 'id' ? php(r.to.table) : `${php(r.to.table)}, ${php(r.to.columns[0])}`})${onActions(r)}`;
        L.push(line + ';');
        later.push(...(inline ? mine.slice(1) : mine));
      }
      later.push(...refs.filter((r) => r.from.columns.length > 1));
      if (t.indexes.length || later.length) L.push('');
      for (const i of t.indexes) {
        const kind = i.pk ? 'primary' : i.unique ? 'unique' : 'index', auto = `${t.name}_${i.columns.join('_')}_${kind}`;
        const name = i.pk ? '' : i.name && i.name !== auto ? i.name : auto.length > 64 ? D.shortName(auto) : '';
        L.push(`$table->${kind}(${arr(i.columns)}${name ? ', ' + php(name) : ''});`);
      }
      later.forEach((r) => L.push(foreign(r)));
      if (t.note) L.push('', `$table->comment(${php(t.note)});`);
      const body = L.map((l) => (l ? '            ' + l : '')).join('\n');
      files.push({ name: `${seq()}_create_${t.name.replace(/\W+/g, '_')}_table.php`, text: wrap(`        Schema::create(${php(t.name)}, function (Blueprint $table) {\n${body}\n        });`, `        Schema::dropIfExists(${php(t.name)});`, /DB::raw/.test(body)) });
    }
    if (deferred.size) {
      const each = (f) => [...deferred].map((r) => `        Schema::table(${php(r.from.table)}, function (Blueprint $table) {\n            ${f(r)}\n        });`).join('\n\n');
      files.push({ name: `${seq()}_add_circular_foreign_keys.php`, text: wrap(each(foreign), each((r) => `$table->dropForeign(${longFk(r) ? longFk(r).slice(2) : '[' + r.from.columns.map(php).join(', ') + ']'});`)) });
    }
    return files;
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
