# SchemaSketch

[العربية](README.ar.md)

Turns a database design into a visual diagram (ERD) you can edit, and back into code.

![Tables in coloured groups, joined by their relations](docs/overview.png)

## Run

```
git clone https://github.com/workytip/schemasketch.git
cd schemasketch
./serve
```

Open http://127.0.0.1:8377. Needs PHP 8.1 or later, with `pdo_mysql`, `pdo_pgsql` or `pdo_sqlite` to match your database.

You can also open `index.html` directly, without a server. Everything works except connecting to a database. Diagrams saved each way are separate; move them with a JSON export.

### Permanent address: http://db-schema.test

With nginx and PHP-FPM installed, run this once and the address works without `./serve`:

```
sudo ./install-url.sh
```

If your PHP-FPM socket is not `/run/php/php-fpm.sock`, use `sudo PHP_SOCK=/path/to.sock ./install-url.sh`. To undo: `sudo ./install-url.sh remove`.

## Use

| To | Do this |
|---|---|
| Draw a live database | **Connect database** (MySQL, PostgreSQL, SQLite), then choose the database |
| Refresh after the database changed | The same button, with **Update the current diagram** |
| Draw a Laravel project | **Import**, and choose every file in `database/migrations` |
| Draw from a SQL file | `mysqldump --no-data db > db.sql` or `pg_dump -s db > db.sql`, then **Import** |
| Create a relation | Drag from the dot at the edge of a column to a column in another table |
| Edit or delete quickly | Right-click a table, column, relation, group or empty space |
| Group tables | **Auto group**, or choose a group in the table details. Drag the group background to move it |
| Move a table to another group | Drop it inside that group, or right-click → **Move to group**. Dragging it far away removes it from its group |
| Type instead of draw | The **Code (DBML)** tab, in [dbdiagram.io](https://dbml.dbdiagram.io/docs/) syntax |
| Get the result | **Export**: Laravel migrations, MySQL, PostgreSQL, DBML, JSON, HTML, PDF, PNG, SVG |

Wheel to zoom, drag empty space to pan (or `Space` and drag anywhere), `Ctrl+Z` / `Ctrl+Shift+Z` to undo and redo, `Delete` to delete the selection. A `?` after a type means the column allows NULL.

### Right-click for actions

![Context menu on a table](docs/context-menu.png)

### Edit as code, see it as a diagram

![DBML code beside the diagram](docs/code.png)

### Export

![Export window with Laravel migrations](docs/export.png)

### Shareable HTML page

One offline file with the diagram, the details of every table, and search. The PDF export has the same content.

![Exported HTML page](docs/html-export.png)

### Dark mode and Arabic

![Dark interface in Arabic](docs/dark-arabic.png)

To try this diagram, import [examples/shop.dbml](examples/shop.dbml).

The interface is in English and Arabic, in light and dark; both buttons are in the top bar.

## Limits

- Diagrams are saved in this browser only (localStorage). Export JSON for anything important.
- Migrations are read as text, without running PHP. Dynamic names and `DB::statement` are skipped, and reported after the import.
- `//` comments in the DBML code are lost once you edit the diagram. Use `note` instead.
- Exported migrations create tables from scratch; they do not alter an existing database.
- Connections only read. Diagram edits are not applied to the database, and a table dropped there stays in the diagram until you delete it.
- For your own machine only. `server.php` connects to databases and has no login, so never expose it to a network.

## Development

Plain JavaScript, no build step. Tests: `node --test tests/`

- `js/i18n.js` interface text: English is the key, Arabic the value
- `js/schema.js` data model and shared helpers
- `js/dbml.js`, `js/sql.js`, `js/laravel.js` read and write each format
- `js/groups.js` groups, `js/layout.js` auto layout, `js/render.js` drawing
- `js/html.js` HTML and PDF export, `js/menu.js` context menu, `js/app.js` interface
- `server.php` local server that reads database structures
