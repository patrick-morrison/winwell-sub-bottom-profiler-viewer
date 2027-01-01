// The labels put on sections, shown over the map and the 3D as a dot with light text beside it.
// Where they crowd, the later ones keep only their dot until the pointer is over it.
const HIGH = 15, OFF = 8, font = k => `500 ${12 * k}px system-ui, sans-serif`, SIDES = ['right', 'left', 'above', 'below'];
const ruler = document.createElement('canvas').getContext('2d'), brief = t => t.length > 42 ? `${t.slice(0, 40).trim()}…` : t;
const wide = t => { ruler.font = font(1); return ruler.measureText(t).width + 2; };
const boxAt = (side, x, y, w) => side === 'right' ? [x + OFF, y - HIGH / 2, w, HIGH] : side === 'left' ? [x - OFF - w, y - HIGH / 2, w, HIGH] : [x - w / 2, side === 'above' ? y - OFF - HIGH : y + OFF, w, HIGH];
const meet = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

/** Finds room for each spot's text in a view w by h. Spots are { x, y, text, key }; `was` remembers sides, so that text stays put as the view moves.
 *  Long text is shortened, except where `full` is set and there is room for it. `busy` holds boxes to stay clear of. */
function arrange(spots, w, h, was = new Map(), full = false, busy = []) {
  const seen = spots.filter(s => s.x > 0 && s.y > 0 && s.x < w && s.y < h), dots = seen.map(s => [s.x - 4, s.y - 4, 8, 8]), named = seen.filter(s => s.put);
  // Text dragged somewhere stays there, and the rest makes room for it.
  const own = s => { const u = wide(s.text); return [Math.max(2, Math.min(w - u - 2, s.x + s.put[0] - u / 2)), Math.max(2, Math.min(h - HIGH - 2, s.y + s.put[1] - HIGH / 2)), u, HIGH]; }, taken = [...busy, ...named.map(own)];
  return seen.map((s, i) => {
    if (s.put) return { ...s, all: s.text, side: 'put', box: own(s) };
    let text = brief(s.text), size = wide(text); const fits = b => b[0] > 2 && b[1] > 2 && b[0] + b[2] < w - 2 && b[1] + b[3] < h - 2 && !taken.some(t => meet(b, t)) && !dots.some((d, j) => j !== i && meet(b, d));
    const room = () => [...new Set([was.get(s.key), ...SIDES])].find(q => q && fits(boxAt(q, s.x, s.y, size))) || '';
    let side = ''; if (full && text !== s.text) { size = wide(s.text); side = room(); if (side) text = s.text; else size = wide(text); } side ||= room();
    if (named.some(q => q.text === s.text && Math.hypot(q.x - s.x, q.y - s.y) < 150)) side = ''; else if (side) named.push(s); was.set(s.key, side); // two lines often name the same thing
    const box = boxAt(side || (s.x + OFF + size < w ? 'right' : 'left'), s.x, s.y, size); if (side) taken.push(box); return { ...s, text, all: s.text, side, box };
  });
}

/** Runs f at the next frame, or within 60 ms where frames have stopped. A Quest stops them for the page while someone is in AR, and the headset still needs what others change. */
export function soon(f) { let r = 0, t = 0; const go = () => { cancelAnimationFrame(r); clearTimeout(t); f(); }; r = requestAnimationFrame(go); t = setTimeout(go, 60); }

/** Opens a menu with a right-click that stays still, or by holding a finger down. A drag is left to the view. hit(e) says what is there. */
export function press(el, hit, menu, hold = () => true) {
  let at = null, timer = 0, eat = false, seen = false; const on = (t, f) => el.addEventListener(t, f, true), stop = () => { clearTimeout(timer); at = null; };
  on('pointerdown', e => {
    stop(); eat = false; seen = true; if (!e.isPrimary) return; at = { x: e.clientX, y: e.clientY, right: e.button === 2 || (e.button === 0 && e.ctrlKey) };
    const k = e.pointerType === 'touch' && hold() && hit(e); if (k) timer = setTimeout(() => { if (!at) return; at = null; eat = true; menu(k, e); }, 500);
  });
  on('pointermove', e => { if (at && Math.hypot(e.clientX - at.x, e.clientY - at.y) > (e.pointerType === 'touch' ? 9 : 4)) stop(); });
  on('pointerup', e => { const right = at?.right, k = right && hit(e); if (e.button !== 2 && !e.ctrlKey) seen = false; stop(); if (k) menu(k, e); });
  on('pointercancel', stop);
  on('click', e => { if (eat) { eat = false; e.preventDefault(); e.stopPropagation(); } });
  // The browser's own menu stays away. Only the keyboard's menu key arrives here with no press before it.
  on('contextmenu', e => { const k = hit(e); if (!k) return; e.preventDefault(); if (!seen) menu(k, e); seen = false; });
}

/** Labels over a view. spots() gives where they are now, open(key) follows a click on one, menu(key, event) a right-click, and busy() the boxes to stay clear of. */
export function makeLabels(host, before, spots, open, menu, busy = () => []) {
  const layer = document.createElement('div'), was = new Map(); layer.className = 'names'; host.insertBefore(layer, before); let laid = [], near = null, from = null;
  function draw() {
    const all = spots(); if (!all.length && !laid.length) return; const full = busy(); laid = arrange(all, host.clientWidth, host.clientHeight, was, false, full); if (near && !laid.some(s => s.key === near)) near = null;
    while (layer.children.length > laid.length) layer.lastChild.remove(); while (layer.children.length < laid.length) layer.append(Object.assign(document.createElement('span'), { innerHTML: '<i></i><b></b>' }));
    laid.forEach((s, i) => {
      const e = layer.children[i], [dot, text] = e.children; dot.style.translate = `${s.x}px ${s.y}px`; text.style.translate = `${s.box[0]}px ${s.box[1]}px`;
      const t = s.key === near ? s.all : s.text; if (text.textContent !== t) text.textContent = t; text.hidden = !s.side && s.key !== near; dot.hidden = s.key !== near && full.some(b => meet([s.x - 4, s.y - 4, 8, 8], b)); // never on top of a measurement's numbers
      e.classList.toggle('near', s.key === near);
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
  press(host, e => laid.length && under(e), menu);
  return draw;
}

/** The same, on a figure w by h drawn at k times that. A dot with no room for its text, under a measurement's numbers, or named already, is left out. Returns where each one went. */
export function paintLabels(g, spots, w, h, k, dark, busy = []) {
  g.save(); g.font = font(k); g.textAlign = 'left'; g.textBaseline = 'middle'; g.lineJoin = 'round'; const [ink, edge] = dark ? ['#17202a', '#fff'] : ['#fff', '#000000b8'];
  const all = arrange(spots, w, h, new Map(), true, busy).filter(s => s.side && !busy.some(b => meet([s.x - 4, s.y - 4, 8, 8], b)));
  for (const s of all) {
    // Text moved away from its dot gets a line back to it.
    const u = Math.max(s.box[0], Math.min(s.box[0] + s.box[2], s.x)), v = Math.max(s.box[1], Math.min(s.box[1] + s.box[3], s.y)); if (s.side === 'put' && Math.hypot(u - s.x, v - s.y) > OFF + 4) for (const [c, t] of [[edge, 3], [ink, 1.2]]) { g.beginPath(); g.moveTo(s.x * k, s.y * k); g.lineTo(u * k, v * k); g.strokeStyle = c; g.lineWidth = t * k; g.stroke(); }
    g.beginPath(); g.arc(s.x * k, s.y * k, 3 * k, 0, 7); g.strokeStyle = edge; g.lineWidth = 2.5 * k; g.stroke(); g.fillStyle = ink; g.fill();
    const x = (s.box[0] + 1) * k, y = (s.box[1] + HIGH / 2) * k; g.strokeStyle = edge; g.lineWidth = 3 * k; g.strokeText(s.text, x, y); g.fillText(s.text, x, y);
  }
  g.restore(); return all;
}
