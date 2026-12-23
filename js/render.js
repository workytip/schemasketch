/* Schema → SVG markup. Colours are inline attributes so the same markup exports as a file. */
(function (root) {
  const D = root.DBV;
  const ROW = 26, HEAD = 34, PAD = 12;
  const MONO = 'ui-monospace, "JetBrains Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace';
  D.THEMES = {
    light: { bg: '#eef1f1', card: '#ffffff', ink: '#17211f', mute: '#66756f', line: '#c3cdca', rule: '#e8edeb', edge: '#7d8d89', accent: '#0f766e', key: '#9a5b00' },
    dark: { bg: '#111817', card: '#1a2322', ink: '#e4ebe9', mute: '#93a29f', line: '#3b4b48', rule: '#27322f', edge: '#7c8f8a', accent: '#4fc3b5', key: '#e8b04b' },
  };
  D.DEFAULT_COLOR = '#33524e';
  D.esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const esc = D.esc, cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

  const ctx = root.document && document.createElement('canvas').getContext('2d');
  const cache = new Map();
  const measure = (s, font) => {
    const k = font + s;
    if (!cache.has(k)) { ctx.font = font; cache.set(k, ctx.measureText(s).width); }
    return cache.get(k);
  };
  const F = { name: `13px ${MONO}`, type: `12px ${MONO}`, head: `600 13.5px ${MONO}`, group: `700 14px ${MONO}` };
  const typeText = (c) => cut(c.type, 22) + (c.nullable ? '?' : '');

  D.size = (t) => {
    let w = Math.max(170, measure(cut(t.name, 40), F.head) + 2 * PAD);
    for (const c of t.columns) w = Math.max(w, PAD + 28 + measure(cut(c.name, 36), F.name) + 26 + measure(typeText(c), F.type) + PAD);
    return { w: Math.ceil(w), h: HEAD + Math.max(1, t.columns.length) * ROW + 6 };
  };

  const headInk = (hex) => {
    const h = hex.length === 4 ? hex.replace(/[^#]/g, '$&$&') : hex;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.substr(i, 2), 16));
    return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? '#14201d' : '#ffffff';
  };

  D.renderTable = (s, t, i, th, o = {}) => {
    const { w, h } = D.size(t), fill = t.color || D.DEFAULT_COLOR, on = o.selected;
    const fks = new Set(s.refs.filter((r) => r.from.table === t.name).flatMap((r) => r.from.columns));
    let x = `<g class="table" data-table="${i}" transform="translate(${t.x},${t.y})">` +
      `<rect width="${w}" height="${h}" rx="7" fill="${th.card}" stroke="${on ? th.accent : th.line}" stroke-width="${on ? 2.5 : 1}"/>` +
      `<g class="t-head"><path d="M0 ${HEAD}V7a7 7 0 0 1 7-7H${w - 7}a7 7 0 0 1 7 7V${HEAD}Z" fill="${esc(fill)}"/>` +
      `<text x="${PAD}" y="22" font-size="13.5" font-weight="600" fill="${headInk(fill)}">${esc(cut(t.name, 40))}</text>${t.note ? `<title>${esc(t.note)}</title>` : ''}</g>`;
    t.columns.forEach((c, k) => {
      const y = HEAD + 3 + k * ROW, pk = D.isPk(t, c.name), fk = fks.has(c.name);
      const tip = [c.name + '  ' + c.type, c.nullable && 'nullable', c.unique && 'unique', c.ai && 'auto increment', c.default !== null && 'default ' + c.default, c.note].filter(Boolean).join('\n');
      x += `<g class="row" data-col="${k}"><rect class="row-bg" x="1.5" y="${y}" width="${w - 3}" height="${ROW}" fill="${th.card}"/>` +
        (k ? `<path d="M${PAD} ${y}H${w - PAD}" stroke="${th.rule}"/>` : '') +
        (pk || fk ? `<text x="${PAD}" y="${y + 17}" font-size="10" font-weight="700" fill="${pk ? th.key : th.accent}">${pk ? 'PK' : 'FK'}</text>` : '') +
        `<text x="${PAD + 24}" y="${y + 17.5}" font-size="13" ${pk ? 'font-weight="600" ' : ''}fill="${th.ink}">${esc(cut(c.name, 36))}</text>` +
        `<text x="${w - PAD}" y="${y + 17.5}" font-size="12" text-anchor="end" fill="${th.mute}">${esc(typeText(c))}</text>` +
        (o.plain ? '' : `<title>${esc(tip)}</title>` + [0, w].map((cx) => `<circle class="handle" cx="${cx}" cy="${y + ROW / 2}" r="6" fill="${th.accent}" stroke="${th.card}" stroke-width="2"/>`).join('')) + '</g>';
    });
    if (!t.columns.length) x += `<text x="${PAD}" y="${HEAD + 20}" font-size="12" fill="${th.mute}">—</text>`;
    return x + '</g>';
  };

  D.rowY = (t, col) => t.y + HEAD + 3 + Math.max(0, t.columns.findIndex((c) => c.name === col)) * ROW + ROW / 2;

  /* Orthogonal route with rounded corners, plus crow's-foot ends. */
  D.route = (s, r, n) => {
    const a = D.findTable(s, r.from.table), b = D.findTable(s, r.to.table);
    const aw = D.size(a).w, bw = D.size(b).w, y1 = D.rowY(a, r.from.columns[0]), y2 = D.rowY(b, r.to.columns[0]);
    const lane = ((n % 7) - 3) * 6, G = 46;
    let x1, x2, d1, d2, mid;
    if (a !== b && a.x >= b.x + bw + G) { x1 = a.x; d1 = -1; x2 = b.x + bw; d2 = 1; mid = (x1 + x2) / 2 + Math.max(-1, Math.min(1, lane / 18)) * Math.max(0, (x1 - x2) / 2 - 20) * 0.6; }
    else if (a !== b && b.x >= a.x + aw + G) { x1 = a.x + aw; d1 = 1; x2 = b.x; d2 = -1; mid = (x1 + x2) / 2 + Math.max(-1, Math.min(1, lane / 18)) * Math.max(0, (x2 - x1) / 2 - 20) * 0.6; }
    else { x1 = a.x + aw; x2 = b.x + bw; d1 = d2 = 1; mid = Math.max(x1, x2) + 34 + lane; }
    const dy = y2 - y1, R = Math.min(9, Math.abs(dy) / 2, Math.abs(mid - x1), Math.abs(mid - x2)), v = Math.sign(dy);
    const s1 = Math.sign(mid - x1), s2 = Math.sign(x2 - mid);
    const d = Math.abs(dy) < 1 && d1 !== d2 ? `M${x1} ${y1}H${x2}`
      : `M${x1} ${y1}H${mid - s1 * R}Q${mid} ${y1} ${mid} ${y1 + v * R}V${y2 - v * R}Q${mid} ${y2} ${mid + s2 * R} ${y2}H${x2}`;
    const crow = (x, y, k) => `M${x} ${y - 6}L${x + k * 12} ${y}L${x} ${y + 6}`, bar = (x, y, k) => `M${x + k * 9} ${y - 6}V${y + 6}`;
    const ends = (r.kind === 'one' ? bar : crow)(x1, y1, d1) + (r.kind === 'm2m' ? crow : bar)(x2, y2, d2);
    return { d, ends };
  };
  D.renderEdge = (s, r, i, th, o = {}) => {
    const { d, ends } = D.route(s, r, i), c = o.on ? th.accent : th.edge, w = o.on ? 2.25 : 1.4;
    return `<g class="edge" data-ref="${i}" fill="none" opacity="${o.dim ? 0.3 : 1}">${o.plain ? '' : `<path class="hit" d="${d}" stroke="transparent" stroke-width="14"/>`}` +
      `<path class="line" d="${d}" stroke="${c}" stroke-width="${w}"/><path class="ends" d="${ends}" stroke="${c}" stroke-width="${w}"/></g>`;
  };

  D.renderGroup = (s, g, i, th, o = {}) => {
    if (!s.tables.some((t) => t.group === g.name)) return ''; // its last table is being dragged out
    const b = D.groupBox(s, g, D.size), c = esc(g.color), label = cut(g.name, 40), w = Math.ceil(measure(label, F.group)) + 24;
    return `<g class="group" data-group="${i}"><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="14" fill="${c}" fill-opacity=".11" stroke="${c}" stroke-opacity="${o.selected ? 1 : 0.4}" stroke-width="${o.selected ? 2.5 : 1.2}"/>` +
      `<g class="g-label"><rect x="${b.x + 8}" y="${b.y + 7}" width="${w}" height="24" rx="6" fill="${c}" fill-opacity=".22"/><text x="${b.x + 8 + w / 2}" y="${b.y + 24}" text-anchor="middle" font-size="14" font-weight="700" fill="${th.ink}">${esc(label)}</text></g></g>`;
  };
  D.bounds = (s) => {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const t of s.tables) { const z = D.size(t); a = Math.min(a, t.x); b = Math.min(b, t.y); c = Math.max(c, t.x + z.w); d = Math.max(d, t.y + z.h); }
    for (const g of s.groups) { const z = D.groupBox(s, g, D.size); a = Math.min(a, z.x); b = Math.min(b, z.y); c = Math.max(c, z.x + z.w); d = Math.max(d, z.y + z.h); }
    return s.tables.length ? { x: a, y: b, w: c - a, h: d - b } : { x: 0, y: 0, w: 400, h: 200 };
  };
  D.FONT = MONO;
  D.toSVG = (s, theme) => {
    const th = D.THEMES[theme], b = D.bounds(s), m = 70, W = b.w + 2 * m, H = b.h + 2 * m;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="${b.x - m} ${b.y - m} ${W} ${H}" font-family="${esc(MONO)}">` +
      `<rect x="${b.x - m}" y="${b.y - m}" width="${W}" height="${H}" fill="${th.bg}"/>` +
      s.groups.map((g, i) => D.renderGroup(s, g, i, th)).join('') + s.refs.map((r, i) => D.renderEdge(s, r, i, th, { plain: true })).join('') + s.tables.map((t, i) => D.renderTable(s, t, i, th, { plain: true })).join('') + '</svg>';
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
