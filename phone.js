// The phone layout: a bar at the bottom steps through the lines, and panels come up from below it.
const $ = id => document.getElementById(id), body = document.body.classList;

/** True on a phone, held either way up. The page's head puts the same answer on <html> before anything is drawn. */
export const phone = matchMedia(window.PHONE);

/** Two fingers on a view act as its wheel: they zoom it, and move it too where `pan` is set. One finger is left as it was. */
export function pinch(el, pan) {
  const down = new Map(), on = (t, f) => el.addEventListener(t, f, true); let was = null, mine = false, over = null;
  const both = () => { const [a, b] = [...down.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) }; };
  const turn = (at, more) => over.dispatchEvent(new WheelEvent('wheel', { clientX: at.x, clientY: at.y, bubbles: true, cancelable: true, ...more }));
  on('pointerdown', e => {
    if (e.pointerType !== 'touch') return; if (e.isPrimary) { down.clear(); was = null; over = e.target; }
    down.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (down.size < 2) return; e.stopImmediatePropagation(); if (was || down.size > 2) return;
    // Whatever the first finger had started is dropped.
    mine = true; over.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: e.pointerId, pointerType: 'touch' })); mine = false; was = both();
  });
  on('pointermove', e => {
    if (!down.has(e.pointerId)) return; down.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (!was) return; e.stopImmediatePropagation(); if (down.size !== 2) return;
    const at = both(); turn(at, { ctrlKey: true, deltaY: 100 * Math.log(was.gap / at.gap) }); if (pan) turn(at, { deltaX: was.x - at.x, deltaY: was.y - at.y }); was = at;
  });
  for (const t of ['pointerup', 'pointercancel']) on(t, e => { if (mine || !down.delete(e.pointerId) || !was) return; e.stopImmediatePropagation(); if (!down.size) was = null; });
}

/** Sets the page out for the screen it is on. step(by) goes along the lines and changed() follows a switch between layouts. Returns bar(line, i, n), which says what is open. */
export function makePhone({ step, changed, closeHow }) {
  const homes = new Map(), aside = document.querySelector('aside'), pop = $('filters').querySelector('.pop'), pop3 = $('settings').querySelector('.pop'), label = id => $(id).closest('label');
  /** Puts something elsewhere on a phone, and back where it came from on a larger screen. */
  function place(e, put) { if (!homes.has(e)) { const c = document.createComment(''); e.before(c); homes.set(e, c); } if (phone.matches) put(e); else homes.get(e).after(e); }
  function sheet(open) { if (open === body.contains('sheet')) return; if (open) closeHow(); body.toggle('sheet', open); $('l-open').setAttribute('aria-expanded', open); if (open) aside.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'center' }); }
  function fit() {
    sheet(false); place(aside, e => $('linebar').before(e));
    for (const e of [label('from'), label('l-show'), label('floor')]) place(e, q => pop.prepend(q));
    for (const e of [$('m-quick')]) place(e, q => pop3.append(q)); place(label('s-show'), q => pop3.prepend(q)); changed();
  }
  $('l-prev').onclick = () => step(-1); $('l-next').onclick = () => step(1); $('l-open').onclick = () => sheet(!body.contains('sheet')); $('shade').onclick = () => sheet(false);
  // Opening something from the lists shows it, so they get out of the way.
  aside.addEventListener('click', e => { if (e.target.closest('li button:not(.x), #newfigure, #savework, #owed, #work label')) sheet(false); });
  addEventListener('keydown', e => { if (e.key === 'Escape') sheet(false); });
  // Phones grey out kinds of file they do not know, survey files among them, so there they may all be chosen.
  if (matchMedia('(pointer:coarse)').matches) for (const e of document.querySelectorAll('input[type=file]')) e.removeAttribute('accept');
  // Settings close with a tap anywhere else.
  addEventListener('pointerdown', e => { if (phone.matches) for (const d of [$('filters'), $('settings')]) if (d.open && !d.contains(e.target)) d.open = false; }, true);
  // A message floats over the view, so it clears itself after a while.
  let fade = 0; new MutationObserver(() => { const e = $('status'); clearTimeout(fade); e.classList.remove('gone'); fade = setTimeout(() => e.classList.add('gone'), e.classList.contains('bad') ? 12000 : 5000); }).observe($('status'), { childList: true, characterData: true, subtree: true });
  phone.addEventListener('change', fit); fit();
  return { sheet, bar(text, small, i, n) { $('l-open').querySelector('b').textContent = text; $('l-open').querySelector('span').textContent = small; $('l-prev').disabled = i <= 0; $('l-next').disabled = i >= n - 1; } };
}
