// The labels put on sections, shown over the map and the 3D as a dot with light text beside it.
// Where they crowd, the later ones keep only their dot until the pointer is over it.
const HIGH = 15, OFF = 8, font = k => `500 ${12 * k}px system-ui, sans-serif`, SIDES = ['right', 'left', 'above', 'below'];
const ruler = document.createElement('canvas').getContext('2d'), brief = t => t.length > 42 ? `${t.slice(0, 40).trim()}…` : t;
const wide = t => { ruler.font = font(1); return ruler.measureText(t).width + 2; };
const boxAt = (side, x, y, w) => side === 'right' ? [x + OFF, y - HIGH / 2, w, HIGH] : side === 'left' ? [x - OFF - w, y - HIGH / 2, w, HIGH] : [x - w / 2, side === 'above' ? y - OFF - HIGH : y + OFF, w, HIGH];
const meet = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

/** Finds room for each spot's text in a view w by h. Spots are { x, y, text, key }; `was` remembers sides, so that text stays put as the view moves.
 *  Long text is shortened, except where `full` is set and there is room for it. */
function arrange(spots, w, h, was = new Map(), full = false) {
  const seen = spots.filter(s => s.x > 0 && s.y > 0 && s.x < w && s.y < h), dots = seen.map(s => [s.x - 4, s.y - 4, 8, 8]), taken = [], named = [];
  return seen.map((s, i) => {
    let text = brief(s.text), size = wide(text); const fits = b => b[0] > 2 && b[1] > 2 && b[0] + b[2] < w - 2 && b[1] + b[3] < h - 2 && !taken.some(t => meet(b, t)) && !dots.some((d, j) => j !== i && meet(b, d));
    const room = () => [...new Set([was.get(s.key), ...SIDES])].find(q => q && fits(boxAt(q, s.x, s.y, size))) || '';
    let side = ''; if (full && text !== s.text) { size = wide(s.text); side = room(); if (side) text = s.text; else size = wide(text); } side ||= room();
    if (named.some(q => q.text === s.text && Math.hypot(q.x - s.x, q.y - s.y) < 150)) side = ''; else if (side) named.push(s); was.set(s.key, side); // two lines often name the same thing
    const box = boxAt(side || (s.x + OFF + size < w ? 'right' : 'left'), s.x, s.y, size); if (side) taken.push(box); return { ...s, text, all: s.text, side, box };
  });
}

/** Labels over a view. spots() gives where they are now, open(key) follows a click on one and menu(key, event) a right-click. */
export function makeLabels(host, before, spots, open, menu) {
  const layer = document.createElement('div'), was = new Map(); layer.className = 'names'; host.insertBefore(layer, before); let laid = [], near = null, from = null;
  function draw() {
    const all = spots(); if (!all.length && !laid.length) return; laid = arrange(all, host.clientWidth, host.clientHeight, was); if (near && !laid.some(s => s.key === near)) near = null;
    while (layer.children.length > laid.length) layer.lastChild.remove(); while (layer.children.length < laid.length) layer.append(Object.assign(document.createElement('span'), { innerHTML: '<i></i><b></b>' }));
    laid.forEach((s, i) => {
      const e = layer.children[i], [dot, text] = e.children; dot.style.translate = `${s.x}px ${s.y}px`; text.style.translate = `${s.box[0]}px ${s.box[1]}px`;
      const t = s.key === near ? s.all : s.text; if (text.textContent !== t) text.textContent = t; text.hidden = !s.side && s.key !== near; e.classList.toggle('near', s.key === near);
    });
    host.classList.toggle('onname', !!near);
  }
  const under = e => {
    if (e.target.tagName !== 'CANVAS') return null; const r = host.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    return laid.find(s => Math.hypot(s.x - x, s.y - y) < 9 || (s.side && x > s.box[0] && x < s.box[0] + s.box[2] && y > s.box[1] && y < s.box[1] + s.box[3]))?.key || null;
  };
  host.addEventListener('pointermove', e => { if (!laid.length) return; const k = e.buttons ? near : under(e); if (k !== near) { near = k; draw(); } });
  host.addEventListener('pointerleave', () => { if (near) { near = null; draw(); } });
  host.addEventListener('pointerdown', e => { from = [e.clientX, e.clientY]; }, true);
  host.addEventListener('click', e => { const k = laid.length && from && Math.hypot(e.clientX - from[0], e.clientY - from[1]) < 5 && under(e); if (k && open(k)) e.stopPropagation(); }, true);
  // The view would otherwise turn or slide with the same button.
  for (const t of ['pointerdown', 'mousedown']) host.addEventListener(t, e => { if ((e.button === 2 || (e.button === 0 && e.ctrlKey)) && laid.length && under(e)) e.stopPropagation(); }, true);
  host.addEventListener('contextmenu', e => { const k = laid.length && under(e); if (k) { e.preventDefault(); e.stopPropagation(); menu(k, e); } }, true);
  return draw;
}

/** The same, on a figure w by h drawn at k times that. */
export function paintLabels(g, spots, w, h, k, dark) {
  g.save(); g.font = font(k); g.textAlign = 'left'; g.textBaseline = 'middle'; g.lineJoin = 'round'; const [ink, edge] = dark ? ['#17202a', '#fff'] : ['#fff', '#000000b8'];
  for (const s of arrange(spots, w, h, new Map(), true)) {
    g.beginPath(); g.arc(s.x * k, s.y * k, 3 * k, 0, 7); g.strokeStyle = edge; g.lineWidth = 2.5 * k; g.stroke(); g.fillStyle = ink; g.fill();
    if (s.side) { const x = (s.box[0] + 1) * k, y = (s.box[1] + HIGH / 2) * k; g.lineWidth = 3 * k; g.strokeText(s.text, x, y); g.fillText(s.text, x, y); }
  }
  g.restore();
}
