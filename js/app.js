/* Editor: state, canvas interaction, sidebar, storage, dialogs. */
(function () {
  const D = window.DBV, $ = (id) => document.getElementById(id), esc = D.esc;
  const svg = $('svg'), world = $('world'), nodes = $('nodes'), edges = $('edges'), draft = $('draft');
  svg.style.fontFamily = D.FONT;

  const SAMPLE = `Table users {
  id "bigint unsigned" [pk, increment]
  name varchar(255) [not null]
  email varchar(255) [not null, unique]
  created_at timestamp
  updated_at timestamp
}

Table categories [headercolor: #7a4b12] {
  id "bigint unsigned" [pk, increment]
  parent_id "bigint unsigned"
  name varchar(255) [not null]
}

Table products [headercolor: #7a4b12] {
  id "bigint unsigned" [pk, increment]
  category_id "bigint unsigned" [not null]
  name varchar(255) [not null]
  price decimal(10,2) [not null, default: 0]
  is_active boolean [not null, default: true]
}

Table orders [headercolor: #234b7a] {
  id "bigint unsigned" [pk, increment]
  user_id "bigint unsigned" [not null]
  status "enum('pending','paid','shipped')" [not null, default: 'pending']
  total decimal(10,2) [not null, default: 0]
  created_at timestamp
  updated_at timestamp
}

Table order_items [headercolor: #234b7a] {
  id "bigint unsigned" [pk, increment]
  order_id "bigint unsigned" [not null]
  product_id "bigint unsigned" [not null]
  quantity int [not null, default: 1]
  price decimal(10,2) [not null]

  indexes {
    (order_id, product_id) [unique]
  }
}

TableGroup users [color: #3f9a5a] {
  users
}

TableGroup catalog [color: #c2702f] {
  categories
  products
}

TableGroup sales [color: #2f80c2] {
  orders
  order_items
}

Ref: categories.parent_id > categories.id [delete: set null]
Ref: products.category_id > categories.id
Ref: orders.user_id > users.id [delete: cascade]
Ref: order_items.order_id > orders.id [delete: cascade]
Ref: order_items.product_id > products.id
`;

  let schema = D.emptySchema(), view = { x: 40, y: 40, k: 1 };
  let sel = null; // { type: 'table' | 'ref' | 'group', i }
  let moreCol = -1, undo = [], redo = [], projects = [], current = '', codeDirty = false;
  const theme = () => document.documentElement.dataset.theme;
  const th = () => D.THEMES[theme()];

  /* ---------- storage ---------- */
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('dbschema:' + k)); } catch { return null; } },
    set(k, v) {
      try { localStorage.setItem('dbschema:' + k, JSON.stringify(v)); return true; }
      catch { toast(D.t('Saving in the browser failed (storage is full or blocked). Download a JSON copy from "Export".'), 9000); return false; }
    },
  };
  let saveTimer;
  const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(flush, 300); };
  const flush = () => { clearTimeout(saveTimer); if (current) store.set('p:' + current, { schema, view }); };
  addEventListener('pagehide', flush);
  // Another tab changing the list must not be overwritten by this one's stale copy.
  addEventListener('storage', (e) => { if (e.key === 'dbschema:projects') { projects = store.get('projects') || projects; renderProjects(); } });

  function renderProjects() { $('project').innerHTML = projects.map((p) => `<option value="${esc(p.id)}"${p.id === current ? ' selected' : ''}>${esc(p.name)}</option>`).join(''); }
  function createProject(name, sch) {
    flush();
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    projects = (store.get('projects') || projects).concat({ id, name });
    store.set('projects', projects);
    store.set('p:' + id, { schema: sch || D.emptySchema(), view: null });
    openProject(id);
  }
  function openProject(id) {
    if (current && current !== id) flush();
    current = id;
    store.set('current', id);
    const p = store.get('p:' + id) || {};
    schema = D.tidyGroups(p.schema || D.emptySchema());
    undo = []; redo = []; sel = null; moreCol = -1; codeDirty = false;
    placeNew();
    if (p.view) view = p.view;
    renderAll();
    if (!p.view) fit();
    renderProjects();
  }

  /* ---------- mutation ---------- */
  const snapshot = () => JSON.stringify(schema);
  function pushUndo(before) { undo.push(before); if (undo.length > 100) undo.shift(); redo = []; }
  function mutate(fn, opts = {}) {
    const before = snapshot();
    fn(schema);
    D.tidyGroups(schema);
    if (snapshot() === before) return;
    pushUndo(before);
    placeNew();
    codeDirty = false;
    renderAll(opts);
    save();
  }
  function travel(from, to) {
    if (!from.length) return;
    to.push(snapshot());
    schema = JSON.parse(from.pop());
    sel = null; moreCol = -1; codeDirty = false;
    renderAll(); save();
  }
  function placeNew() {
    const fresh = schema.tables.filter((t) => t.x === null || t.x === undefined);
    if (fresh.length) D.layout(schema, D.size, fresh.length === schema.tables.length ? null : fresh);
  }
  const uniqueName = (base, taken) => { let n = base, i = 2; while (taken.includes(n)) n = `${base}_${i++}`; return n; };

  /* ---------- canvas ---------- */
  function renderAll(opts = {}) {
    if (sel && !{ table: schema.tables, ref: schema.refs, group: schema.groups }[sel.type][sel.i]) sel = null;
    renderCanvas();
    if (opts.sidebar !== false) renderSidebar();
    if (!codeDirty) { $('code').value = D.toDBML(schema); codeStatus(); }
    document.querySelector('[data-act=undo]').disabled = !undo.length;
    document.querySelector('[data-act=redo]').disabled = !redo.length;
    $('empty').hidden = schema.tables.length > 0;
    $('count').textContent = schema.tables.length || '';
  }
  const node = (i) => nodes.querySelector(`[data-table="${i}"]`);
  function renderCanvas() {
    nodes.innerHTML = schema.tables.map((t, i) => D.renderTable(schema, t, i, th(), { selected: sel?.type === 'table' && sel.i === i })).join('');
    if (sel?.type === 'table') nodes.append(node(sel.i)); // selected table on top
    renderEdges(); applyView();
  }
  function renderEdges() { // edges and group boxes both follow a moving table
    $('groups').innerHTML = schema.groups.map((g, i) => D.renderGroup(schema, g, i, th(), { selected: sel?.type === 'group' && sel.i === i })).join('');
    const name = sel?.type === 'table' && schema.tables[sel.i]?.name;
    const touches = (r) => r.from.table === name || r.to.table === name;
    const any = name && schema.refs.some(touches);
    edges.innerHTML = schema.refs.map((r, i) => {
      const on = sel?.type === 'ref' ? sel.i === i : any && touches(r);
      return D.renderEdge(schema, r, i, th(), { on, dim: any && !on });
    }).join('');
  }
  function applyView() {
    world.setAttribute('transform', `translate(${view.x},${view.y}) scale(${view.k})`);
    $('grid').setAttribute('patternTransform', `translate(${view.x},${view.y}) scale(${view.k})`);
    $('bg').style.visibility = view.k < 0.35 ? 'hidden' : '';
    $('zoom-level').textContent = Math.round(view.k * 100) + '%';
  }
  function zoom(f, cx = svg.clientWidth / 2, cy = svg.clientHeight / 2) {
    const k = Math.min(2.5, Math.max(0.08, view.k * f));
    view.x = cx - ((cx - view.x) * k) / view.k; view.y = cy - ((cy - view.y) * k) / view.k; view.k = k;
    applyView(); save();
  }
  function fit() {
    const b = D.bounds(schema), W = svg.clientWidth, H = svg.clientHeight;
    if (!W || !H) return;
    const k = Math.min(1.1, Math.max(0.08, Math.min((W - 80) / b.w, (H - 100) / b.h)));
    view = { k, x: (W - b.w * k) / 2 - b.x * k, y: (H - b.h * k) / 2 - b.y * k };
    applyView(); save();
  }
  function centerOn(t) {
    const z = D.size(t);
    view.k = Math.max(view.k, 0.7);
    view.x = svg.clientWidth / 2 - (t.x + z.w / 2) * view.k;
    view.y = Math.max(60 - t.y * view.k, svg.clientHeight / 2 - (t.y + z.h / 2) * view.k);
    applyView(); save();
  }
  /* Nearest place to (x, y) where a new table covers nothing, searched in growing rings. */
  function freeSpot(x, y, self) {
    const own = self && D.size(self), W = own ? own.w + 20 : 260, H = own ? own.h + 20 : 170, boxes = schema.groups.map((g) => D.groupBox(schema, g, D.size)).concat(schema.tables.filter((t) => t !== self).map((t) => ({ x: t.x, y: t.y, ...D.size(t) })));
    const free = (a, b) => boxes.every((t) => { const z = t; return a + W <= t.x || t.x + z.w + 20 <= a || b + H <= t.y || t.y + z.h + 20 <= b; });
    for (let r = 0; r < 200; r++) for (let k = 0, n = Math.max(1, r * 8); k < n; k++) {
      const q = (2 * Math.PI * k) / n, a = Math.round(x + r * 60 * Math.cos(q)), b = Math.round(y + r * 60 * Math.sin(q));
      if (free(a, b)) return { x: a, y: b };
    }
    return { x: Math.round(x), y: Math.round(y) };
  }
  /* Change a table's group and move it there; otherwise the box would stretch across the diagram. */
  function assignGroup(t, name) {
    if (t.group === name) return;
    const old = t.group, z = D.size(t), others = schema.tables.filter((x) => x !== t), GAP = 24;
    if (!name) {
      const b = D.groupBox(schema, { name: old }, D.size), alone = !others.some((x) => x.group === old);
      t.group = '';
      if (!alone) Object.assign(t, freeSpot(b.x + b.w + 30, t.y, t));
      return;
    }
    t.group = '';
    if (others.some((x) => x.group === name)) {
      const b = D.groupBox(schema, { name }, D.size), P = D.GROUP_PAD, H = D.GROUP_HEAD;
      const hits = (x, y, w, h, list) => list.some((o) => x < o.x + o.w && o.x < x + w && y < o.y + o.h && o.y < y + h);
      const rects = others.map((o) => ({ x: o.x, y: o.y, ...D.size(o) }));
      const foreign = schema.groups.filter((g) => g.name !== name).map((g) => D.groupBox(schema, g, D.size)).concat(rects.filter((_, i) => others[i].group !== name));
      const clear = (x, y) => !hits(x - GAP, y - GAP, z.w + 2 * GAP, z.h + 2 * GAP, rects);
      let spot = null;
      for (let y = b.y + H; !spot && y + z.h <= b.y + b.h - P; y += 20) for (let x = b.x + P; !spot && x + z.w <= b.x + b.w - P; x += 20) if (clear(x, y)) spot = [x, y];
      const right = b.x + b.w - P + 40, below = b.y + b.h - P + GAP + 2;
      const edges = [[right, b.y + H], [b.x + P, below], [b.x + P - 40 - z.w, b.y + H], [b.x + P, b.y + H - GAP - 2 - z.h]];
      spot = spot || edges.find(([x, y]) => {
        const nx = Math.min(b.x, x - P), ny = Math.min(b.y, y - H), nw = Math.max(b.x + b.w, x + z.w + P) - nx, nh = Math.max(b.y + b.h, y + z.h + P) - ny;
        return !hits(nx, ny, nw, nh, foreign);
      }) || edges[1];
      t.x = Math.round(spot[0]); t.y = Math.round(spot[1]);
    }
    t.group = name;
  }
  function select(next) {
    if (sel?.type === next?.type && sel?.i === next?.i) return;
    sel = next; moreCol = -1;
    renderCanvas(); renderSidebar();
    if (sel && $('tab-tables').hidden === false) (sel.type !== 'table' ? $('ref-panel') : $('list').querySelector('.open'))?.scrollIntoView({ block: 'nearest' });
  }

  let drag = null, space = false;
  /* Where each group would be without table `t`, so a table can leave a box that follows it. */
  const groupBoxes = (t) => schema.groups.map((g) => ({ name: g.name, ...D.groupBox({ tables: schema.tables.filter((x) => x !== t) }, g, D.size) })).filter((b) => b.w > 0);
  /* The group a dragged table belongs to: the box under its centre, else its own while still close. */
  function dropGroup(t, d) {
    const z = D.size(t), cx = t.x + z.w / 2, cy = t.y + z.h / 2, own = d.boxes.some((b) => b.name === d.home) && { ...d.start, name: d.home }; // its box as the drag began
    const hit = d.boxes.map((b) => (b.name === d.home ? own : b)).filter((b) => cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h);
    if (hit.length) return hit.includes(own) ? d.home : hit.sort((a, b) => a.w * a.h - b.w * b.h)[0].name;
    const near = own && t.x < own.x + own.w + 40 && t.x + z.w > own.x - 40 && t.y < own.y + own.h + 40 && t.y + z.h > own.y - 40;
    return !own || near ? d.home : '';
  }
  const point = (e) => { const r = svg.getBoundingClientRect(); return { x: (e.clientX - r.left - view.x) / view.k, y: (e.clientY - r.top - view.y) / view.k }; };
  const cell = (el) => {
    const g = el?.closest?.('.table'), row = el?.closest?.('.row');
    return g && row ? { t: +g.dataset.table, c: +row.dataset.col } : null;
  };
  svg.addEventListener('pointerdown', (e) => {
    if (e.button > 1 || drag) return;
    const label = !space && e.target.closest('.group'), table = e.target.closest('.table'), edge = e.target.closest('.edge'), p = point(e);
    if (e.button === 1 || space) { e.preventDefault(); drag = { mode: 'pan', sx: e.clientX - view.x, sy: e.clientY - view.y }; }
    else if (e.target.classList.contains('handle')) {
      drag = { mode: 'link', from: cell(e.target), p, sx: +e.target.getAttribute('cx') };
      svg.classList.add('linking');
    } else if (table) {
      const i = +table.dataset.table, t = schema.tables[i];
      drag = { mode: 'table', i, home: t.group, boxes: groupBoxes(t), start: t.group && D.groupBox(schema, { name: t.group }, D.size), before: snapshot(), dx: p.x - t.x, dy: p.y - t.y, ox: t.x, oy: t.y };
      select({ type: 'table', i });
    } else if (label) {
      const i = +label.dataset.group, name = schema.groups[i].name;
      drag = { mode: 'group', before: snapshot(), p, items: schema.tables.map((t, n) => ({ t, n, x: t.x, y: t.y })).filter((o) => o.t.group === name) };
      select({ type: 'group', i });
    } else if (edge) { select({ type: 'ref', i: +edge.dataset.ref }); return; }
    else drag = { mode: 'pan', sx: e.clientX - view.x, sy: e.clientY - view.y, click: [e.clientX, e.clientY] };
    drag.id = e.pointerId;
    svg.setPointerCapture(e.pointerId);
    if (drag.mode === 'pan') svg.classList.add('panning');
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const p = point(e);
    if (drag.mode === 'pan') { view.x = e.clientX - drag.sx; view.y = e.clientY - drag.sy; applyView(); }
    else if (drag.mode === 'group') {
      for (const o of drag.items) {
        o.t.x = Math.round(o.x + p.x - drag.p.x); o.t.y = Math.round(o.y + p.y - drag.p.y);
        node(o.n).setAttribute('transform', `translate(${o.t.x},${o.t.y})`);
      }
      if (!drag.raf) { const d = drag; d.raf = requestAnimationFrame(() => { d.raf = 0; renderEdges(); }); }
    } else if (drag.mode === 'table') {
      const t = schema.tables[drag.i];
      t.x = Math.round(p.x - drag.dx); t.y = Math.round(p.y - drag.dy);
      t.group = dropGroup(t, drag);
      node(drag.i).setAttribute('transform', `translate(${t.x},${t.y})`);
      if (!drag.raf) { const d = drag; d.raf = requestAnimationFrame(() => { d.raf = 0; renderEdges(); }); }
    } else {
      const t = schema.tables[drag.from.t], y = D.rowY(t, t.columns[drag.from.c].name);
      draft.setAttribute('d', `M${t.x + drag.sx} ${y}L${p.x} ${p.y}`);
    }
  });
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    svg.classList.remove('panning', 'linking');
    draft.removeAttribute('d');
    if (d.mode === 'pan') { if (e.type === 'pointerup' && d.click && Math.hypot(e.clientX - d.click[0], e.clientY - d.click[1]) < 4) select(null); save(); }
    else if (d.mode === 'table' || d.mode === 'group') {
      if (e.type === 'pointercancel') { schema = JSON.parse(d.before); renderAll(); return; }
      if (snapshot() !== d.before) {
        pushUndo(d.before);
        const t = d.mode === 'table' && schema.tables[d.i];
        if (t && t.group !== d.home) {
          D.tidyGroups(schema); codeDirty = false; renderAll(); save();
          return toast(t.group ? D.t('{0} moved to group "{1}"', t.name, t.group) : D.t('{0} left group "{1}". Ctrl+Z to undo.', t.name, d.home));
        }
        document.querySelector('[data-act=undo]').disabled = false;
        document.querySelector('[data-act=redo]').disabled = true;
        renderEdges(); save();
      }
    } else if (e.type === 'pointerup') {
      const to = cell(document.elementFromPoint(e.clientX, e.clientY));
      if (to && (to.t !== d.from.t || to.c !== d.from.c)) connect(d.from, to);
    }
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);
  svg.addEventListener('dblclick', (e) => { if (e.target.closest('.table')) { showTab('tables'); $('list').querySelector('.open [data-t=name]')?.select(); } });
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = svg.getBoundingClientRect(), step = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
    zoom(Math.exp(-Math.max(-120, Math.min(120, step)) * 0.0018), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  /* The foreign key goes on the side that is not a primary key, whichever way it was dragged. */
  function connect(a, b) {
    const ta = schema.tables[a.t], tb = schema.tables[b.t], solo = (t, c) => D.pkColumns(t).join() === t.columns[c].name;
    if (solo(ta, a.c) && !solo(tb, b.c)) [a, b] = [b, a];
    const from = schema.tables[a.t], to = schema.tables[b.t], fc = from.columns[a.c], tc = to.columns[b.c];
    if (schema.refs.some((r) => r.from.table === from.name && r.to.table === to.name && r.from.columns.join() === fc.name && r.to.columns.join() === tc.name)) return toast(D.t('This relation already exists'));
    mutate((s) => { s.refs.push(D.ref(from.name, fc.name, to.name, tc.name, { kind: D.inferKind(from, [fc.name]) })); });
    select({ type: 'ref', i: schema.refs.length - 1 });
    if (fc.type.toLowerCase() !== tc.type.toLowerCase()) toast(D.t('Note: {0}.{1} is {2} but {3}.{4} is {5}. The database may reject this relation.', from.name, fc.name, fc.type, to.name, tc.name, tc.type), 8000);
  }

  /* ---------- sidebar ---------- */
  const ACTIONS = ['', 'cascade', 'set null', 'restrict', 'no action'];
  const options = (list, v) => list.map(([k, l]) => `<option value="${k}"${k === v ? ' selected' : ''}>${l}</option>`).join('');
  const refText = (r) => `${r.from.table}.${r.from.columns.join(',')} → ${r.to.table}.${r.to.columns.join(',')}`;

  function renderSidebar() {
    const q = $('filter').value.trim().toLowerCase();
    const html = schema.tables.map((t, i) => {
      const open = sel?.type === 'table' && sel.i === i;
      if (q && !open && !t.name.toLowerCase().includes(q) && !t.columns.some((c) => c.name.toLowerCase().includes(q))) return '';
      return `<div class="item${open ? ' open' : ''}"><button class="head" data-open="${i}" aria-expanded="${open}"><i style="background:${esc(t.color || D.DEFAULT_COLOR)}"></i><b>${esc(t.name)}</b><small>${t.columns.length}</small></button>${open ? editor(t) : ''}</div>`;
    }).join('');
    $('list').innerHTML = html || `<p class="none">${q ? D.t('No table or column matches') : D.t('No tables yet')}</p>`;
    const r = sel?.type === 'ref' && schema.refs[sel.i], g = sel?.type === 'group' && schema.groups[sel.i], box = $('ref-panel');
    box.hidden = !r && !g;
    if (g) box.innerHTML = `<h3>${D.t('Selected group')}</h3><div class="meta"><input data-g="name" value="${esc(g.name)}" dir="auto" aria-label="${D.t('Group name')}"><input type="color" data-g="color" value="${esc(g.color)}" aria-label="${D.t('Group color')}"></div>
      <div class="members">${schema.tables.map((t, i) => `<label><input type="checkbox" data-member="${i}"${t.group === g.name ? ' checked' : ''}>${esc(t.name)}${t.group && t.group !== g.name ? `<small>${esc(t.group)}</small>` : ''}</label>`).join('')}</div>
      <button class="danger" data-side="del-group">${D.t('Ungroup')}</button>`;
    if (r) box.innerHTML = `<h3>${D.t('Selected relation')}</h3><div class="path">${esc(refText(r))}</div>
      <label>${D.t('Type')}<select data-r="kind">${options([['many', 'many-to-one'], ['one', 'one-to-one'], ['m2m', 'many-to-many']], r.kind)}</select></label>
      <label>${D.t('On delete')}<select data-r="onDelete">${options(ACTIONS.map((a) => [a, a || D.t('default')]), r.onDelete)}</select></label>
      <label>${D.t('On update')}<select data-r="onUpdate">${options(ACTIONS.map((a) => [a, a || D.t('default')]), r.onUpdate)}</select></label>
      <button class="danger" data-side="del-ref">${D.t('Delete relation')}</button>`;
  }
  function editor(t) {
    const press = (on) => `aria-pressed="${!!on}"`;
    const rows = t.columns.map((c, i) => {
      const pk = D.isPk(t, c.name);
      return `<div class="col" data-ci="${i}"><input type="text" data-c="name" value="${esc(c.name)}" aria-label="${D.t('Column name')}"><input type="text" data-c="type" value="${esc(c.type)}" list="types" aria-label="${D.t('Type')}">` +
        `<button data-flag="pk" ${press(pk)} title="Primary key">PK</button><button data-flag="nullable" ${press(c.nullable)} title="${D.t('Allows NULL')}"${pk ? ' disabled' : ''}>NULL</button><button data-side="more" aria-expanded="${moreCol === i}" title="${D.t('More options')}">⋯</button>` +
        (moreCol === i ? `<div class="more"><input type="text" data-c="default" value="${esc(c.default ?? '')}" placeholder="default" aria-label="${D.t('Default value')}"><input type="text" data-c="note" value="${esc(c.note)}" placeholder="comment" dir="auto" aria-label="${D.t('Comment')}">
          <div class="row"><button data-flag="unique" ${press(c.unique)}>UNIQUE</button><button data-flag="ai" ${press(c.ai)}>AUTO INCREMENT</button><button data-side="up"${i ? '' : ' disabled'}>${D.t('Move up')}</button><button data-side="down"${i < t.columns.length - 1 ? '' : ' disabled'}>${D.t('Move down')}</button><button class="danger" data-side="del-col">${D.t('Delete')}</button></div></div>` : '') + '</div>';
    }).join('');
    const refs = schema.refs.map((r, i) => [r, i]).filter(([r]) => r.from.table === t.name || r.to.table === t.name);
    return `<div class="editor"><div class="meta"><input data-t="name" value="${esc(t.name)}" aria-label="${D.t('Table name')}"><input type="color" data-t="color" value="${/^#[0-9a-f]{6}$/i.test(t.color) ? t.color : D.DEFAULT_COLOR}" aria-label="${D.t('Table color')}"><input class="wide" data-t="note" value="${esc(t.note)}" placeholder="${D.t('Table description')}" dir="auto" aria-label="${D.t('Table description')}"><select class="wide" data-t="group" aria-label="${D.t('Group')}"><option value="">${D.t('No group')}</option>${schema.groups.map((g) => `<option value="${esc(g.name)}"${g.name === t.group ? ' selected' : ''}>${esc(g.name)}</option>`).join('')}<option value="&#10;new">${D.t('+ New group…')}</option></select></div>
      <h3>${D.t('Columns')}</h3>${rows}
      <div class="actions"><button data-side="add-col">${D.t('+ Column')}</button><button class="danger" data-side="del-table">${D.t('Delete table')}</button></div>
      ${t.indexes.length ? `<h3>Indexes</h3>${t.indexes.map((x, i) => `<button class="link" data-side="del-index" data-i="${i}" title="${D.t('Click to delete')}"><span>${esc(x.columns.join(', '))}</span><span>${x.pk ? 'PK' : x.unique ? 'unique' : 'index'} ✕</span></button>`).join('')}` : ''}
      <h3>${D.t('Relations')}</h3>${refs.map(([r, i]) => `<button class="link" data-ref="${i}">${esc(refText(r))}</button>`).join('') || `<p class="none">${D.t('Drag from the dot at the edge of a column to a column in another table.')}</p>`}</div>`;
  }

  const side = document.querySelector('aside');
  const table = () => (sel?.type === 'table' ? schema.tables[sel.i] : null);
  const colIndex = (el) => { const r = el.closest('.col'); return r ? +r.dataset.ci : -1; };

  side.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tab) return showTab(b.dataset.tab);
    if (b.dataset.open) {
      const i = +b.dataset.open;
      if (sel?.type === 'table' && sel.i === i) return select(null);
      select({ type: 'table', i });
      return centerOn(schema.tables[i]);
    }
    if (b.dataset.ref) return select({ type: 'ref', i: +b.dataset.ref });
    const t = table(), i = colIndex(b), c = t?.columns[i];
    if (b.dataset.flag && c) return mutate(() => toggle(t, c, b.dataset.flag));
    const act = {
      more: () => { moreCol = moreCol === i ? -1 : i; renderSidebar(); },
      up: () => move(t, i, -1), down: () => move(t, i, 1),
      'del-col': () => { moreCol = -1; mutate((s) => D.dropColumn(s, t.name, c.name)); },
      'add-col': addColumn,
      'del-table': () => { mutate((s) => { D.dropTable(s, t.name); sel = null; }); toast(D.t('Table deleted. Ctrl+Z to undo.')); },
      'del-index': () => mutate(() => { t.indexes.splice(+b.dataset.i, 1); }),
      'del-ref': deleteSelection, 'del-group': deleteSelection,
    }[b.dataset.side];
    if (act) act();
  });
  function toggle(t, c, flag) {
    if (flag !== 'pk') { c[flag] = !c[flag]; return; }
    const cols = D.pkColumns(t), next = cols.includes(c.name) ? cols.filter((n) => n !== c.name) : t.columns.map((x) => x.name).filter((n) => cols.includes(n) || n === c.name);
    t.indexes = t.indexes.filter((x) => !x.pk);
    t.columns.forEach((x) => { x.pk = next.length === 1 && next[0] === x.name; if (next.includes(x.name)) x.nullable = false; });
    if (next.length > 1) t.indexes.unshift({ columns: next, pk: true, unique: false, name: '' });
  }
  function move(t, i, d) { moreCol = i + d; mutate(() => { t.columns.splice(i + d, 0, t.columns.splice(i, 1)[0]); }); }
  function addColumn() {
    const t = table();
    moreCol = -1;
    mutate(() => { t.columns.push(D.column(uniqueName('column', t.columns.map((c) => c.name)))); });
    [...$('list').querySelectorAll('.open [data-c=name]')].pop()?.select();
  }

  /* Text fields skip the sidebar re-render: it would swallow the click or Tab that blurred them. */
  side.addEventListener('change', (e) => {
    const el = e.target, t = table();
    if (el.dataset.r && sel?.type === 'ref') return mutate(() => { schema.refs[sel.i][el.dataset.r] = el.value; }, { sidebar: false });
    if (sel?.type === 'group' && (el.dataset.g || el.dataset.member)) return editGroup(el);
    if (!t) return;
    const v = el.value.trim();
    if (el.dataset.t === 'group') return setGroup(t, el);
    if (el.dataset.t === 'name') {
      if (!v || schema.tables.some((x) => x !== t && x.name === v)) { el.value = t.name; return toast(v ? D.t('Another table is named "{0}"', v) : D.t('The table name cannot be empty')); }
      mutate((s) => D.renameTable(s, t.name, v), { sidebar: false });
      el.closest('.item').querySelector('.head b').textContent = v;
    } else if (el.dataset.t) {
      mutate(() => { t[el.dataset.t] = v; }, { sidebar: false });
      if (el.dataset.t === 'color') el.closest('.item').querySelector('.head i').style.background = v;
    } else if (el.dataset.c) {
      const c = t.columns[colIndex(el)], k = el.dataset.c;
      if (k === 'name') {
        if (!v || t.columns.some((x) => x !== c && x.name === v)) { el.value = c.name; return toast(v ? D.t('The table already has a column "{0}"', v) : D.t('The column name cannot be empty')); }
        mutate((s) => D.renameColumn(s, t.name, c.name, v), { sidebar: false });
      } else if (k === 'default') { mutate(() => { c.default = D.normDefault(v); }, { sidebar: false }); el.value = c.default ?? ''; }
      else { if (k === 'type' && !v) { el.value = c.type; return; } mutate(() => { c[k] = v; }, { sidebar: false }); }
    }
  });
  function editGroup(el) {
    const g = schema.groups[sel.i], v = el.value.trim();
    if (el.dataset.member) {
      const t = schema.tables[+el.dataset.member];
      if (!el.checked && schema.tables.filter((x) => x.group === g.name).length === 1) { el.checked = true; return toast(D.t('This is the last table in the group. Use "Ungroup".')); }
      mutate(() => assignGroup(t, el.checked ? g.name : ''), { sidebar: false });
      // Taking another group's last table removes that group and shifts the numbering.
      sel = { type: 'group', i: schema.groups.findIndex((x) => x.name === g.name) };
    } else if (el.dataset.g === 'color') mutate(() => { g.color = v; }, { sidebar: false });
    else {
      if (!v || schema.groups.some((x) => x !== g && x.name === v)) { el.value = g.name; return toast(v ? D.t('Another group is named "{0}"', v) : D.t('The group name cannot be empty')); }
      mutate((s) => { s.tables.forEach((t) => { if (t.group === g.name) t.group = v; }); g.name = v; }, { sidebar: false });
    }
  }
  async function setGroup(t, el) {
    let name = el.value;
    if (name === '\nnew') { el.value = t.group; name = await ask(D.t('New group name'), t.name); if (!name) return; }
    mutate(() => assignGroup(t, name));
  }

  /* ---------- right click ---------- */
  const pickColor = (now, set) => D.GROUP_COLORS.concat(D.DEFAULT_COLOR).map((c) => ({ label: c, color: c, checked: c === now, run: () => mutate(() => set(c)) }));
  const actionItems = (r, key) => ACTIONS.map((a) => ({ label: a || D.t('default'), checked: r[key] === a, run: () => mutate(() => { r[key] = a; }) }));
  function focusField(q) { showTab('tables'); const f = document.querySelector('aside ' + q); f?.scrollIntoView({ block: 'center' }); f?.select?.(); f?.focus(); }

  function tableMenu(i, k) {
    const t = schema.tables[i], c = t.columns[k];
    const editCol = () => { moreCol = k; renderSidebar(); focusField(`.col[data-ci="${k}"] [data-c=name]`); };
    return [
      ...(c ? [{ title: `${t.name}.${c.name}` }, { label: D.t('Edit column'), run: editCol },
        { label: 'Primary key', checked: D.isPk(t, c.name), run: () => mutate(() => toggle(t, c, 'pk')) },
        { label: D.t('Allows NULL'), checked: c.nullable, disabled: D.isPk(t, c.name), run: () => mutate(() => toggle(t, c, 'nullable')) },
        { label: 'UNIQUE', checked: c.unique, run: () => mutate(() => toggle(t, c, 'unique')) },
        { label: D.t('Delete column {0}', c.name), danger: true, run: () => { moreCol = -1; mutate((s) => D.dropColumn(s, t.name, c.name)); toast(D.t('Column deleted. Ctrl+Z to undo.')); } }, '-'] : []),
      { title: t.name },
      { label: D.t('Edit table'), run: () => focusField('.open [data-t=name]') },
      { label: D.t('Add column'), run: () => { showTab('tables'); addColumn(); } },
      { label: D.t('Duplicate table'), run: () => duplicate(t) },
      { label: D.t('Move to group'), items: [
        ...schema.groups.map((g) => ({ label: g.name, color: g.color, checked: g.name === t.group, run: () => mutate(() => assignGroup(t, g.name)) })), '-',
        { label: D.t('+ New group…'), run: async () => { const n = await ask(D.t('New group name'), t.name); if (n) mutate(() => assignGroup(t, n)); } }] },
      t.group && { label: D.t('Remove from group {0}', t.group), run: () => mutate(() => assignGroup(t, '')) },
      { label: D.t('Color'), items: pickColor(t.color || D.DEFAULT_COLOR, (v) => { t.color = v; }) },
      '-', { label: D.t('Delete table'), danger: true, run: () => { deleteSelection(); toast(D.t('Table deleted. Ctrl+Z to undo.')); } },
    ];
  }
  function groupMenu(i) {
    const g = schema.groups[i], n = schema.tables.filter((t) => t.group === g.name).length;
    return [{ title: D.t('{0} ({1|table|tables})', g.name, n) },
      { label: D.t('Edit group'), run: () => focusField('[data-g=name]') },
      { label: D.t('Add table here'), run: () => ACT['add-table'](g.name) },
      { label: D.t('Color'), items: pickColor(g.color, (v) => { g.color = v; }) },
      '-', { label: D.t('Ungroup (keep tables)'), run: deleteSelection },
      { label: D.t('Delete group and {0|table|tables}', n), danger: true, run: () => {
        mutate((s) => { s.tables.filter((t) => t.group === g.name).forEach((t) => D.dropTable(s, t.name)); sel = null; });
        toast(D.t('Deleted the group and {0|table|tables}. Ctrl+Z to undo.', n));
      } }];
  }
  function refMenu(i) {
    const r = schema.refs[i];
    return [{ title: refText(r) },
      { label: D.t('Type'), items: [['many', 'many-to-one'], ['one', 'one-to-one'], ['m2m', 'many-to-many']].map(([k, l]) => ({ label: l, checked: r.kind === k, run: () => mutate(() => { r.kind = k; }) })) },
      { label: D.t('On delete'), items: actionItems(r, 'onDelete') }, { label: D.t('On update'), items: actionItems(r, 'onUpdate') },
      '-', { label: D.t('Delete relation'), danger: true, run: deleteSelection }];
  }
  function duplicate(t) {
    mutate((s) => {
      const c = D.clone(t);
      c.name = uniqueName(t.name + '_copy', s.tables.map((x) => x.name));
      c.indexes.forEach((x) => (x.name = '')); // index names are unique per database in PostgreSQL
      s.refs.push(...s.refs.filter((r) => r.from.table === t.name).map((r) => { const n = D.clone(r); n.from.table = c.name; if (n.to.table === t.name) n.to.table = c.name; return n; }));
      c.group = '';
      s.tables.push(c);
      if (t.group) assignGroup(c, t.group); else Object.assign(c, freeSpot(t.x + 40, t.y + 40, c));
      sel = { type: 'table', i: s.tables.length - 1 };
    });
  }
  svg.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (drag) return;
    const el = e.target, table = el.closest('.table'), edge = el.closest('.edge'), group = el.closest('.group');
    let items;
    if (table) { const i = +table.dataset.table, k = cell(el)?.c; select({ type: 'table', i }); items = tableMenu(i, k); }
    else if (edge) { const i = +edge.dataset.ref; select({ type: 'ref', i }); items = refMenu(i); }
    else if (group) { const i = +group.dataset.group; select({ type: 'group', i }); items = groupMenu(i); }
    else {
      const p = point(e);
      select(null);
      items = [{ label: D.t('New table here'), run: () => ACT['add-table']('', p) }, '-', { label: D.t('Auto layout'), run: ACT.layout }, { label: D.t('Auto group'), run: ACT.group }, { label: D.t('Fit all'), run: fit },
        '-', { label: D.t('Undo'), disabled: !undo.length, run: ACT.undo }, { label: D.t('Redo'), disabled: !redo.length, run: ACT.redo }];
    }
    D.openMenu(e.clientX, e.clientY, items);
  });
  $('list').addEventListener('contextmenu', (e) => {
    const head = e.target.closest('[data-open]');
    if (!head) return; // text fields keep the browser's own menu
    e.preventDefault();
    const i = +head.dataset.open;
    select({ type: 'table', i });
    D.openMenu(e.clientX, e.clientY, tableMenu(i));
  });
  $('list').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
    const last = colIndex(e.target) === table()?.columns.length - 1;
    e.target.blur();
    if (last) addColumn();
  });
  $('filter').addEventListener('input', renderSidebar);

  function showTab(name) {
    document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === name));
    $('tab-tables').hidden = name !== 'tables'; $('tab-code').hidden = name !== 'code';
  }

  /* ---------- code panel ---------- */
  let codeTimer, errLine = 0;
  function codeStatus(err) {
    const el = $('code-status');
    errLine = err?.line || 0;
    el.className = err ? 'bad' : '';
    el.textContent = err ? D.t('Line {0}: {1}', err.line || '?', err.message) : D.t('Edits here update the diagram as you type.');
  }
  $('code').addEventListener('input', () => { codeDirty = true; clearTimeout(codeTimer); codeTimer = setTimeout(applyCode, 350); });
  $('code').addEventListener('blur', () => { clearTimeout(codeTimer); if (codeDirty) applyCode(); });
  function applyCode() {
    if (!codeDirty) return;
    let next;
    try { next = D.parseDBML($('code').value).schema; } catch (err) { if (!err.line) console.error(err); return codeStatus(err); }
    const gone = schema.tables.filter((t) => !D.findTable(next, t.name)), fresh = next.tables.filter((t) => !D.findTable(schema, t.name));
    for (const t of next.tables) {
      // One table gone and one new means it was renamed: keep its place.
      const old = D.findTable(schema, t.name) || (gone.length === 1 && fresh.length === 1 ? gone[0] : null);
      if (old) { t.x = old.x; t.y = old.y; }
    }
    const before = snapshot();
    schema = D.tidyGroups(next);
    placeNew();
    if (snapshot() !== before) { pushUndo(before); sel = null; renderAll(); save(); }
    codeStatus();
  }
  $('code-status').addEventListener('click', () => {
    if (!errLine) return;
    const lines = $('code').value.split('\n'), start = lines.slice(0, errLine - 1).join('\n').length + (errLine > 1 ? 1 : 0);
    $('code').focus(); $('code').setSelectionRange(start, start + lines[errLine - 1].length);
    $('code').scrollTop = Math.max(0, (errLine - 6) * 20);
  });

  /* ---------- dialogs ---------- */
  let toastTimer;
  function toast(msg, ms = 4000) { $('toast').textContent = msg; $('toast').classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('on'), ms); }
  function ask(title, value) {
    const d = $('ask-dialog'), input = $('ask-input');
    $('ask-title').textContent = title; input.hidden = value === undefined; input.value = value ?? '';
    d.returnValue = ''; d.showModal(); if (value !== undefined) input.select();
    return new Promise((res) => d.addEventListener('close', () => res(d.returnValue === 'ok' ? (value === undefined ? true : input.value.trim()) : null), { once: true }));
  }
  // Enter submits the first button in a form, which here is Cancel.
  $('ask-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('ask-ok').click(); } });

  let picked = [];
  $('files').addEventListener('change', async (e) => {
    picked = await Promise.all([...e.target.files].map(async (f) => ({ name: f.name, text: await f.text() })));
    $('files-label').textContent = picked.length === 1 ? picked[0].name : D.t('{0|file|files}', picked.length);
    $('import-error').hidden = true;
  });
  const detect = (f) => {
    if (/\.json$/i.test(f.name) || /^\s*\{\s*"(tables|refs)"/.test(f.text)) return 'json';
    if (/\.php$/i.test(f.name) || /Schema::\w+\s*\(|\$table\s*->/.test(f.text)) return 'laravel';
    if (/\.dbml$/i.test(f.name)) return 'dbml';
    if (/\.sql$/i.test(f.name) || /\b(create|alter)\s+table\b/i.test(f.text)) return 'sql';
    return 'dbml';
  };
  /* Rebuild from known fields only, so a hand-edited file cannot put the editor in a bad state. */
  function parseJSON(text) {
    const raw = JSON.parse(text), warnings = [], s = D.emptySchema(), num = (v) => (Number.isFinite(v) ? v : null), S = (v) => (typeof v === 'string' ? v : '');
    if (!Array.isArray(raw.tables)) throw new Error(D.t('This JSON file was not made by this tool'));
    for (const t of raw.tables) {
      if (!S(t.name) || D.findTable(s, t.name)) continue;
      const x = num(t.x), y = num(t.y);
      s.tables.push(D.table(t.name, {
        x: y === null ? null : x, y: x === null ? null : y, color: /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : '', note: S(t.note), group: S(t.group),
        columns: (t.columns || []).filter((c) => S(c.name)).map((c) => D.column(c.name, S(c.type), { pk: !!c.pk, ai: !!c.ai, nullable: !!c.nullable, unique: !!c.unique, default: D.normDefault(c.default), note: S(c.note) })),
        indexes: (t.indexes || []).filter((i) => Array.isArray(i.columns) && i.columns.length).map((i) => ({ columns: i.columns.map(String), pk: !!i.pk, unique: !!i.unique, name: S(i.name) })),
      }));
    }
    for (const g of raw.groups || []) if (S(g?.name) && !s.groups.some((x) => x.name === g.name)) s.groups.push({ name: g.name, color: /^#[0-9a-f]{6}$/i.test(g.color) ? g.color : D.nextColor(s) });
    D.tidyGroups(s);
    for (const r of raw.refs || []) {
      if (!r?.from?.columns?.length || !r?.to?.columns?.length) continue;
      s.refs.push(D.ref(r.from.table, r.from.columns, r.to.table, r.to.columns, { kind: ['many', 'one', 'm2m'].includes(r.kind) ? r.kind : '', onDelete: ACTIONS.includes(r.onDelete) ? r.onDelete : '', onUpdate: ACTIONS.includes(r.onUpdate) ? r.onUpdate : '' }));
    }
    return { schema: D.finish(s, warnings), warnings };
  }
  $('import-go').addEventListener('click', () => {
    const pasted = $('import-text').value, list = picked.concat(pasted.trim() ? [{ name: 'pasted', text: pasted }] : []);
    const fail = (m) => { $('import-error').textContent = m; $('import-error').hidden = false; };
    if (!list.length) return fail(D.t('Choose a file or paste code first.'));
    const by = {}, out = D.emptySchema(), warnings = [];
    list.forEach((f) => { const k = detect(f); (by[k] = by[k] || []).push(f); });
    try {
      const add = (r) => { D.merge(out, r.schema); warnings.push(...r.warnings); };
      if (by.laravel) add(D.parseLaravel(by.laravel));
      if (by.sql) add(D.parseSQL(by.sql.map((f) => f.text).join(';\n')));
      (by.dbml || []).forEach((f) => { try { add(D.parseDBML(f.text)); } catch (e) { throw new Error(D.t('{0}, line {1}: {2}', f.name, e.line || '?', e.message)); } });
      (by.json || []).forEach((f) => { try { add(parseJSON(f.text)); } catch (e) { throw new Error(`${f.name}: ${e.message}`); } });
    } catch (e) { return fail(e.message); }
    if (!out.tables.length) return fail(D.t('No tables found in this code.'));
    $('import-dialog').close();
    finishImport(out, warnings, picked.length === 1 ? picked[0].name.replace(/\.\w+$/, '') : D.t('Imported diagram'), document.querySelector('[name=mode]:checked').value === 'merge');
  });
  function finishImport(out, warnings, name, merge) {
    // finish() again: a kept table may point at a column the update removed.
    if (merge) { mutate((s) => D.finish(D.merge(s, out), warnings)); fit(); }
    else {
      if (!out.groups.length && out.tables.length > 5) D.autoGroup(out);
      createProject(uniqueName(name, projects.map((p) => p.name)), out);
    }
    const more = warnings.length - 12;
    toast([D.t('Read {0|table|tables} and {1|relation|relations}.', out.tables.length, out.refs.length), ...(warnings.length ? [D.t('Notes:'), ...warnings.slice(0, 12)] : []), ...(more > 0 ? [D.t('… and {0} more', more)] : [])].join('\n'), warnings.length ? 20000 : 4000);
  }

  /* ---------- live database (needs ./serve) ---------- */
  const dbForm = $('db-form'), dbField = dbForm.elements;
  let dbStep = 'server', dbRequest = null;
  const dbError = (m) => { $('db-error').textContent = m || ''; $('db-error').hidden = !m; };
  /* Two steps: server details, then which of its databases. A SQLite file needs only the first. */
  function dbShow(step) {
    dbStep = step;
    const d = dbField.driver.value, last = step === 'pick' || d === 'sqlite';
    dbForm.querySelectorAll('[data-for]').forEach((l) => { l.hidden = !l.dataset.for.split(' ').includes(d); });
    $('db-server').hidden = step !== 'server'; $('db-pick').hidden = $('db-back').hidden = step !== 'pick';
    $('db-target').hidden = !last;
    dbField.port.placeholder = d === 'pgsql' ? '5432' : '3306';
    $('db-go').textContent = last ? D.t('Import') : D.t('Connect');
  }
  dbField.driver.addEventListener('change', () => { dbError(''); dbShow('server'); });
  $('db-back').addEventListener('click', () => { dbRequest?.abort(); dbError(''); dbShow('server'); });
  function openConnect() {
    const saved = store.get('connection') || {};
    for (const k of ['driver', 'host', 'port', 'username', 'schema', 'file']) if (typeof saved[k] === 'string') dbField[k].value = saved[k];
    const file = location.protocol === 'file:';
    dbField.target.value = 'new'; // a leftover "update" would merge into the wrong diagram
    dbShow('server');
    dbError(file ? D.t('Connecting needs the local server. Run ./serve in the tool folder and open http://127.0.0.1:8377') : '');
    $('db-go').disabled = file;
    $('db-dialog').showModal();
  }
  $('db-cancel').addEventListener('click', () => $('db-dialog').close());
  $('db-dialog').addEventListener('close', () => { dbRequest?.abort(); dbField.password.value = ''; $('db-list').textContent = ''; });
  async function dbCall(path, body, signal) {
    const res = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-DB-Schema': '1', 'X-Lang': D.lang }, body: JSON.stringify(body), signal });
    const data = await res.json().catch(() => ({ error: D.t('This page was not opened from the local server, so nothing here can connect.') }));
    if (!res.ok || data.error) throw new Error(data.error || res.statusText);
    return data;
  }
  dbForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (dbRequest) return;
    const { target, database, ...conn } = Object.fromEntries(new FormData(dbForm)), sqlite = conn.driver === 'sqlite';
    const name = sqlite ? conn.file.trim() : database;
    if (sqlite && !name) return dbError(D.t('Enter the file path.'));
    if (dbStep === 'pick' && !name) return dbError(D.t('Choose a database first.'));
    const req = (dbRequest = new AbortController());
    dbError(''); $('db-go').disabled = true; $('db-go').textContent = D.t('One moment…');
    try {
      if (dbStep === 'server' && !sqlite) {
        const { databases } = await dbCall('databases', conn, req.signal);
        if (!databases.length) throw new Error(D.t('Connected, but this user cannot see any database.'));
        $('db-list').innerHTML = databases.map((d) => `<label><input type="radio" name="database" value="${esc(d.name)}">${esc(d.name)}${d.tables === null ? '' : `<small dir="auto">${D.t('{0|table|tables}', d.tables)}</small>`}</label>`).join('');
        const { password, ...keep } = conn;
        store.set('connection', { ...store.get('connection'), ...keep });
        dbStep = 'pick';
        return;
      }
      const { schema: out, warnings } = D.parseSQL((await dbCall('schema', { ...conn, database: name }, req.signal)).sql);
      if (!out.tables.length) throw new Error(D.t('Connected, but this user sees no tables here.'));
      const { password, ...keep } = conn;
      store.set('connection', keep);
      $('db-dialog').close();
      finishImport(out, warnings, sqlite ? name.split(/[\\/]/).pop() : name, target === 'merge');
    } catch (err) {
      if (!req.signal.aborted) dbError(err instanceof TypeError ? D.t('The local server is not responding. If you use ./serve, check that it is running.') : err.message);
    } finally { dbRequest = null; $('db-go').disabled = false; dbShow(dbStep); }
  });

  const FORMATS = {
    laravel: { label: 'Laravel migrations', files: () => D.toLaravel(schema) },
    mysql: { label: 'MySQL', ext: 'sql', text: () => D.toSQL(schema, 'mysql') },
    postgres: { label: 'PostgreSQL', ext: 'sql', text: () => D.toSQL(schema, 'postgres') },
    dbml: { label: 'DBML', ext: 'dbml', text: () => D.toDBML(schema) },
    json: { label: 'JSON (backup)', ext: 'json', text: () => JSON.stringify(schema, null, 2) },
    html: { label: 'HTML page', image: true, ext: 'html', text: () => D.toHTML(schema, title()), note: 'One file that opens in any browser, offline: the grouped diagram, the details of every table, and search.' },
    pdf: { label: 'PDF', image: true, note: 'The whole diagram on page one, then the table details. The print window opens: choose "Save as PDF".' },
    png: { label: 'PNG image', image: true }, svg: { label: 'SVG image', image: true, ext: 'svg', text: () => D.toSVG(schema, theme()) },
  };
  let format = 'laravel';
  const title = () => projects.find((p) => p.id === current)?.name || 'schema';
  function renderExport() {
    $('formats').innerHTML = Object.entries(FORMATS).map(([k, f]) => `<button type="button" data-format="${k}" aria-pressed="${k === format}">${D.t(f.label)}</button>`).join('');
    const f = FORMATS[format];
    $('export-text').hidden = $('copy').hidden = !!f.image;
    $('export-note').textContent = f.note ? D.t(f.note) : '';
    $('download').textContent = format === 'pdf' ? D.t('Save PDF') : D.t('Download');
    if (!f.image) $('export-text').value = f.files ? f.files().map((x) => `// ===== ${x.name}\n${x.text}`).join('\n') : f.text();
  }
  $('formats').addEventListener('click', (e) => { const b = e.target.closest('[data-format]'); if (b) { format = b.dataset.format; renderExport(); } });
  $('copy').addEventListener('click', async () => {
    const el = $('export-text');
    try { await navigator.clipboard.writeText(el.value); } catch { el.select(); document.execCommand('copy'); }
    $('copy').textContent = D.t('Copied'); setTimeout(() => ($('copy').textContent = D.t('Copy')), 1500);
  });
  $('download').addEventListener('click', async () => {
    const f = FORMATS[format], name = title().replace(/[\\/:*?"<>|]+/g, '-');
    if (f.files) return saveBlob(D.zip(f.files()), name + '-migrations.zip');
    if (format === 'pdf') return printPDF();
    if (format === 'png') { try { return saveBlob(await toPNG(), name + '.png'); } catch (e) { console.error(e); return toast(D.t('The browser could not create a PNG this large. Try SVG.')); } }
    saveBlob(new Blob([f.text()], { type: { svg: 'image/svg+xml', html: 'text/html' }[format] || 'text/plain' }), `${name}.${f.ext}`);
  });
  function saveBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  /* The browser's own PDF writer keeps the diagram vector, the text searchable and Arabic shaped. */
  function printPDF() {
    $('print-frame')?.remove();
    const frame = document.createElement('iframe'), old = document.title;
    frame.id = 'print-frame';
    frame.srcdoc = D.toHTML(schema, title());
    frame.onload = () => {
      document.title = title(); // suggested file name
      frame.contentWindow.addEventListener('afterprint', () => { document.title = old; });
      frame.contentWindow.focus(); frame.contentWindow.print();
    };
    document.body.append(frame);
  }
  async function toPNG() {
    const url = URL.createObjectURL(new Blob([D.toSVG(schema, theme())], { type: 'image/svg+xml' })), img = new Image();
    try {
      img.src = url; await img.decode();
      const k = Math.min(2, 8000 / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return await new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('toBlob failed'))), 'image/png'));
    } finally { URL.revokeObjectURL(url); }
  }

  /* ---------- toolbar ---------- */
  function deleteSelection() {
    if (!sel) return;
    const s0 = sel;
    mutate((s) => { if (s0.type === 'ref') s.refs.splice(s0.i, 1); else if (s0.type === 'group') s.tables.forEach((t) => { if (t.group === s.groups[s0.i].name) t.group = ''; }); else D.dropTable(s, s.tables[s0.i].name); sel = null; });
  }
  const ACT = {
    'new-project': async () => { const n = await ask(D.t('New diagram name'), D.t('New diagram')); if (n) createProject(n); },
    'rename-project': async () => {
      const n = await ask(D.t('New name'), projects.find((p) => p.id === current).name);
      if (n) { projects = (store.get('projects') || projects).map((p) => (p.id === current ? { ...p, name: n } : p)); store.set('projects', projects); renderProjects(); }
    },
    'delete-project': async () => {
      if (!(await ask(D.t('Delete "{0}" permanently? This cannot be undone.', projects.find((p) => p.id === current).name)))) return;
      projects = (store.get('projects') || projects).filter((p) => p.id !== current);
      store.set('projects', projects);
      clearTimeout(saveTimer); localStorage.removeItem('dbschema:p:' + current); current = '';
      if (projects.length) openProject(projects[0].id); else createProject(D.t('New diagram'));
    },
    undo: () => travel(undo, redo), redo: () => travel(redo, undo),
    layout: () => { mutate((s) => D.layout(s, D.size)); fit(); },
    group: () => { mutate((s) => { D.autoGroup(s); D.layout(s, D.size); sel = null; }); fit(); toast(schema.groups.length ? D.t('{0|group|groups}. Drag a group to move it, or right-click it for options.', schema.groups.length) : D.t('Not enough related tables to form groups.'), 6000); },
    suggest: () => {
      const found = D.suggestRefs(schema);
      if (!found.length) return toast(D.t('Column names suggest no missing relations.'));
      mutate((s) => { s.refs.push(...found); });
      toast([D.t('Added {0|relation|relations}:', found.length), ...found.slice(0, 15).map(refText), ...(found.length > 15 ? ['…'] : []), D.t('Ctrl+Z if you do not want them.')].join('\n'), 12000);
    },
    theme: () => { document.documentElement.dataset.theme = theme() === 'dark' ? 'light' : 'dark'; store.set('theme', theme()); themeLabel(); renderCanvas(); },
    lang: () => { D.lang = D.lang === 'ar' ? 'en' : 'ar'; store.set('lang', D.lang); D.applyLang(); themeLabel(); renderAll(); },
    import: () => { picked = []; $('files').value = ''; $('files-label').textContent = ''; $('import-text').value = ''; document.querySelector('[name=mode][value=new]').checked = true; $('import-error').hidden = true; $('import-dialog').showModal(); },
    connect: openConnect,
    export: () => { renderExport(); $('export-dialog').showModal(); },
    'add-table': (group = '', at = null) => {
      const p = at ? { x: Math.round(at.x), y: Math.round(at.y) } : freeSpot((svg.clientWidth / 2 - view.x) / view.k - 110, (svg.clientHeight / 2 - view.y) / view.k - 60);
      showTab('tables');
      mutate((s) => {
        s.tables.push(D.table(uniqueName('table', s.tables.map((t) => t.name)), { ...p, columns: [D.column('id', 'bigint unsigned', { pk: true, ai: true })] }));
        if (group) assignGroup(s.tables[s.tables.length - 1], group);
        sel = { type: 'table', i: s.tables.length - 1 };
      });
      const input = $('list').querySelector('.open [data-t=name]');
      const n = schema.tables[sel.i], x = n.x * view.k + view.x, y = n.y * view.k + view.y;
      if (x < 0 || y < 0 || x > svg.clientWidth - 230 * view.k || y > svg.clientHeight - 150 * view.k) centerOn(n);
      input?.scrollIntoView({ block: 'center' }); input?.select();
    },
    'zoom-in': () => zoom(1.2), 'zoom-out': () => zoom(1 / 1.2), 'zoom-reset': () => zoom(1 / view.k), fit,
  };
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b) ACT[b.dataset.act](); });
  $('project').addEventListener('change', (e) => openProject(e.target.value));
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]') || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
    // e.code covers an Arabic keyboard layout, where the Z key types another letter.
    if (mod && (k === 'z' || e.code === 'KeyZ')) { e.preventDefault(); e.shiftKey ? ACT.redo() : ACT.undo(); }
    else if (mod && (k === 'y' || e.code === 'KeyY')) { e.preventDefault(); ACT.redo(); }
    else if (k === 'delete' || k === 'backspace') { e.preventDefault(); deleteSelection(); }
    else if (k === 'escape') select(null);
    else if (k === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); space = true; svg.classList.add('space'); }
  });
  const spaceUp = () => { space = false; svg.classList.remove('space'); };
  document.addEventListener('keyup', (e) => { if (e.key === ' ') spaceUp(); });
  addEventListener('blur', spaceUp);

  function themeLabel() {
    const b = document.querySelector('[data-act=theme]');
    b.title = D.t(theme() === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'); b.setAttribute('aria-label', b.title);
  }

  /* ---------- start ---------- */
  D.lang = store.get('lang') === 'ar' ? 'ar' : 'en';
  D.applyLang();
  document.documentElement.dataset.theme = store.get('theme') || 'light';
  themeLabel();
  projects = store.get('projects') || [];
  const last = store.get('current');
  if (projects.length) openProject(projects.some((p) => p.id === last) ? last : projects[0].id);
  else createProject(D.t('Example: store'), D.parseDBML(SAMPLE).schema);
})();
