// The 3D view in a headset. The hands, gestures and session handling are BelowJS 2.1's own code, in vendor/below.
import * as THREE from 'three';
import { ARManager } from './vendor/below/core/ARManager.js';
import { VRButton } from './vendor/three/VRButton.js';
import { makeTags } from './tags.js';
import { seeThrough } from './seethrough.js';

const WIDTH = 1.2;                                  // metres across when it first appears
const START = new THREE.Vector3(0, -0.45, -1.2);    // from the wearer's eyes
const FIRST = 250e3, FEWEST = 40e3;                 // sounder points drawn at first, and at worst

/** Puts `world` in a headset, if there is one. `changed` must be called when its points or settings change, with the point size if that was set. */
export async function makeHeadset({ renderer, scene, camera, host, world, points, dots, gather, cloud, solids, uniforms, extent, frame, marks, company, tapes, onStart, onEnd }) {
  const can = m => navigator.xr.isSessionSupported(m).catch(() => false), augmented = await can('immersive-ar');
  if (!augmented && !await can('immersive-vr')) return null;

  // Runs before the manager's own start, which then takes the model from here.
  renderer.xr.addEventListener('sessionstart', () => ar.prepareModel(world, { defaultScale: 0.03 }));
  const ar = new ARManager(renderer, camera, scene, document.body.classList.contains('space') ? { optionalFeatures: ['shared', 'anchors'] } : {}, host, { webxrInputProfilesPath: './vendor/hands' }), core = ar.arCore, hands = ar.handTracking;
  const style = hands.styleHandModel.bind(hands); hands.styleHandModel = (model, ...how) => { style(model, ...how); seeThrough(model, 0xffffff); };
  // Turn and scale about the middle of the volume. A long survey line would otherwise pull the centre off the wreck.
  ar.centreContent = () => { const [w, h] = extent(); ar.contentExtent = hands.contentExtent = w; hands.contentSize = new THREE.Vector3(w, h, w); ar._contentCentred = true; };
  if (augmented) core.createARButton = () => {
    const b = core.arButton = document.createElement('button'); b.type = 'button'; b.id = 'headset';
    b.onclick = () => { if (core.activeSession) core.activeSession.end(); else { core.recoverySuggested = false; core.requestARSession(); } };
    host.append(b); core.updateARButtonState(); core.offerARSession();
  };
  core.updateARButtonState = () => {
    const b = core.arButton, busy = !!core.sessionRequestPromise; if (!b) return;
    b.disabled = busy; b.textContent = core.activeSession ? 'Leave AR' : busy ? 'Starting AR' : core.recoverySuggested ? 'Restart AR' : 'View in AR';
  };
  if (!augmented) { renderer.xr.setReferenceSpaceType('local'); host.append(VRButton.createButton(renderer, { optionalFeatures: ['hand-tracking'] })); }

  // A controller stands in for a hand: its tip is the fingertip, and the trigger or grip is the pinch.
  [hands.hand1, hands.hand2].forEach((hand, i) => {
    const tip = renderer.xr.getController(i), dot = new THREE.Mesh(new THREE.SphereGeometry(0.006), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    let down = 0; tip.add(dot); dot.visible = false; scene.add(tip);
    tip.addEventListener('connected', e => { if (e.data.hand || e.data.targetRayMode !== 'tracked-pointer') return; hand.userData.controller = tip; hand.joints['index-finger-tip'] = tip; dot.visible = true; down = 0; });
    tip.addEventListener('disconnected', () => { if (hand.userData.controller !== tip) return; hand.userData.controller = null; delete hand.joints['index-finger-tip']; dot.visible = false; });
    for (const b of ['select', 'squeeze']) {
      tip.addEventListener(`${b}start`, () => { if (hand.userData.controller && !down++) hand.dispatchEvent({ type: 'pinchstart' }); });
      tip.addEventListener(`${b}end`, () => { if (hand.userData.controller && down && !--down) hand.dispatchEvent({ type: 'pinchend' }); });
    }
  });
  // Hands must be in sight to grab. Controllers are tracked at your sides too.
  const inView = hands.isHandInView.bind(hands); hands.isHandInView = (h, c) => h.userData.controller ? h.userData.controller.visible : inView(h, c);

  // On a phone, one finger slides the model over a level plane. Two turn and scale it about the point between them.
  const touch = [null, null], level = new THREE.Plane(new THREE.Vector3(0, 1, 0)), ray = new THREE.Ray(), under = new THREE.Vector3(); let last = null;
  [0, 1].forEach(i => { const c = renderer.xr.getController(i); let finger = false; c.addEventListener('connected', e => { finger = e.data.targetRayMode === 'screen'; }); c.addEventListener('selectstart', () => { if (finger) { touch[i] = c; last = null; } }); for (const b of ['selectend', 'disconnected']) c.addEventListener(b, () => { if (touch[i]) { touch[i] = null; last = null; } }); });
  function fingers() {
    const g = ar.modelGroup, down = touch.filter(Boolean); if (!down.length) return; level.constant = -g.position.y;
    const at = down.map(c => { c.updateWorldMatrix(true, false); ray.origin.setFromMatrixPosition(c.matrixWorld); ray.direction.setFromMatrixColumn(c.matrixWorld, 2).negate(); return ray.intersectPlane(level, under) && under.distanceTo(ray.origin) < 12 ? [under.x, under.z] : null; });
    if (!at.every(Boolean)) { last = null; return; } const mid = i => at.reduce((a, p) => a + p[i], 0) / at.length, now = { n: at.length, x: mid(0), z: mid(1), long: 1, turn: 0 };
    if (at.length > 1) { const dx = at[1][0] - at[0][0], dz = at[1][1] - at[0][1]; now.long = Math.max(0.02, Math.hypot(dx, dz)); now.turn = Math.atan2(-dz, dx); }
    if (last?.n === now.n) {
      const k = hands.limitScale(g.scale.x * now.long / last.long, g.scale.x) / g.scale.x, a = now.turn - last.turn, x = (g.position.x - last.x) * k, z = (g.position.z - last.z) * k;
      g.scale.multiplyScalar(k); g.rotation.y += a; g.position.x = now.x + x * Math.cos(a) + z * Math.sin(a); g.position.z = now.z - x * Math.sin(a) + z * Math.cos(a);
    } last = now;
  }

  const tags = makeTags({ scene, frame, marks, px: uniforms.px });
  // Only the points in view under the present settings are sent, in random order, so any first part of them is an even sample.
  const standalone = /OculusBrowser|Quest|Android|Mobile/i.test(navigator.userAgent), drawn = { sounder: 0, bed: 0 }; let share = 1, ceiling = 1, on = false;
  function shuffled(n, keep) {
    const at = new Uint32Array(n); let m = 0; for (let i = 0; i < n; i++) if (keep(i)) at[m++] = i;
    for (let i = m - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)), t = at[i]; at[i] = at[j]; at[j] = t; } return at.slice(0, m);
  }
  /** The same points as on screen, or a fair sample of them, in one batch. */
  let mine = null, job = null, held = 0, shape = null; const drop = () => { if (mine) { points.remove(mine); mine.geometry.dispose(); mine = null; } }, MOST = standalone ? 3e6 : Infinity;
  /** Works on them for up to `ms`, and swaps them in once they are all there. Until then the last ones stay, under the new settings. */
  function sort(ms) {
    const end = performance.now() + ms; let r; do r = job.next(); while (!r.done && performance.now() < end); if (!r.done) return; job = null;
    drop(); for (const o of points.children) o.visible = false; mine = dots(r.value.points); points.add(mine); held = r.value.points.length / 4; drawn.sounder = r.value.total;
    const c = cloud.geometry.getAttribute('position'); if (c && c !== shape) { shape = c; const at = shuffled(c.count, () => true); cloud.geometry.setIndex(new THREE.BufferAttribute(at, 1)); drawn.bed = at.length; }
    thin(share);
  }
  const size = () => { let n = points.visible ? drawn.sounder : 0; if (cloud.visible) n += drawn.bed; return n; };
  let drawnAt = 1; // what is drawn eases to `share`, so that no change shows as a flicker
  function thin(s, now = true) {
    share = Math.min(1, Math.max(FEWEST / Math.max(FEWEST, size()), s));
    if (drawn.sounder) share = Math.min(share, held / drawn.sounder); if (now) show(share);
  }
  function show(share) {
    drawnAt = share; mine.geometry.setDrawRange(0, Math.ceil(drawn.sounder * share)); cloud.geometry.setDrawRange(0, Math.ceil(drawn.bed * share));
    uniforms.size.value = own * Math.min(1.5, share ** (-1 / 3));
  }
  let own = uniforms.size.value, plain = [], good = 0, late = 0, count = 0, before = 0, since = 0;

  ar.on('session-start', () => {
    on = true; own = uniforms.size.value; uniforms.most.value = 28; shape = null; job = gather(MOST); sort(Infinity); ceiling = 1; thin(standalone ? FIRST / Math.max(1, size()) : 1); before = 0; since = performance.now(); late = count = good = 0; if (standalone) renderer.xr.setFoveation(1); // the edge of sight is drawn coarser, which saves about a third of each frame on a Quest 3
    // Cheaper shading, near enough the same to look at.
    plain = solids.map(o => { const m = o.material, l = new THREE.MeshLambertMaterial({ color: m.color, map: m.map, vertexColors: m.vertexColors, side: m.side, transparent: m.transparent, opacity: m.opacity, depthWrite: m.depthWrite }); o.material = l; return [o, m]; });
    ar.setModelTransform({ position: START }); ar.modelGroup.scale.setScalar(Math.min(1, WIDTH / extent()[0]));
    onStart(); company()?.start(ar);
  });
  ar.on('session-end', () => {
    company()?.end(); on = false; for (const [o, m] of plain) { o.material.dispose(); o.material = m; } plain = [];
    tags.end(); drop(); job = null; cloud.geometry.setIndex(null); cloud.geometry.setDrawRange(0, Infinity);
    uniforms.size.value = own; uniforms.most.value = 60; scene.add(world); onEnd();
  });

  /** Fewer points when frames run late, more once they have been on time for a while. One hitch changes nothing. It settles well under what made it late, since leaning in costs more. */
  function pace(ms, now) {
    if (ms > 100 || now - since < 1500) return; const due = 1000 / (renderer.xr.getSession()?.frameRate || 72);
    if (ms > due * 1.4) late++; if (++count < 36) return;
    const slow = late > 4; late = count = 0;
    if (slow) { ceiling = share * 0.8; good = 0; thin(share * 0.75, false); }
    else if (++good % 40 === 0) ceiling = Math.min(1, ceiling * 1.2);
    if (!slow && good % 3 === 0 && share < ceiling) thin(Math.min(ceiling, share * 1.15), false);
    if (!standalone) { if (share < 0.5 && slow) renderer.xr.setFoveation(0.5); else if (share > 0.8) renderer.xr.setFoveation(0); }
  }
  return {
    get on() { return on; }, manager: ar, get state() { return { share, ceiling, ...drawn }; },
    changed(dot = own) { if (!on) return; own = dot; uniforms.size.value = own * Math.min(1.5, drawnAt ** (-1 / 3)); for (const o of points.children) if (o !== mine) o.visible = false; job = gather(MOST); },
    marked() { if (on) tags.soon(); },
    frame(now) {
      const ms = before ? now - before : 14; before = now; if (job) sort(3); else pace(ms, now); if (mine && drawnAt !== share) show(Math.abs(share / drawnAt - 1) < 0.005 ? share : drawnAt * (share / drawnAt) ** (share < drawnAt ? 0.12 : 0.03));
      uniforms.px.value = renderer.xr.getCamera().cameras[0]?.viewport.w || 1800; company()?.before(performance.now()); ar.update(Math.min(ms, 100)); fingers(); company()?.after(performance.now(), ms); tags.update(ms, now, renderer.xr.getCamera(), extent()[0] * ar.modelGroup.scale.x); tapes?.(renderer.xr.getCamera()); renderer.render(scene, camera);
    },
  };
}
