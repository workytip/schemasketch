<?php
/* Local server for SchemaSketch: serves the page and reads the structure (never the rows)
   of a database. Runs from ./serve or from nginx (install-url.sh);
   either way it must stay reachable from this machine only. */
declare(strict_types=1);
ini_set('display_errors', '0');

$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/';
// A foreign Host header means another site is pointing its own domain at this port.
if (!preg_match('/^(127\.0\.0\.1|localhost|db-schema\.test)(:\d+)?$/', $_SERVER['HTTP_HOST'] ?? '')) {
    http_response_code(403);
    exit('Forbidden');
}

if ($path === '/api/schema' || $path === '/api/databases') {
    // Browsers cannot send this header cross-site without a preflight, which is never granted.
    if ($_SERVER['REQUEST_METHOD'] !== 'POST' || ($_SERVER['HTTP_X_DB_SCHEMA'] ?? '') !== '1') {
        reply(403, ['error' => 'Forbidden']);
    }
    try {
        $in = json_decode((string) file_get_contents('php://input'), true, 8, JSON_THROW_ON_ERROR);
        $in = is_array($in) ? $in : [];
        reply(200, $path === '/api/schema' ? ['sql' => read_schema($in)] : ['databases' => list_databases($in)]);
    } catch (Throwable $e) {
        reply(422, ['error' => $e->getMessage()]);
    }
}

if ($path === '/') $path = '/index.html';
if (!preg_match('#^/(index\.html|css/[\w.-]+\.css|js/[\w.-]+\.js)$#', $path) || !is_file(__DIR__ . $path)) {
    http_response_code(404);
    exit('Not found');
}
$types = ['html' => 'text/html', 'css' => 'text/css', 'js' => 'text/javascript'];
header('Content-Type: ' . $types[pathinfo($path, PATHINFO_EXTENSION)] . '; charset=utf-8');
header('Cache-Control: no-cache');
header("Content-Security-Policy: frame-ancestors 'none'");
readfile(__DIR__ . $path);

function reply(int $status, array $data): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    exit(json_encode($data, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE));
}

function msg(string $en, string $ar): string
{
    return ($_SERVER['HTTP_X_LANG'] ?? '') === 'ar' ? $ar : $en;
}

function field(array $in, string $k): string
{
    return is_scalar($in[$k] ?? null) ? trim((string) $in[$k]) : '';
}

/* Read-only connection to a MySQL or PostgreSQL server; $db may be empty for MySQL. */
function connect(array $in, string $db): PDO
{
    $driver = check_driver($in);
    $host = field($in, 'host') ?: '127.0.0.1';
    $port = (int) (field($in, 'port') ?: ($driver === 'mysql' ? 3306 : 5432));
    foreach ([$host, $db] as $v) if (preg_match('/[;\'\\\\\s\x00]/', $v)) throw new RuntimeException(msg('The host or database name contains a character that is not allowed.', 'فيه رمز مش مسموح في السيرفر أو اسم القاعدة.'));
    // The password is the one field not trimmed.
    $password = is_string($in['password'] ?? null) ? $in['password'] : '';
    $opt = [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 5];
    if ($driver === 'mysql') {
        $pdo = new PDO("mysql:host=$host;port=$port;charset=utf8mb4" . ($db === '' ? '' : ";dbname=$db"), field($in, 'username'), $password, $opt + [PDO::MYSQL_ATTR_LOCAL_INFILE => false]);
        $pdo->exec('SET SESSION TRANSACTION READ ONLY');
        $pdo->exec("SET SESSION sql_mode = ''"); // this session only: keeps `backticks` in SHOW CREATE
        return $pdo;
    }
    $pdo = new PDO("pgsql:host=$host;port=$port;dbname=$db;connect_timeout=5", field($in, 'username'), $password, $opt);
    $pdo->exec('SET default_transaction_read_only = on');
    return $pdo;
}

function check_driver(array $in): string
{
    $driver = field($in, 'driver');
    if (!in_array($driver, ['mysql', 'pgsql', 'sqlite'], true)) throw new RuntimeException(msg('Unsupported database type.', 'نوع قاعدة البيانات مش مدعوم.'));
    if (!in_array($driver, PDO::getAvailableDrivers(), true)) throw new RuntimeException(msg("The PHP extension pdo_$driver is not installed.", "إضافة pdo_$driver مش متثبتة في PHP."));
    return $driver;
}

/* [{name, tables}] the user can see, without the server's own databases. */
function list_databases(array $in): array
{
    if (check_driver($in) === 'mysql') {
        $pdo = connect($in, '');
        $count = $pdo->query("SELECT table_schema, COUNT(*) FROM information_schema.tables WHERE table_type = 'BASE TABLE' GROUP BY table_schema")->fetchAll(PDO::FETCH_KEY_PAIR);
        $names = array_diff($pdo->query('SHOW DATABASES')->fetchAll(PDO::FETCH_COLUMN), ['information_schema', 'performance_schema', 'mysql', 'sys']);
        return array_map(fn ($n) => ['name' => $n, 'tables' => (int) ($count[$n] ?? 0)], array_values($names));
    }
    // PostgreSQL has to connect to some database first; "postgres" is the usual one.
    try {
        $pdo = connect($in, 'postgres');
    } catch (PDOException $e) {
        if (!str_contains($e->getMessage(), 'database "postgres"')) throw $e;
        $pdo = connect($in, field($in, 'username'));
    }
    $names = $pdo->query("SELECT datname FROM pg_database WHERE NOT datistemplate AND datallowconn AND has_database_privilege(datname, 'CONNECT') ORDER BY datname")->fetchAll(PDO::FETCH_COLUMN);
    return array_map(fn ($n) => ['name' => $n, 'tables' => null], $names);
}

/* Returns DDL text; the page parses it with the same reader used for .sql files. */
function read_schema(array $in): string
{
    $driver = check_driver($in);
    $db = field($in, 'database');
    if ($db === '') throw new RuntimeException(msg('Enter the database name.', 'اكتب اسم قاعدة البيانات.'));
    if ($driver === 'sqlite') {
        if (!is_file($db)) throw new RuntimeException(msg("File not found: $db", "الملف مش موجود: $db"));
        $pdo = new PDO('sqlite:' . $db, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::SQLITE_ATTR_OPEN_FLAGS => PDO::SQLITE_OPEN_READONLY]);
        $rows = $pdo->query("SELECT sql FROM sqlite_master WHERE type IN ('table','index') AND sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type = 'index', rowid");
        return implode(";\n", $rows->fetchAll(PDO::FETCH_COLUMN));
    }

    $pdo = connect($in, $db);
    if ($driver === 'mysql') {
        $out = [];
        foreach ($pdo->query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'")->fetchAll(PDO::FETCH_NUM) as [$t]) {
            $out[] = $pdo->query('SHOW CREATE TABLE `' . str_replace('`', '``', $t) . '`')->fetch(PDO::FETCH_NUM)[1];
        }
        return implode(";\n", $out);
    }
    return pgsql_ddl($pdo, field($in, 'schema') ?: 'public');
}

function pgsql_ddl(PDO $pdo, string $schema): string
{
    $all = function (string $sql) use ($pdo, $schema): array {
        $st = $pdo->prepare($sql);
        $st->execute([$schema]);
        return $st->fetchAll(PDO::FETCH_ASSOC);
    };
    $st = $pdo->prepare('SELECT 1 FROM pg_namespace WHERE nspname = ?');
    $st->execute([$schema]);
    if (!$st->fetchColumn()) throw new RuntimeException(msg("Schema \"$schema\" does not exist.", "الـ schema \"$schema\" مش موجود."));

    $out = $tables = $names = [];
    foreach ($pdo->query("SELECT quote_ident(t.typname) AS n, string_agg(quote_literal(e.enumlabel), ', ' ORDER BY e.enumsortorder) AS v
        FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid GROUP BY t.oid, t.typname")->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $out[] = "CREATE TYPE {$r['n']} AS ENUM ({$r['v']})";
    }
    // Partitions are left out: they repeat their parent's structure.
    $rel = "n.nspname = ? AND c.relkind IN ('r','p') AND NOT c.relispartition";
    foreach ($all("SELECT c.oid, quote_ident(c.relname) AS t, quote_literal(obj_description(c.oid, 'pg_class')) AS note
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE $rel ORDER BY c.oid") as $r) {
        $names[$r['oid']] = $r['t'];
        $tables[$r['oid']] = [];
        if ($r['note'] !== null) $notes[] = "COMMENT ON TABLE {$r['t']} IS {$r['note']}";
    }
    foreach ($all("SELECT c.oid, quote_ident(a.attname) AS col, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull::int AS nn,
            (a.attidentity <> '')::int AS ident, (a.attgenerated <> '')::int AS gen, pg_get_expr(d.adbin, d.adrelid) AS def,
            quote_literal(col_description(c.oid, a.attnum)) AS note
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
        WHERE $rel AND a.attnum > 0 AND NOT a.attisdropped ORDER BY c.oid, a.attnum") as $r) {
        $tables[$r['oid']][] = "{$r['col']} {$r['type']}" . ($r['nn'] ? ' NOT NULL' : '')
            . ($r['ident'] ? ' GENERATED BY DEFAULT AS IDENTITY' : ($r['def'] !== null && !$r['gen'] ? " DEFAULT {$r['def']}" : ''));
        if ($r['note'] !== null) $notes[] = "COMMENT ON COLUMN {$names[$r['oid']]}.{$r['col']} IS {$r['note']}";
    }
    foreach ($tables as $oid => $cols) $out[] = "CREATE TABLE {$names[$oid]} (\n" . implode(",\n", $cols) . "\n)";
    foreach ($all("SELECT c.oid, quote_ident(k.conname) AS name, pg_get_constraintdef(k.oid) AS def
        FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE $rel AND k.contype IN ('p','u','f') AND k.conparentid = 0 ORDER BY k.oid") as $r) {
        $out[] = "ALTER TABLE {$names[$r['oid']]} ADD CONSTRAINT {$r['name']} {$r['def']}";
    }
    foreach ($all("SELECT pg_get_indexdef(i.indexrelid) AS def FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE $rel AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid AND k.contype IN ('p','u','x')) ORDER BY i.indexrelid") as $r) {
        $out[] = $r['def'];
    }
    return implode(";\n", array_merge($out, $notes ?? []));
}
