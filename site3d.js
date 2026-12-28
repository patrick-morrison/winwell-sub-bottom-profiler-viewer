// The 3D view: points, surfaces and bed, on screen or in a headset.
import * as THREE from 'three';
import { OrbitControls } from './vendor/three/OrbitControls.js';
import { ARButton } from './vendor/three/ARButton.js';
import { VRButton } from './vendor/three/VRButton.js';
import { palettes, colour } from './palettes.js';

/** Skips the darkest end of a palette, which would vanish against the background. */
export const onBlack = t => 0.2 + 0.8 * t;

export function makeSite(canvas, host) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.xr.enabled = true;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(45, 1, 0.05, 2000), orbit = new OrbitControls(camera, canvas);
  orbit.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(-3, 6, 2); scene.add(sun);
  // world (moved by hands) > stretch (vertical) > shift (centres the depth range) > data
  const world = new THREE.Group(), stretch = new THREE.Group(), shift = new THREE.Group();
  scene.add(world); world.add(stretch); stretch.add(shift);
  const ramp = new THREE.DataTexture(new Uint8Array(256 * 4), 256, 1); ramp.colorSpace = THREE.SRGBColorSpace; ramp.magFilter = THREE.LinearFilter;
  const uniforms = { ramp: { value: ramp }, size: { value: 1 }, opacity: { value: 0.4 }, cell: { value: 0.1 }, px: { value: 800 }, byDepth: { value: 0 }, range: { value: new THREE.Vector2(0, 2) }, level: { value: 0 }, speck: { value: 0 } };
  let dirty = true, needView = false, move = null;
  const draw = () => { dirty = true; };
  orbit.addEventListener('change', draw);
  const pointMat = new THREE.ShaderMaterial({ uniforms, transparent: true, depthWrite: false,
    vertexShader: `attribute vec2 v; attribute float body; varying float s; varying float t; uniform float size,cell,px,byDepth,level,speck; uniform vec2 range;
      void main(){ s=clamp((v.x-level)/(1.-level),0.,1.); t=mix(s,clamp((v.y-range.x)/max(range.y-range.x,.01),0.,1.),byDepth);
      if(v.x<level||v.y<range.x||v.y>range.y||(body>0.&&body<=speck)){ gl_Position=vec4(2.,2.,2.,1.); gl_PointSize=0.; return; }
      vec4 p=modelViewMatrix*vec4(position,1.); float k=length(modelMatrix[0].xyz);
      gl_Position=projectionMatrix*p; gl_PointSize=clamp(size*(.6+1.4*s)*cell*k*px*projectionMatrix[1][1]*.5/max(-p.z,.001),1.,60.); }`,
    fragmentShader: `uniform sampler2D ramp; uniform float opacity; varying float s; varying float t;
      void main(){ float d=length(gl_PointCoord-.5)*2.; if(d>1.) discard; gl_FragColor=vec4(texture2D(ramp,vec2(.002+.996*t,.5)).rgb,opacity*(.25+.75*s)*(1.-d*d*.6)); 
      #include <colorspace_fragment>
      }` });
  const surfMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, side: THREE.DoubleSide });
  const bedMat = new THREE.MeshStandardMaterial({ color: 0x8d99a3, roughness: 1, side: THREE.DoubleSide, transparent: true, opacity: 0.35, depthWrite: false });
  const points = new THREE.Points(new THREE.BufferGeometry(), pointMat), surface = new THREE.Mesh(new THREE.BufferGeometry(), surfMat), bed = new THREE.Mesh(new THREE.BufferGeometry(), bedMat);
  const sea = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ roughness: 0.9, side: THREE.DoubleSide, transparent: true, opacity: 0.75 }));
  // The same multibeam as soft points, coloured by height.
  const seaRamp = new THREE.DataTexture(new Uint8Array(256 * 4), 256, 1); seaRamp.colorSpace = THREE.SRGBColorSpace; seaRamp.magFilter = THREE.LinearFilter;
  const seaU = { ramp: { value: seaRamp }, opacity: { value: 0.75 }, gap: { value: 0.1 }, size: uniforms.size, px: uniforms.px };
  const cloud = new THREE.Points(new THREE.BufferGeometry(), new THREE.ShaderMaterial({ uniforms: seaU, transparent: true, depthWrite: false,
    vertexShader: `attribute float h; varying float t; uniform float size,gap,px;
      void main(){ t=h; vec4 p=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*p; gl_PointSize=clamp(size*2.2*gap*length(modelMatrix[0].xyz)*px*projectionMatrix[1][1]*.5/max(-p.z,.001),1.,60.); }`,
    fragmentShader: `uniform sampler2D ramp; uniform float opacity; varying float t;
      void main(){ float d=length(gl_PointCoord-.5)*2.; if(d>1.) discard; gl_FragColor=vec4(texture2D(ramp,vec2(.002+.996*clamp(t,0.,1.),.5)).rgb,opacity*.6*exp(-d*d*2.)); 
      #include <colorspace_fragment>
      }` })), seabed = new THREE.Group(); cloud.visible = false; cloud.frustumCulled = false; cloud.renderOrder = 3;
  const fence = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, alphaTest: 0.02 }));
  sea.visible = fence.visible = false; sea.frustumCulled = fence.frustumCulled = false; sea.renderOrder = 3;
  points.frustumCulled = surface.frustumCulled = bed.frustumCulled = false; surface.visible = bed.visible = false; points.renderOrder = 2; bed.renderOrder = 1;
  seabed.add(sea, cloud); shift.add(points, surface, bed, seabed, fence);
  let painted = '', info = null, bedMid = 0, depths = null, look = { palette: 'magma', by: 'strength' };

  function paint() {
    const p = palettes[look.palette === 'grey' ? 'greyOnBlack' : look.palette];
    draw(); for (let i = 0; i < 256; i++) ramp.image.data.set([...colour(p, onBlack(i / 255)), 255], i * 4);
    ramp.needsUpdate = true; uniforms.byDepth.value = look.by === 'depth' ? 1 : 0;
    if (depths) {
      const c = new Float32Array(depths.length * 3), r = uniforms.range.value, q = new THREE.Color(), pal = palettes[look.palette === 'grey' ? 'greyOnBlack' : look.palette];
      for (let i = 0; i < depths.length; i++) { const v = colour(pal, onBlack(Math.min(1, Math.max(0, (depths[i] - r.x) / Math.max(0.01, r.y - r.x))))); q.setRGB(v[0] / 255, v[1] / 255, v[2] / 255, THREE.SRGBColorSpace); c.set([q.r, q.g, q.b], i * 3); }
      surface.geometry.setAttribute('color', new THREE.BufferAttribute(c, 3));
    }
  }
  const span = () => Math.max(info.nx, info.ny) * info.cell;
  /** A chosen opening view, { from, at, aspect }, used in place of the usual one. */
  let own = null; const setHome = v => { own = v; };
  function view(where = 'home', smooth = false) {
    size(); const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) { needView = true; return; }
    needView = false; const d = span() * 1.05 / Math.min(1.6, w / h), to = new THREE.Vector3(...{ home: [-0.42 * d, 0.6 * d, 0.72 * d], top: [0, 1.25 * d, 0.001 * d], side: [0, 0.05 * d, 1.1 * d] }[where]), at = new THREE.Vector3();
    // Step back on a narrower window so the same width still fits.
    if (where === 'home' && own) { at.set(...own.at); to.set(...own.from).sub(at).multiplyScalar(Math.max(1, own.aspect / (w / h))).add(at); }
    if (smooth) move = { t: performance.now(), a: camera.position.clone(), b: to, c: orbit.target.clone(), d: at }; else { move = null; orbit.target.copy(at); camera.position.copy(to); orbit.update(); } draw();
  }
  function setVolume(i, bedDepth) {
    const same = info && info.area.join() === i.area.join(); info = i; uniforms.cell.value = i.cell;
    const { nx, ny, cell } = i, pos = new Float32Array(nx * ny * 3), idx = [], d = bedDepth.filter(Number.isFinite).sort();
    bedMid = d[d.length >> 1] ?? i.from; shift.position.y = bedMid + 0.5;
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const q = y * nx + x; pos.set([(x - (nx - 1) / 2) * cell, -(bedDepth[q] || bedMid), -(y - (ny - 1) / 2) * cell], q * 3);
      if (x && y && [q, q - 1, q - nx, q - nx - 1].every(k => Number.isFinite(bedDepth[k]))) idx.push(q, q - nx, q - 1, q - 1, q - nx, q - nx - 1);
    }
    bed.geometry.dispose(); bed.geometry = new THREE.BufferGeometry(); bed.geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3)); bed.geometry.setIndex(idx); bed.geometry.computeVertexNormals();
    if (!same) { world.position.set(0, 0, 0); world.rotation.set(0, 0, 0); world.scale.setScalar(1); view(); } draw();
  }
  function setPoints(buf) {
    const f = new Float32Array(buf), n = f.length / 5, p = new Float32Array(n * 3), v = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { p[i * 3] = f[i * 5]; p[i * 3 + 1] = f[i * 5 + 1]; p[i * 3 + 2] = f[i * 5 + 2]; v[i * 2] = f[i * 5 + 3]; v[i * 2 + 1] = f[i * 5 + 4]; }
    // A little scatter hides the voxel grid when looking straight along it.
    let r = 1; const j = () => (r = r * 16807 % 2147483647) / 2147483647 - 0.5; for (let i = 0; i < n; i++) { p[i * 3] += j() * info.cell; p[i * 3 + 1] += j() * info.dz; p[i * 3 + 2] += j() * info.cell; }
    points.geometry.dispose(); points.geometry = new THREE.BufferGeometry(); points.geometry.setAttribute('position', new THREE.BufferAttribute(p, 3)); points.geometry.setAttribute('v', new THREE.BufferAttribute(v, 2));
    points.geometry.setAttribute('body', new THREE.BufferAttribute(new Uint8Array(n), 1)); draw(); return n;
  }
  /** False if these belong to points that have since been replaced. */
  function setBodies(buf) { if (buf.byteLength !== points.geometry.getAttribute('position')?.count) return false; points.geometry.setAttribute('body', new THREE.BufferAttribute(new Uint8Array(buf), 1)); draw(); return true; }
  function setSurface({ pos, idx }) {
    const f = new Float32Array(pos), n = f.length / 4, p = new Float32Array(n * 3); depths = new Float32Array(n);
    for (let i = 0; i < n; i++) { p[i * 3] = f[i * 4]; p[i * 3 + 1] = f[i * 4 + 1]; p[i * 3 + 2] = f[i * 4 + 2]; depths[i] = f[i * 4 + 3]; }
    surface.geometry.dispose(); surface.geometry = new THREE.BufferGeometry(); surface.geometry.setAttribute('position', new THREE.BufferAttribute(p, 3)); surface.geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1)); surface.geometry.computeVertexNormals(); paint();
  }

  const middle = () => [(info.area[0] + info.area[2]) / 2, (info.area[1] + info.area[3]) / 2];
  /** Multibeam surface, moved up or down by `lift` to sit on the same bed. */
  function setSea(s, lift, [lo, hi] = []) {
    for (const o of [sea, cloud]) { o.geometry.dispose(); o.geometry = new THREE.BufferGeometry(); } if (!s) { draw(); return; }
    const { nx, ny, cell, area, z } = s, [e, n] = middle(), p = new Float32Array(nx * ny * 3), uv = new Float32Array(nx * ny * 2), idx = [], ok = k => Number.isFinite(z[k]);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const q = y * nx + x; p.set([area[0] + x * cell - e, (ok(q) ? z[q] : 0) + lift, -(area[1] + y * cell - n)], q * 3); uv.set([(x + 0.5) / nx, (y + 0.5) / ny], q * 2); if (x && y && ok(q) && ok(q - 1) && ok(q - nx) && ok(q - nx - 1)) idx.push(q, q - 1, q - nx, q - 1, q - nx - 1, q - nx); }
    sea.geometry.setAttribute('position', new THREE.BufferAttribute(p, 3)); sea.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); sea.geometry.setIndex(idx); sea.geometry.computeVertexNormals();
    // Points between the soundings close the gaps, and a little scatter hides the grid.
    const k = nx * ny > 3e5 ? 1 : 2, at = [], h = []; let r = 1; const j = () => (r = r * 16807 % 2147483647) / 2147483647 - 0.5; seaU.gap.value = cell / k;
    for (let y = 0; y < (ny - 1) * k; y++) for (let x = 0; x < (nx - 1) * k; x++) {
      const u = x / k, v = y / k, i = Math.floor(u), l = Math.floor(v), q = l * nx + i, a = u - i, b = v - l; if (!(ok(q) && ok(q + 1) && ok(q + nx) && ok(q + nx + 1))) continue;
      const m = (z[q] * (1 - a) + z[q + 1] * a) * (1 - b) + (z[q + nx] * (1 - a) + z[q + nx + 1] * a) * b;
      at.push(area[0] + (u + j() / k) * cell - e, m + lift + j() * 0.03, -(area[1] + (v + j() / k) * cell - n)); h.push((m - lo) / (hi - lo));
    }
    cloud.geometry.setAttribute('position', new THREE.Float32BufferAttribute(at, 3)); cloud.geometry.setAttribute('h', new THREE.Float32BufferAttribute(h, 1)); draw();
  }
  let seaShape = 'surface', seaOn = false;
  function seaShow() { sea.visible = seaOn && seaShape === 'surface'; cloud.visible = seaOn && seaShape === 'points'; draw(); }
  function seaPaint(palette, picture) {
    const p = palettes[palette === 'grey' ? 'greyOnBlack' : palette]; for (let i = 0; i < 256; i++) seaRamp.image.data.set([...colour(p, i / 255), 255], i * 4); seaRamp.needsUpdate = true;
    sea.material.map?.dispose(); sea.material.map = new THREE.CanvasTexture(picture); sea.material.map.colorSpace = THREE.SRGBColorSpace; sea.material.needsUpdate = true; draw();
  }
  function seaStyle(o) { seaShape = o.shape; sea.material.opacity = seaU.opacity.value = o.opacity; seabed.position.y = o.nudge; seaShow(); }
  /** One survey line standing in the volume. path is [metres along, east, north]. */
  function setFence(path, picture, from, to) {
    fence.geometry.dispose(); fence.geometry = new THREE.BufferGeometry(); if (!path || path.length < 2) return;
    const [e, n] = middle(), total = path.at(-1)[0] || 1, p = [], uv = [], idx = [];
    path.forEach(([m, x, y], i) => { p.push(x - e, -from, -(y - n), x - e, -to, -(y - n)); uv.push(m / total, 1, m / total, 0); if (i) { const a = i * 2; idx.push(a - 2, a - 1, a, a, a - 1, a + 1); } });
    fence.geometry.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); fence.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); fence.geometry.setIndex(idx);
    fence.material.map?.dispose(); fence.material.map = new THREE.CanvasTexture(picture); fence.material.map.colorSpace = THREE.SRGBColorSpace; fence.material.needsUpdate = true; draw();
  }

  // Headset: pinch or squeeze the trigger with one hand to move, two to turn and scale.
  const hands = [0, 1].map(i => {
    const c = renderer.xr.getController(i), h = renderer.xr.getHand(i), dot = new THREE.Mesh(new THREE.SphereGeometry(0.008), new THREE.MeshBasicMaterial({ color: 0xe4572e }));
    dot.visible = false; scene.add(c, h, dot);
    const me = { on: false, dot, at: new THREE.Vector3(), where() { const j = h.joints?.['index-finger-tip']; return (j && j.visible !== false ? j : c).getWorldPosition(me.at); } };
    const grab = on => () => { me.on = on; hold = null; };
    c.addEventListener('selectstart', grab(true)); c.addEventListener('selectend', grab(false));
    return me;
  });
  let hold = null;
  const Y = new THREE.Vector3(0, 1, 0);
  function handsMove() {
    const on = hands.filter(h => h.on); for (const h of hands) { h.dot.visible = true; h.dot.position.copy(h.where()); }
    if (!on.length) return;
    const p = on.map(h => h.where().clone()), mid = p.length > 1 ? p[0].clone().add(p[1]).multiplyScalar(0.5) : p[0], gap = p.length > 1 ? p[0].distanceTo(p[1]) : 1, turn = p.length > 1 ? Math.atan2(p[1].z - p[0].z, p[1].x - p[0].x) : 0;
    if (hold && hold.n === on.length) {
      const k = THREE.MathUtils.clamp(world.scale.x * gap / Math.max(0.02, hold.gap), 0.005, 5) / world.scale.x, a = hold.turn - turn;
      world.position.sub(hold.mid).multiplyScalar(k).applyAxisAngle(Y, a).add(mid); world.scale.multiplyScalar(k); world.rotation.y += a;
    }
    hold = { n: on.length, mid, gap, turn };
  }
  renderer.xr.addEventListener('sessionstart', () => { orbit.enabled = false; const k = 1.6 / span(); world.scale.setScalar(k); world.position.set(0, 1, -1.3); });
  renderer.xr.addEventListener('sessionend', () => { orbit.enabled = true; for (const h of hands) h.dot.visible = false; world.scale.setScalar(1); world.position.set(0, 0, 0); world.rotation.set(0, 0, 0); size(); view(); });
  async function headset() {
    if (!navigator.xr) return;
    const opt = { optionalFeatures: ['hand-tracking', 'local-floor'] }, can = m => navigator.xr.isSessionSupported(m).catch(() => false);
    const b = await can('immersive-ar') ? ARButton.createButton(renderer, opt) : await can('immersive-vr') ? VRButton.createButton(renderer, opt) : null;
    if (b) host.append(b);
  }
  headset();

  // A plain scale bar, true on the riverbed at the middle of the view.
  const rule = host.querySelector('#scale'); let ruleNow = null;
  function scaleBar() {
    const away = camera.position.distanceTo(orbit.target), down = (camera.position.y - orbit.target.y) / away, bed = (camera.position.y - 0.5 * stretch.scale.y) / down;
    const m = 2 * (down > 0.2 && bed > away * 0.5 && bed < away * 2 ? bed : away) * Math.tan(camera.fov * Math.PI / 360) / canvas.clientHeight, most = 130 * m, p = 10 ** Math.floor(Math.log10(most)), n = [5, 2, 1].find(k => k * p <= most) * p;
    ruleNow = { width: n / m, text: n < 1 ? `${Math.round(n * 100)} cm` : `${n} m` };
    rule.hidden = false; rule.firstChild.textContent = ruleNow.text; rule.lastChild.style.width = `${ruleNow.width}px`;
  }

  function size() { const w = canvas.clientWidth, h = canvas.clientHeight, k = renderer.getPixelRatio(); if (!w || !h || renderer.xr.isPresenting) return; if (canvas.width !== Math.floor(w * k) || canvas.height !== Math.floor(h * k)) renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); draw(); uniforms.px.value = h * renderer.getPixelRatio(); }
  new ResizeObserver(() => { size(); if (needView && info) view(); }).observe(canvas);
  renderer.setAnimationLoop(() => {
    if (!info || !canvas.clientWidth) return;
    if (renderer.xr.isPresenting) { uniforms.px.value = renderer.xr.getCamera().cameras[0]?.viewport.w || 1800; handsMove(); renderer.render(scene, camera); return; }
    if (move) { const t = Math.min(1, (performance.now() - move.t) / 350), e = 1 - (1 - t) ** 3; camera.position.lerpVectors(move.a, move.b, e); orbit.target.lerpVectors(move.c, move.d, e); if (t === 1) move = null; draw(); }
    orbit.update(); if (dirty) { dirty = false; renderer.render(scene, camera); scaleBar(); }
  });
  return {
    setVolume, setPoints, setBodies, setSurface, setSea, seaPaint, seaStyle, setFence, setHome, view,
    show(o) { points.visible = o.points; surface.visible = o.surface; bed.visible = o.bed; seaOn = o.sea; seaShow(); fence.visible = o.fence; draw(); },
    style(o) { stretch.scale.y = o.stretch; uniforms.size.value = o.size; uniforms.opacity.value = o.opacity; uniforms.level.value = o.level; uniforms.speck.value = o.speck; uniforms.range.value.set(o.top, o.bottom); const k = `${o.palette} ${o.by}${surface.visible ? ` ${o.top} ${o.bottom}` : ''}`; look = o; if (k !== painted) { painted = k; paint(); } draw(); },
    image() { const bg = scene.background; scene.background = new THREE.Color(0x0b0e11); renderer.render(scene, camera); 
      const c = document.createElement('canvas'), g = c.getContext('2d'), k = renderer.getPixelRatio(); c.width = canvas.width; c.height = canvas.height; g.drawImage(canvas, 0, 0); scene.background = bg; draw();
      scaleBar(); const x = c.width - 16 * k, y = c.height - 18 * k, w = ruleNow.width * k; g.fillStyle = '#fff'; g.fillRect(x - w, y, w, 2 * k); g.font = `${12 * k}px system-ui`; g.textAlign = 'center'; g.fillText(ruleNow.text, x - w / 2, y - 6 * k); return c.toDataURL('image/png'); },
  };
}
