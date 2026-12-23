/* Layered auto-layout: referenced tables on the left, dependants to their right. */
(function (root) {
  const D = root.DBV;
  const GX = 110, GY = 36, MAX_H = 1500;

  /* size(table) → {w,h}. Only places tables in `only` when given (keeps the rest). */
  D.layout = (s, size, only) => {
    if (!only && s.groups.length) return layoutGroups(s, size);
    const T = new Map(s.tables.map((t) => [t.name, { t, ...size(t), adj: new Set(), out: new Set() }]));
    for (const r of s.refs) {
      if (r.from.table === r.to.table) continue;
      const a = T.get(r.from.table), b = T.get(r.to.table);
      a.adj.add(b); b.adj.add(a); a.out.add(b);
    }
    if (only) {
      let y = Math.max(0, ...s.tables.filter((t) => t.x !== null).map((t) => t.y + size(t).h + 80)), x = 0, row = 0;
      for (const t of only) {
        const z = size(t);
        if (x && x + z.w > 1600) { x = 0; y += row + GY; row = 0; }
        t.x = x; t.y = y; x += z.w + 60; row = Math.max(row, z.h);
      }
      return;
    }

    const seen = new Set(), groups = [], single = [];
    for (const n of T.values()) {
      if (seen.has(n)) continue;
      const g = [n];
      seen.add(n);
      for (let i = 0; i < g.length; i++) for (const m of g[i].adj) if (!seen.has(m)) { seen.add(m); g.push(m); }
      (g.length > 1 ? groups : single).push(g);
    }
    groups.sort((a, b) => b.length - a.length);

    let top = 0;
    const place = (cols) => {
      const heights = cols.map((c) => c.reduce((h, n) => h + n.h + GY, -GY)), H = Math.max(...heights);
      let x = 0;
      cols.forEach((c, i) => {
        let y = top + (H - heights[i]) / 2;
        for (const n of c) { n.t.x = Math.round(x); n.t.y = Math.round(y); y += n.h + GY; }
        x += Math.max(...c.map((n) => n.w)) + GX;
      });
      top += H + 90;
    };

    for (const g of groups) {
      const depth = new Map(), stack = new Set();
      const rank = (n) => {
        if (depth.has(n)) return depth.get(n);
        if (stack.has(n)) return -1;
        stack.add(n);
        let d = 0;
        for (const m of n.out) d = Math.max(d, rank(m) + 1);
        stack.delete(n);
        depth.set(n, d);
        return d;
      };
      g.forEach(rank);
      const layers = [];
      g.forEach((n) => (layers[depth.get(n)] = layers[depth.get(n)] || []).push(n));
      const L = layers.filter(Boolean);
      const pos = new Map();
      const index = (l) => l.forEach((n, i) => pos.set(n, (i + 0.5) / l.length));
      L.forEach(index);
      for (let k = 0; k < 6; k++) for (const l of k % 2 ? L.slice().reverse() : L) {
        const bar = new Map(l.map((n) => [n, [...n.adj].reduce((a, m) => a + pos.get(m), 0) / n.adj.size]));
        l.sort((a, b) => bar.get(a) - bar.get(b));
        index(l);
      }
      const cols = [];
      for (const l of L) {
        let c = [], h = 0;
        for (const n of l) {
          if (c.length && h + n.h > MAX_H) { cols.push(c); c = []; h = 0; }
          c.push(n); h += n.h + GY;
        }
        cols.push(c);
      }
      place(cols);
    }
    if (single.length) {
      const list = single.map((g) => g[0]).sort((a, b) => a.h - b.h);
      let x = 0, row = 0;
      for (const n of list) {
        if (x && x + n.w > 1800) { x = 0; top += row + GY; row = 0; }
        n.t.x = x; n.t.y = top; x += n.w + 60; row = Math.max(row, n.h);
      }
    }
  };

  /* Lay out each group on its own, then pack the boxes in rows, linked groups close together. */
  function layoutGroups(s, size) {
    const boxes = [...s.groups.map((g) => g.name), ''].map((name) => {
      const tables = s.tables.filter((t) => t.group === name), own = new Set(tables.map((t) => t.name));
      if (!tables.length) return null;
      D.layout({ tables, groups: [], refs: s.refs.filter((r) => own.has(r.from.table) && own.has(r.to.table)) }, size);
      return { name, tables, own, ...D.groupBox(s, { name }, size) };
    }).filter(Boolean);
    const links = (a, b) => s.refs.filter((r) => (a.own.has(r.from.table) && b.own.has(r.to.table)) || (b.own.has(r.from.table) && a.own.has(r.to.table))).length;
    const rest = boxes.slice().sort((a, b) => b.w * b.h - a.w * a.h), order = [rest.shift()];
    while (rest.length) {
      const score = (b) => (b.name ? order.reduce((n, o, i) => n + links(o, b) * (i >= order.length - 2 ? 2 : 1), 0) : -1); // ungrouped tables last
      rest.sort((a, b) => score(b) - score(a));
      order.push(rest.shift());
    }
    // Try several row widths; keep the packing closest to a 1.6 screen shape with least waste.
    const GAP = 70, pack = (limit) => {
      let x = 0, y = 0, row = 0, W = 0;
      const at = order.map((b) => {
        if (x && x + b.w > limit) { x = 0; y += row + GAP; row = 0; }
        const p = [x, y];
        x += b.w + GAP; row = Math.max(row, b.h); W = Math.max(W, x - GAP);
        return p;
      });
      return { at, cost: Math.max(W / 1.6, y + row) };
    };
    const widest = Math.max(...order.map((b) => b.w)), all = order.reduce((n, b) => n + b.w + GAP, 0);
    let best = null;
    for (let i = 0; i <= 24; i++) { const p = pack(widest + ((all - widest) * i) / 24); if (!best || p.cost < best.cost) best = p; }
    order.forEach((b, i) => b.tables.forEach((t) => { t.x = Math.round(t.x - b.x + best.at[i][0]); t.y = Math.round(t.y - b.y + best.at[i][1]); }));
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
