// Small hand-rolled SVG charts with hover tooltips. No dependencies.
const NS = 'http://www.w3.org/2000/svg';
function s(tag, attrs = {}, text) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
}
function div(cls, text) {
  const d = document.createElement('div');
  if (cls) d.className = cls;
  if (text != null) d.textContent = text;
  return d;
}
function niceTicks(min, max, count = 4) {
  const span = max - min || 1;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((m) => span / m <= count) || step0;
  const out = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}
// Re-render whenever the container width changes (keeps text crisp at every size).
function responsive(wrap, draw) {
  let last = 0;
  const ro = new ResizeObserver(([e]) => {
    const w = Math.round(e.contentRect.width);
    if (w && w !== last) { last = w; draw(w); }
  });
  ro.observe(wrap);
}
function tooltip(wrap) {
  const tip = div('viz-tip');
  tip.hidden = true;
  wrap.append(tip);
  return {
    show(x, y, rows, title) {
      tip.replaceChildren();
      if (title) tip.append(div('viz-tip-title', title));
      for (const r of rows) {
        const row = div('viz-tip-row');
        if (r.color) { const sw = div('viz-sw'); sw.style.background = r.color; if (r.dashed) sw.classList.add('dashed'); row.append(sw); }
        row.append(div('viz-tip-name', r.name), div('viz-tip-val', r.value));
        tip.append(row);
      }
      tip.hidden = false;
      const W = wrap.clientWidth, tw = tip.offsetWidth;
      tip.style.left = Math.max(0, Math.min(W - tw, x + 12)) + 'px';
      tip.style.top = Math.max(0, y - tip.offsetHeight - 8) + 'px';
    },
    hide() { tip.hidden = true; },
  };
}
function legend(series) {
  const lg = div('viz-legend');
  for (const sr of series) {
    const item = div('viz-legend-item');
    const sw = div('viz-sw'); sw.style.background = sr.color; if (sr.dashed) sw.classList.add('dashed');
    item.append(sw, document.createTextNode(sr.name));
    lg.append(item);
  }
  return lg;
}

// series: [{ name, color, dashed, points: [{ x, y }] }]  (y null = gap)
// xs: ordered x values; xLabel(x) → short label; yInvert: rank-style (1 at top)
export function lineChart({ series, xs, xLabel = String, yInvert = false, yDomain, yFmt = String, height = 230, ariaLabel = 'Line chart' }) {
  const root = div('viz');
  if (series.length >= 2) root.append(legend(series));
  const wrap = div('viz-plot');
  root.append(wrap);
  const tip = tooltip(wrap);
  const vals = series.flatMap((sr) => sr.points.map((p) => p.y)).filter((v) => v != null);
  let [lo, hi] = yDomain || [Math.min(...vals), Math.max(...vals)];
  if (lo === hi) { lo -= 1; hi += 1; }
  const direct = series.length <= 4;

  responsive(wrap, (W) => {
    wrap.querySelector('svg')?.remove();
    const m = { l: 40, r: direct ? Math.min(110, W * 0.28) : 14, t: 10, b: 26 };
    const pw = W - m.l - m.r, ph = height - m.t - m.b;
    const xi = (x) => m.l + (xs.length === 1 ? pw / 2 : (xs.indexOf(x) / (xs.length - 1)) * pw);
    const yv = (v) => m.t + (yInvert ? (v - lo) / (hi - lo) : (hi - v) / (hi - lo)) * ph;
    const svg = s('svg', { width: W, height, role: 'img', 'aria-label': ariaLabel, class: 'viz-svg' });

    const ticks = niceTicks(lo, hi);
    if (yInvert && ticks[0] !== lo) ticks.unshift(lo); // always label #1 on rank charts
    for (const t of ticks) {
      const y = yv(t);
      svg.append(s('line', { x1: m.l, x2: m.l + pw, y1: y, y2: y, class: 'viz-grid' }));
      svg.append(s('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end', class: 'viz-axis' }, yFmt(t)));
    }
    const every = Math.max(1, Math.ceil(xs.length / Math.max(2, Math.floor(pw / 46))));
    xs.forEach((x, i) => {
      // label every Nth point; the last one only if it won't crowd its neighbour
      if (i % every && !(i === xs.length - 1 && i % every >= every * 0.6)) return;
      svg.append(s('text', { x: xi(x), y: height - 8, 'text-anchor': 'middle', class: 'viz-axis' }, xLabel(x)));
    });

    for (const sr of series) {
      let d = '', pen = false;
      for (const x of xs) {
        const p = sr.points.find((q) => q.x === x);
        if (!p || p.y == null) { pen = false; continue; }
        d += `${pen ? 'L' : 'M'}${xi(x).toFixed(1)},${yv(p.y).toFixed(1)}`;
        pen = true;
      }
      svg.append(s('path', { d, fill: 'none', stroke: sr.color, 'stroke-width': 2, 'stroke-dasharray': sr.dashed ? '5 4' : null, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      for (const p of sr.points) {
        if (p.y == null) continue;
        svg.append(s('circle', { cx: xi(p.x), cy: yv(p.y), r: 4, fill: sr.color, class: 'viz-dot' }));
      }
    }
    // direct end labels, nudged apart so they never collide
    if (direct) {
      const labels = series.map((sr) => {
        const pts = sr.points.filter((p) => p.y != null && xs.includes(p.x));
        const lastP = pts[pts.length - 1];
        return lastP && { sr, x: xi(lastP.x), y: yv(lastP.y) };
      }).filter(Boolean).sort((a, b) => a.y - b.y);
      for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 14) labels[i].y = labels[i - 1].y + 14;
      for (const l of labels) svg.append(s('text', { x: m.l + pw + 8, y: l.y + 4, class: 'viz-label' }, l.sr.name));
    }

    const cross = s('line', { y1: m.t, y2: m.t + ph, class: 'viz-cross', visibility: 'hidden' });
    svg.append(cross);
    const hit = s('rect', { x: m.l - 10, y: 0, width: pw + 20, height, fill: 'transparent' });
    hit.addEventListener('pointermove', (e) => {
      const box = svg.getBoundingClientRect();
      const px = e.clientX - box.left;
      const x = xs.reduce((best, x) => (Math.abs(xi(x) - px) < Math.abs(xi(best) - px) ? x : best), xs[0]);
      cross.setAttribute('x1', xi(x)); cross.setAttribute('x2', xi(x)); cross.setAttribute('visibility', 'visible');
      const rows = series.map((sr) => {
        const p = sr.points.find((q) => q.x === x);
        return { name: sr.name, color: sr.color, dashed: sr.dashed, y: p?.y, value: p?.y == null ? '—' : yFmt(p.y) };
      }).sort((a, b) => (a.y == null) - (b.y == null) || (yInvert ? a.y - b.y : b.y - a.y));
      tip.show(xi(x), e.clientY - box.top, rows, xLabel(x, true));
    });
    hit.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); tip.hide(); });
    svg.append(hit);
    wrap.prepend(svg);
  });
  return root;
}

// bars: [{ x, label, value (null = no bar), tip: [ {name, value} ] }]
export function barChart({ bars, color, yFmt = String, height = 200, ariaLabel = 'Bar chart', title = (b) => b.label }) {
  const root = div('viz');
  const wrap = div('viz-plot');
  root.append(wrap);
  const tip = tooltip(wrap);
  const max = Math.max(1, ...bars.map((b) => b.value || 0));
  const top = niceTicks(0, max).at(-1) >= max ? niceTicks(0, max).at(-1) : max;
  const maxBar = bars.reduce((a, b) => (b.value != null && (!a || b.value > a.value) ? b : a), null);

  responsive(wrap, (W) => {
    wrap.querySelector('svg')?.remove();
    const m = { l: 36, r: 8, t: 18, b: 24 };
    const pw = W - m.l - m.r, ph = height - m.t - m.b;
    const slot = pw / bars.length;
    const bw = Math.max(3, Math.min(28, slot - 4));
    const yv = (v) => m.t + ph - (v / top) * ph;
    const svg = s('svg', { width: W, height, role: 'img', 'aria-label': ariaLabel, class: 'viz-svg' });
    for (const t of niceTicks(0, top)) {
      svg.append(s('line', { x1: m.l, x2: m.l + pw, y1: yv(t), y2: yv(t), class: t === 0 ? 'viz-base' : 'viz-grid' }));
      svg.append(s('text', { x: m.l - 6, y: yv(t) + 4, 'text-anchor': 'end', class: 'viz-axis' }, yFmt(t)));
    }
    const every = Math.max(1, Math.ceil(bars.length / Math.max(2, Math.floor(pw / 30))));
    bars.forEach((b, i) => {
      const cx = m.l + slot * i + slot / 2;
      if (!(i % every)) svg.append(s('text', { x: cx, y: height - 7, 'text-anchor': 'middle', class: 'viz-axis' }, b.label));
      if (b.value != null && b.value > 0) {
        const y = yv(b.value), x = cx - bw / 2, r = Math.min(4, bw / 2, (m.t + ph - y));
        const base = m.t + ph;
        svg.append(s('path', { fill: color, d: `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${base}Z` }));
        if (b === maxBar) svg.append(s('text', { x: cx, y: y - 5, 'text-anchor': 'middle', class: 'viz-label' }, yFmt(b.value)));
      } else if (b.value == null) {
        svg.append(s('text', { x: cx, y: m.t + ph - 4, 'text-anchor': 'middle', class: 'viz-axis' }, '·'));
      }
      const hit = s('rect', { x: m.l + slot * i, y: 0, width: slot, height: m.t + ph, fill: 'transparent' });
      hit.addEventListener('pointerenter', (e) => {
        const box = svg.getBoundingClientRect();
        tip.show(cx, b.value ? yv(b.value) : m.t + ph - 10, b.tip || [{ name: 'Value', value: b.value == null ? '—' : yFmt(b.value) }], title(b));
      });
      hit.addEventListener('pointerleave', () => tip.hide());
      svg.append(hit);
    });
    wrap.prepend(svg);
  });
  return root;
}
