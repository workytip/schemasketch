/* Context menu. Items: { label, run, danger, disabled, checked, color, items } | '-' | { title } */
(function () {
  const D = window.DBV;
  let el = null, back = null;

  D.closeMenu = () => { if (!el) return; el.remove(); el = null; back?.focus?.({ preventScroll: true }); };
  D.openMenu = (x, y, items) => {
    D.closeMenu();
    back = document.activeElement;
    el = document.createElement('div');
    el.className = 'menu'; el.dir = document.documentElement.dir; el.setAttribute('role', 'menu');
    document.body.append(el);
    fill(items, x, y);
  };
  function fill(items, x, y) {
    el.replaceChildren(...items.filter(Boolean).map((it) => {
      if (it === '-') return document.createElement('hr');
      if (it.title) { const h = document.createElement('div'); h.className = 'menu-title'; h.dir = 'auto'; h.textContent = it.title; return h; }
      const b = document.createElement('button');
      b.type = 'button'; b.disabled = !!it.disabled;
      b.setAttribute('role', it.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
      if (it.checked !== undefined) b.setAttribute('aria-checked', it.checked);
      if (it.danger) b.className = 'danger';
      if (it.color) { const i = document.createElement('i'); i.style.background = it.color; b.append(i); }
      const s = document.createElement('span'); s.dir = 'auto'; s.textContent = it.label; b.append(s);
      if (it.items) b.append(D.lang === 'ar' ? '‹' : '›');
      b.onclick = () => { if (it.items) fill([{ title: it.label }, ...it.items], x, y); else { D.closeMenu(); it.run(); } };
      return b;
    }));
    const r = el.getBoundingClientRect();
    el.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px';
    el.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
    el.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  }
  addEventListener('pointerdown', (e) => { if (el && !el.contains(e.target)) D.closeMenu(); }, true);
  addEventListener('blur', D.closeMenu);
  addEventListener('resize', D.closeMenu);
  addEventListener('wheel', (e) => { if (el && !el.contains(e.target)) D.closeMenu(); }, { capture: true, passive: true });
  addEventListener('keydown', (e) => {
    if (!el) return;
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); D.closeMenu(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const all = [...el.querySelectorAll('button:not(:disabled)')], i = all.indexOf(document.activeElement);
      all[(i + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
    } else if (e.key !== 'Enter' && e.key !== ' ') return;
    e.stopPropagation();
  }, true);
})();
