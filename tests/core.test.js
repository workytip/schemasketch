// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
['i18n', 'schema', 'dbml', 'sql', 'laravel', 'groups', 'layout', 'zip'].forEach((f) => require(`../js/${f}.js`));
const D = globalThis.DBV;
const col = (s, t, c) => D.findColumn(D.findTable(s, t), c);
const refs = (s) => s.refs.map((r) => `${r.from.table}.${r.from.columns} ${r.kind} ${r.to.table}.${r.to.columns} ${r.onDelete}`.trim());
const mig = (up) => [{ name: 'a.php', text: `<?php return new class { public function up(): void { ${up} } public function down() { Schema::dropIfExists('users'); } };` }];

test('mysqldump', () => {
  const { schema: s } = D.parseSQL(`-- dump; with a semicolon
/*!40101 SET NAMES utf8 */;
CREATE TABLE \`users\` (
  \`id\` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  \`role\` enum('a,b','it''s') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'a,b' COMMENT 'x (y)',
  \`active\` tinyint(1) NOT NULL DEFAULT '1',
  \`created_at\` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`), UNIQUE KEY \`users_role_unique\` (\`role\`(20))
) ENGINE=InnoDB COMMENT='people';
CREATE TABLE \`posts\` (\`id\` int NOT NULL, \`user_id\` bigint unsigned DEFAULT NULL, KEY \`k\` (\`user_id\`),
  CONSTRAINT \`f\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE SET NULL);`);
  assert.deepEqual(col(s, 'users', 'id'), D.column('id', 'bigint unsigned', { pk: true, ai: true }));
  assert.deepEqual(col(s, 'users', 'role'), D.column('role', "enum('a,b','it''s')", { unique: true, default: "'a,b'", note: 'x (y)' }));
  assert.equal(col(s, 'users', 'created_at').default, 'CURRENT_TIMESTAMP');
  assert.equal(D.findTable(s, 'users').note, 'people');
  assert.deepEqual(refs(s), ['posts.user_id many users.id set null']);
});

test('phpMyAdmin dump adds keys in ALTER TABLE', () => {
  const { schema: s } = D.parseSQL('CREATE TABLE `a` (`id` int(11) NOT NULL, `b_id` int(11)); CREATE TABLE b (id int);' +
    'ALTER TABLE `a` ADD PRIMARY KEY (`id`), ADD KEY `x` (`b_id`); ALTER TABLE `a` MODIFY `id` int(11) NOT NULL AUTO_INCREMENT; ALTER TABLE `a` ADD CONSTRAINT `z` FOREIGN KEY (`b_id`) REFERENCES `b` (`id`);');
  assert.ok(col(s, 'a', 'id').pk && col(s, 'a', 'id').ai);
  assert.equal(s.refs.length, 1);
});

test('pg_dump', () => {
  const { schema: s } = D.parseSQL(`CREATE TYPE public.mood AS ENUM ('sad', 'ok');
CREATE TABLE public.users (id bigint NOT NULL, mood public.mood DEFAULT 'ok'::public.mood, n character varying(50) DEFAULT 'x'::character varying NOT NULL, at timestamp(0) without time zone, tags text[]);
CREATE TABLE public.p (id serial PRIMARY KEY, u bigint REFERENCES public.users(id) ON DELETE CASCADE ON UPDATE NO ACTION NOT NULL);
ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);
ALTER TABLE ONLY public.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);`);
  assert.ok(col(s, 'users', 'id').pk && col(s, 'users', 'id').ai);
  assert.equal(col(s, 'users', 'mood').type, "enum('sad','ok')");
  assert.deepEqual(col(s, 'users', 'n'), D.column('n', 'varchar(50)', { default: "'x'" }));
  assert.equal(col(s, 'users', 'at').type, 'timestamp(0)');
  assert.equal(col(s, 'users', 'tags').type, 'text[]');
  assert.equal(col(s, 'p', 'u').nullable, false);
  assert.deepEqual(refs(s), ['p.u many users.id cascade']);
});

test('laravel migration', () => {
  const { schema: s, warnings } = D.parseLaravel(mig(`
    // Schema::create('ghost', fn (Blueprint $table) => $table->id());
    Schema::create('categories', function (Blueprint $table) { $table->id(); });
    Schema::create('users', function (Blueprint $table) {
      $table->id(); $table->string('email', 100)->unique(); $table->datetime('seen')->nullable();
      $table->foreignId('category_id')->nullable()->constrained()->nullOnDelete();
      $table->foreignIdFor(User::class, 'manager_id')->constrained('users');
      $table->enum('state', ['on', 'off'])->default('on'); $table->boolean('ok')->default(false);
      $table->decimal('price', 10, 2); $table->nullableMorphs('owner'); $table->timestamps(); $table->softDeletes();
      $table->string('old');
    });
    Schema::table('users', function (Blueprint $table) { $table->string('phone')->after('email'); $table->dropColumn(['old']); });`));
  assert.deepEqual(warnings, []);
  assert.deepEqual(D.findTable(s, 'users').columns.map((c) => c.name), ['id', 'email', 'phone', 'seen', 'category_id', 'manager_id', 'state', 'ok', 'price', 'owner_type', 'owner_id', 'created_at', 'updated_at', 'deleted_at']);
  assert.equal(col(s, 'users', 'seen').type, 'datetime');
  assert.equal(s.tables.length, 2);
  assert.deepEqual(refs(s), ['users.category_id many categories.id set null', 'users.manager_id many users.id']);
});

test('dynamic PHP is reported, not guessed', () => {
  const { warnings } = D.parseLaravel(mig("Schema::create($prefix . 'x', function (Blueprint $table) { $table->id(); });"));
  assert.equal(warnings.length, 1);
});

test('dbml', () => {
  const { schema: s } = D.parseDBML(`Enum st { on\n off [note: 'x'] }
Table public.users as U [headercolor: #123456] { id int [pk, increment] // c
  st st [default: 'on']
  note varchar [note: 'a, b: } c']
}
Table profiles { user_id int [pk, ref: - U.id]
 a int
 b int
 indexes { (a, b) [unique, name: "ab"] } }
Table x { a int
 b int
 u int }
Ref { x.(a, b) > profiles.(a, b) [delete: cascade] }
Ref: U.id < x.u`);
  assert.equal(col(s, 'users', 'st').type, "enum('on','off')");
  assert.equal(col(s, 'users', 'note').note, 'a, b: } c');
  assert.deepEqual(refs(s), ['profiles.user_id one users.id', 'x.a,b many profiles.a,b cascade', 'x.u many users.id']);
});

test('dbml errors carry the line', () => {
  assert.throws(() => D.parseDBML('Table a {\n id int\n}\nRef: a.id > b.id'), (e) => e.line === 4);
  assert.throws(() => D.parseDBML('Table a {\n id int\n oops\n}'), (e) => e.line === 3);
  assert.throws(() => D.parseDBML('Table a {\n id int'), (e) => e.line === 1);
});

const RICH = `Table a [headercolor: #aabbcc] {
  id "bigint unsigned" [pk, increment]
  b_id "bigint unsigned"
  kind "enum('x','it''s')" [not null, default: 'it\\'s', note: 'back\\\\slash']
  n int [not null, default: 0]
  at timestamp [default: \`CURRENT_TIMESTAMP\`]
  Note: 'hello'
}
Table b { id "bigint unsigned" [pk, increment]
 a_id "bigint unsigned" [not null, unique]
}
Table piv { a_id "bigint unsigned"
 b_id "bigint unsigned"
 indexes { (a_id, b_id) [pk] }
}
TableGroup "my group" [color: #112233] {
 a
 b
}
Ref: a.b_id > b.id [delete: set null]
Ref: b.a_id - a.id [delete: cascade, update: cascade]
Ref: piv.a_id > a.id
Ref: piv.b_id > b.id`;

test('round trips, including a circular reference', () => {
  const s = D.parseDBML(RICH).schema, sort = (x) => refs(x).sort();
  assert.deepEqual(D.parseDBML(D.toDBML(s)).schema, s);
  for (const back of [D.parseSQL(D.toSQL(s, 'mysql')).schema, D.parseSQL(D.toSQL(s, 'postgres')).schema, D.parseLaravel(D.toLaravel(s)).schema]) {
    assert.deepEqual(sort(back), sort(s));
    assert.deepEqual(D.pkColumns(D.findTable(back, 'piv')), ['a_id', 'b_id']);
    assert.equal(col(back, 'a', 'kind').default, "'it''s'");
  }
  assert.equal(D.toLaravel(s).length, 4);
});

test('layout gives every table a place with no overlap', () => {
  const s = D.parseDBML(RICH + '\nTable lone { id int }').schema, size = (t) => ({ w: 200, h: 40 + 26 * t.columns.length });
  D.layout(s, size);
  s.tables.forEach((a, i) => s.tables.slice(i + 1).forEach((b) => assert.ok(a.x + 200 <= b.x || b.x + 200 <= a.x || a.y + size(a).h <= b.y || b.y + size(b).h <= a.y, a.name + '/' + b.name)));
});

test('rename keeps relations', () => {
  const s = D.parseDBML(RICH).schema;
  D.renameTable(s, 'a', 'z'); D.renameColumn(s, 'z', 'id', 'key');
  assert.ok(refs(s).includes('piv.a_id many z.key'));
});

test('identity column has no default', () => {
  const { schema: s } = D.parseSQL('CREATE TABLE a (id bigint NOT NULL GENERATED BY DEFAULT AS IDENTITY, n int DEFAULT 3)');
  assert.deepEqual([col(s, 'a', 'id').ai, col(s, 'a', 'id').default, col(s, 'a', 'n').default], [true, null, '3']);
});

test('auto grouping separates clusters joined only through a hub', () => {
  const s = D.parseDBML(`Table users { id int [pk] }
${['shop:orders,items,products', 'blog:posts,comments,tags'].map((x) => { const [a, b, c] = x.split(':')[1].split(','); return `Table ${a} { id int [pk]\n user_id int [ref: > users.id] }\nTable ${b} { id int [pk]\n p int [ref: > ${a}.id]\n user_id int [ref: > users.id] }\nTable ${c} { id int [pk]\n p int [ref: > ${a}.id]\n user_id int [ref: > users.id] }`; }).join('\n')}
Table cache { k int }
Table jobs { k int }`).schema;
  D.autoGroup(s);
  const g = (n) => D.findTable(s, n).group;
  assert.ok(g('orders') && g('orders') === g('items') && g('items') === g('products'));
  assert.ok(g('posts') === g('comments') && g('posts') !== g('orders'));
  assert.equal(g('cache'), 'system');
  const size = () => ({ w: 200, h: 100 });
  D.layout(s, size);
  const boxes = s.groups.map((x) => D.groupBox(s, x, size));
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)));
});

test('grouping a missing table is an error; old diagrams are upgraded', () => {
  assert.throws(() => D.parseDBML('Table a { id int }\nTableGroup g {\n a\n zz\n}'), (e) => e.line === 4);
  assert.deepEqual(D.tidyGroups({ tables: [{ name: 'a' }], refs: [] }).groups, []);
});

test('every message has an Arabic translation with the same values', () => {
  const fs = require('node:fs'), dir = `${__dirname}/../`, vars = (s) => [...new Set(s.match(/\{\d/g) || [])].sort().join();
  for (const f of fs.readdirSync(dir + 'js').filter((x) => x !== 'i18n.js')) {
    const src = fs.readFileSync(dir + 'js/' + f, 'utf8');
    for (const m of src.matchAll(/D\.t\((?:[^'()]*(?:\([^()]*\))?[^'()]*\? )?'((?:[^'\\]|\\.)*)'/g)) assert.ok(D.AR[m[1]], `${f}: ${m[1]}`);
    assert.doesNotMatch(src, /\p{Script=Arabic}/u, f);
  }
  for (const [en, ar] of Object.entries(D.AR)) assert.equal(vars(en), vars(ar), en);
  assert.equal(D.t('{0|table|tables}', 1) + D.t('{0|table|tables}', 2), '1 table2 tables');
});
