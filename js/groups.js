/* Table groups: membership is table.group (a name); schema.groups holds the colours. */
(function (root) {
  const D = root.DBV;
  D.GROUP_COLORS = ['#2f80c2', '#c2702f', '#3f9a5a', '#a04fb0', '#c24a5c', '#8a8a2b', '#2b9a9a', '#6a62c9'];
  D.nextColor = (s) => D.GROUP_COLORS.find((c) => !s.groups.some((g) => g.color === c)) || D.GROUP_COLORS[s.groups.length % D.GROUP_COLORS.length];

  /* Every used group has an entry, every entry is used. Also upgrades diagrams saved before groups. */
  D.tidyGroups = (s) => {
    s.groups = s.groups || [];
    for (const t of s.tables) {
      t.group = t.group || '';
      if (t.group && !s.groups.some((g) => g.name === t.group)) s.groups.push({ name: t.group, color: D.nextColor(s) });
    }
    s.groups = s.groups.filter((g) => s.tables.some((t) => t.group === g.name));
    return s;
  };

  const SYSTEM = new Set(['migrations', 'cache', 'cache_locks', 'jobs', 'job_batches', 'failed_jobs', 'sessions', 'password_reset_tokens', 'password_resets', 'personal_access_tokens',
    'telescope_entries', 'telescope_entries_tags', 'telescope_monitoring']);

  /* Greedy modularity clustering. Links to hub tables (users) weigh less, or everything joins
     one group; a shared name prefix (ai_messages, ai_reports) counts as a weak link. */
  D.autoGroup = (s) => {
    const app = s.tables.filter((t) => !SYSTEM.has(t.name)), at = new Map(app.map((t, i) => [t.name, i])), n = app.length;
    const W = Array.from({ length: n }, () => new Map()), degree = {}, incoming = {};
    const link = (a, b, w) => { if (a !== b) { W[a].set(b, (W[a].get(b) || 0) + w); W[b].set(a, (W[b].get(a) || 0) + w); } };
    for (const r of s.refs) if (r.from.table !== r.to.table) {
      incoming[r.to.table] = (incoming[r.to.table] || 0) + 1;
      for (const e of [r.from, r.to]) degree[e.table] = (degree[e.table] || 0) + 1;
    }
    for (const r of s.refs) if (at.has(r.from.table) && at.has(r.to.table)) link(at.get(r.from.table), at.get(r.to.table), 1 / incoming[r.to.table] ** 0.7);
    const stem = (name) => name.split('_')[0].replace(/s$/, '');
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (stem(app[i].name) === stem(app[j].name)) link(i, j, 0.35);

    const total = W.reduce((a, m) => a + [...m.values()].reduce((x, y) => x + y, 0), 0) || 1;
    const share = W.map((m) => [...m.values()].reduce((x, y) => x + y, 0) / total), members = app.map((t) => [t]);
    for (;;) {
      let best = 1e-9, pair = null;
      W.forEach((m, i) => m.forEach((w, j) => { if (i < j) { const gain = 2 * (w / total - share[i] * share[j]); if (gain > best) { best = gain; pair = [i, j]; } } }));
      if (!pair) break;
      const [i, j] = pair;
      W[j].forEach((w, k) => { W[k].delete(j); if (k !== i) { W[i].set(k, (W[i].get(k) || 0) + w); W[k].set(i, W[i].get(k)); } });
      W[j] = new Map(); share[i] += share[j]; share[j] = 0; members[i].push(...members[j]); members[j] = [];
    }
    s.tables.forEach((t) => (t.group = ''));
    s.groups = [];
    const add = (name, list) => { s.groups.push({ name, color: D.nextColor(s) }); list.forEach((t) => (t.group = name)); };
    members.filter((m) => m.length > 1).sort((a, b) => b.length - a.length)
      .forEach((m) => add(m.reduce((a, b) => ((degree[b.name] || 0) > (degree[a.name] || 0) ? b : a)).name, m));
    const sys = s.tables.filter((t) => SYSTEM.has(t.name));
    if (sys.length > 1) add('system', sys);
    return s;
  };

  D.GROUP_PAD = 22; D.GROUP_HEAD = 40;
  D.groupBox = (s, g, size) => {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const t of s.tables) if (t.group === g.name) { const z = size(t); a = Math.min(a, t.x); b = Math.min(b, t.y); c = Math.max(c, t.x + z.w); d = Math.max(d, t.y + z.h); }
    const P = D.GROUP_PAD, H = D.GROUP_HEAD;
    return { x: a - P, y: b - H, w: c - a + 2 * P, h: d - b + H + P };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
