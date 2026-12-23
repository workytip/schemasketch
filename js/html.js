/* Standalone HTML document: pannable diagram + table reference. Printing it gives the PDF. */
(function (root) {
  const D = root.DBV, esc = D.esc;

  const CSS = `*{box-sizing:border-box}body{margin:0;height:100vh;display:flex;font:14px/1.5 system-ui,"Noto Sans Arabic","Segoe UI",sans-serif;color:#17211f;background:#fff}
#d{flex:1;position:relative;overflow:hidden;background:#eef1f1;min-width:0}#d svg{width:100%;height:100%;display:block;cursor:grab;touch-action:none;user-select:none}
#z{position:absolute;left:14px;bottom:14px;display:flex;gap:4px}button,input{font:inherit;border:1px solid #d3dbd9;border-radius:6px;padding:5px 11px;background:#fff;color:inherit}button{cursor:pointer}
#r{width:560px;overflow-y:auto;padding:16px;border-inline-start:1px solid #d3dbd9}h1{font-size:20px;margin:0}#r>p{color:#5d6b68;margin:2px 0 12px}#q{width:100%;margin-bottom:8px}
h2{font-size:15px;margin:22px 0 8px;padding:5px 10px;border-radius:6px}.t{margin:0 0 16px;break-inside:avoid}.t h3{font:600 14px ui-monospace,"DejaVu Sans Mono",Consolas,monospace;margin:0 0 4px;cursor:pointer}
.t p{margin:0 0 4px;color:#5d6b68}table{width:100%;border-collapse:collapse;direction:ltr;text-align:left;font:12px/1.45 ui-monospace,"DejaVu Sans Mono",Consolas,monospace}
td,th{border-bottom:1px solid #e3e9e7;padding:3px 6px;vertical-align:top;overflow-wrap:anywhere}th{color:#5d6b68;font-weight:600}.n{color:#5d6b68;font-family:system-ui,"Noto Sans Arabic",sans-serif}
@media(max-width:800px){body{flex-direction:column}#r{width:100%;height:50%;border:0}}`;

  const JS = `(function(){var s=document.querySelector('#d svg'),o=s.getAttribute('viewBox').split(' ').map(Number),v=o.slice(),p=null;
function set(){s.setAttribute('viewBox',v.join(' '))}function k(){return Math.max(v[2]/s.clientWidth,v[3]/s.clientHeight)}
function zoom(f,x,y){var w=Math.min(o[2]*3,Math.max(300,v[2]*f));f=w/v[2];v[0]+=v[2]*(1-f)*x;v[1]+=v[3]*(1-f)*y;v[2]*=f;v[3]*=f;set()}
s.addEventListener('wheel',function(e){e.preventDefault();var r=s.getBoundingClientRect(),q=k();zoom(e.deltaY>0?1.12:1/1.12,.5+(e.clientX-r.left-r.width/2)*q/v[2],.5+(e.clientY-r.top-r.height/2)*q/v[3])},{passive:false});
s.addEventListener('pointerdown',function(e){p=[e.clientX,e.clientY,v[0],v[1],e.target.closest('.table')];s.setPointerCapture(e.pointerId)});
s.addEventListener('pointermove',function(e){if(p){v[0]=p[2]-(e.clientX-p[0])*k();v[1]=p[3]-(e.clientY-p[1])*k();set()}});
s.addEventListener('pointerup',function(e){if(p&&p[4]&&Math.hypot(e.clientX-p[0],e.clientY-p[1])<4)document.getElementById('t'+p[4].dataset.table).scrollIntoView();p=null});
s.addEventListener('pointercancel',function(){p=null});
document.getElementById('z').onclick=function(e){var a=e.target.dataset.z;if(a==='0'){v=o.slice();set()}else if(a)zoom(+a,.5,.5)};
document.getElementById('r').addEventListener('click',function(e){var h=e.target.closest('h3');if(!h)return;var b=h.dataset.b.split(' ').map(Number),w=Math.max(b[2]*2.5,900);v=[b[0]+b[2]/2-w/2,b[1]+b[3]/2-w*o[3]/o[2]/2,w,w*o[3]/o[2]];set()});
document.getElementById('q').oninput=function(){var q=this.value.toLowerCase();document.querySelectorAll('.t').forEach(function(t){t.hidden=t.textContent.toLowerCase().indexOf(q)<0});
document.querySelectorAll('section').forEach(function(x){x.hidden=!x.querySelector('.t:not([hidden])')})};
addEventListener('beforeprint',function(){v=o.slice();set()})})()`;

  D.toHTML = (s, title) => {
    const svg = D.toSVG(s, 'light'), [, W, H] = /width="([\d.]+)" height="([\d.]+)"/.exec(svg).map(Number);
    // PDF pages stop at 14400pt; very wide diagrams are scaled, and stay vector.
    const k = Math.min(1, 9000 / Math.max(W, H)), pw = Math.ceil(W * k), ph = Math.ceil(H * k);
    const print = `@page{size:A4;margin:14mm}@page diagram{size:${pw}px ${ph}px;margin:0}@media print{*{-webkit-print-color-adjust:exact;print-color-adjust:exact}body{display:block;height:auto}
#d{page:diagram;width:${pw}px;height:${ph - 1}px;break-after:page}#d svg{width:${pw}px;height:${ph - 1}px}#r{width:auto;border:0;padding:0;overflow:visible}#z,#q{display:none}h2{break-after:avoid}}`;
    const card = (t) => {
      const i = s.tables.indexOf(t), z = D.size(t);
      const rows = t.columns.map((c) => {
        const r = s.refs.find((x) => x.from.table === t.name && x.from.columns.includes(c.name));
        const key = [D.isPk(t, c.name) && 'PK', r && 'FK → ' + r.to.table + '.' + (r.to.columns[r.from.columns.indexOf(c.name)] || ''), c.unique && 'unique'].filter(Boolean).join(', ');
        const extra = [c.nullable && 'null', c.ai && 'auto increment', c.default !== null && 'default ' + c.default].filter(Boolean).join(', ');
        return `<tr><td>${esc(c.name)}${c.note ? `<div class="n" dir="auto">${esc(c.note)}</div>` : ''}</td><td>${esc(c.type)}</td><td>${esc(key)}</td><td>${esc(extra)}</td></tr>`;
      }).join('');
      const idx = t.indexes.filter((x) => !x.pk).map((x) => (x.unique ? 'unique' : 'index') + ' (' + x.columns.join(', ') + ')').join(' · ');
      return `<div class="t" id="t${i}"><h3 dir="ltr" data-b="${t.x} ${t.y} ${z.w} ${z.h}">${esc(t.name)}</h3>${t.note ? `<p dir="auto">${esc(t.note)}</p>` : ''}<table><tr><th>column</th><th>type</th><th>key</th><th></th></tr>${rows}</table>${idx ? `<p dir="ltr">${esc(idx)}</p>` : ''}</div>`;
    };
    const section = (name, color, list) => (list.length ? `<section>${name ? `<h2 dir="auto" style="background:${esc(color)}22;border-inline-start:4px solid ${esc(color)}">${esc(name)}</h2>` : ''}${list.map(card).join('')}</section>` : '');
    const body = s.groups.map((g) => section(g.name, g.color, s.tables.filter((t) => t.group === g.name))).join('') + section(s.groups.length ? D.t('Ungrouped tables') : '', '#7d8d89', s.tables.filter((t) => !t.group));
    return `<!DOCTYPE html>
<html lang="${D.lang}" dir="${D.lang === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${CSS}${print}</style></head>
<body><div id="d" dir="ltr">${svg}<div id="z"><button data-z="1.25">−</button><button data-z="0.8">+</button><button data-z="0">${D.t('Fit all')}</button></div></div>
<main id="r"><h1 dir="auto">${esc(title)}</h1><p>${D.t('{0|table|tables}, {1|relation|relations}', s.tables.length, s.refs.length)}</p><input id="q" type="search" placeholder="${D.t('Search tables or columns')}">${body}</main><script>${JS}</script></body></html>
`;
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
