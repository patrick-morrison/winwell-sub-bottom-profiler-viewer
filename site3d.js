// The 3D view: points, surfaces and bed, on screen or in a headset.
import * as THREE from 'three';
import { OrbitControls } from './vendor/three/OrbitControls.js';
import { palettes, colour, onBlack } from './palettes.js';
import { paintLabels } from './labels.js';
import { makeVeil } from './veil.js';
import { stretched } from './figure.js';

export function makeSite(canvas, host, { names = () => [], labelled = () => true, drawn = () => {} } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.xr.enabled = true;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(45, 1, 0.05, 2000), orbit = new OrbitControls(camera, canvas);
  orbit.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(-3, 6, 2); scene.add(sun);
  // world > stretch (vertical) > shift (centres the depth range) > data
  const world = new THREE.Group(), stretch = new THREE.Group(), shift = new THREE.Group();
  scene.add(world); world.add(stretch); stretch.add(shift);
  const ramp = new THREE.DataTexture(new Uint8Array(256 * 4), 256, 1); ramp.colorSpace = THREE.SRGBColorSpace; ramp.magFilter = THREE.LinearFilter;
  const uniforms = { ramp: { value: ramp }, size: { value: 1 }, opacity: { value: 0.4 }, cell: { value: 0.1 }, px: { value: 800 }, byDepth: { value: 0 }, range: { value: new THREE.Vector2(0, 2) }, beds: { value: null }, grid: { value: new THREE.Vector3() }, half_: { value: new THREE.Vector2() }, level: { value: 0 }, tint: { value: new THREE.Vector2(0, 1) }, speck: { value: 0 }, boost: { value: 1 }, most: { value: 60 } };
  let dirty = true, stirred = false, needView = false, move = null;
  const draw = () => { dirty = true; };
  /** Something other than the survey moved or changed: a person, a pointer, a measurement or a label. */
  const stir = () => { stirred = true; headset?.marked(); };
  orbit.addEventListener('change', draw);
  const pointMat = new THREE.ShaderMaterial({ uniforms, transparent: true, depthWrite: false,
    // position holds the voxel's east, north and depth index. A little scatter hides the voxel grid when looking straight along it.
    vertexShader: `attribute float v; attribute float body; varying float s; varying float t; uniform float size,cell,px,byDepth,level,speck,most; uniform vec2 range,half_,tint; uniform vec3 grid; uniform highp sampler2D beds;
      void main(){ float w=(v-1.)/254., deep=grid.y+(position.z+.5)*grid.x, under=deep-texelFetch(beds,ivec2(position.xy),0).r;
      s=clamp((w-level)/(1.-level),0.,1.); t=clamp((mix(w,under,byDepth)-tint.x)/max(tint.y-tint.x,.001),0.,1.);
      if(w<level||under<range.x||under>range.y||(body>0.&&body<=speck)){ gl_Position=vec4(2.,2.,2.,1.); gl_PointSize=0.; return; }
      uvec3 q=uvec3(position)*1664525u+1013904223u; q.x+=q.y*q.z; q.y+=q.z*q.x; q.z+=q.x*q.y; q^=q>>16u; q.x+=q.y*q.z; q.y+=q.z*q.x; q.z+=q.x*q.y; vec3 j=vec3(q>>8u)/16777216.-.5;
      vec4 p=modelViewMatrix*vec4((position.x-half_.x+j.x)*cell,-deep+j.y*grid.x,-(position.y-half_.y+j.z)*cell,1.); float k=length(modelMatrix[0].xyz);
      gl_Position=projectionMatrix*p; gl_PointSize=clamp(size*(.6+1.4*s)*cell*k*px*projectionMatrix[1][1]*.5/max(-p.z,.001),1.,most); }`,
    fragmentShader: `uniform sampler2D ramp; uniform float opacity,boost; varying float s; varying float t;
      void main(){ float d=length(gl_PointCoord-.5)*2.; if(d>1.) discard; gl_FragColor=vec4(texture2D(ramp,vec2(.002+.996*t,.5)).rgb,1.-pow(1.-opacity*(.25+.75*s)*(1.-d*d*.6),boost)); 
      #include <colorspace_fragment>
      }` });
  const thinned = [pointMat];
  const surfMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, side: THREE.DoubleSide });
  const bedMat = new THREE.MeshStandardMaterial({ color: 0x8d99a3, roughness: 1, side: THREE.DoubleSide, transparent: true, opacity: 0.35, depthWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 4 });
  const points = new THREE.Group(), surface = new THREE.Mesh(new THREE.BufferGeometry(), surfMat), bed = new THREE.Mesh(new THREE.BufferGeometry(), bedMat);
  const sea = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ roughness: 0.9, side: THREE.DoubleSide, transparent: true, opacity: 0.75 }));
  // The same multibeam as soft points, coloured by height.
  const seaRamp = new THREE.DataTexture(new Uint8Array(256 * 4), 256, 1); seaRamp.colorSpace = THREE.SRGBColorSpace; seaRamp.magFilter = THREE.LinearFilter;
  const seaU = { ramp: { value: seaRamp }, opacity: { value: 0.75 }, gap: { value: 0.1 }, size: uniforms.size, px: uniforms.px, most: uniforms.most };
  const cloud = new THREE.Points(new THREE.BufferGeometry(), new THREE.ShaderMaterial({ uniforms: seaU, transparent: true, depthWrite: false,
    vertexShader: `attribute float h; varying float t; uniform float size,gap,px,most;
      void main(){ t=h; vec4 p=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*p; gl_PointSize=clamp(size*2.2*gap*length(modelMatrix[0].xyz)*px*projectionMatrix[1][1]*.5/max(-p.z,.001),1.,most); }`,
    fragmentShader: `uniform sampler2D ramp; uniform float opacity; varying float t;
      void main(){ float d=length(gl_PointCoord-.5)*2.; if(d>1.) discard; gl_FragColor=vec4(texture2D(ramp,vec2(.002+.996*clamp(t,0.,1.),.5)).rgb,opacity*.6*exp(-d*d*2.)); 
      #include <colorspace_fragment>
      }` })), seabed = new THREE.Group(); cloud.visible = false; cloud.frustumCulled = false; cloud.renderOrder = 3;
  const fence = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, alphaTest: 0.02 }));
  sea.visible = fence.visible = false; sea.frustumCulled = fence.frustumCulled = false; sea.renderOrder = 3;
  // Satellite photo at 0 m. Drawn last from above and first from below, so what is behind it shows through.
  const photo = new THREE.Group(), photoMats = [THREE.FrontSide, THREE.BackSide].map(side => new THREE.MeshBasicMaterial({ side, transparent: true, depthWrite: false })), flat = new THREE.PlaneGeometry().rotateX(-Math.PI / 2);
  photoMats.forEach((m, i) => { const o = new THREE.Mesh(flat, m); o.renderOrder = i ? 0 : 4; photo.add(o); });
  photo.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z]) => new THREE.Vector3(x / 2, 0, z / 2))), new THREE.LineBasicMaterial({ color: 0xadb5bd }))); photo.visible = false; let photoOn = false;
  surface.frustumCulled = bed.frustumCulled = false; surface.visible = bed.visible = false; bed.renderOrder = 1;
  seabed.add(sea, cloud); shift.add(points, surface, bed, seabed, fence, photo);
  let painted = '', info = null, bedMid = 0, depths = null, look = { palette: 'magma', by: 'strength', deep: [0, 2] };

  function paint() {
    const p = palettes[look.palette === 'grey' ? 'greyOnBlack' : look.palette];
    draw(); for (let i = 0; i < 256; i++) ramp.image.data.set([...colour(p, onBlack(i / 255)), 255], i * 4);
    ramp.needsUpdate = true; uniforms.byDepth.value = look.by === 'depth' ? 1 : 0;
    if (depths) {
      const c = new Float32Array(depths.length * 3), r = { x: look.deep[0], y: look.deep[1] }, q = new THREE.Color(), pal = palettes[look.palette === 'grey' ? 'greyOnBlack' : look.palette];
      for (let i = 0; i < depths.length; i++) { const v = colour(pal, onBlack(Math.min(1, Math.max(0, (depths[i] - r.x) / Math.max(0.01, r.y - r.x))))); q.setRGB(v[0] / 255, v[1] / 255, v[2] / 255, THREE.SRGBColorSpace); c.set([q.r, q.g, q.b], i * 3); }
      surface.geometry.setAttribute('color', new THREE.BufferAttribute(c, 3));
    }
  }
  const span = () => Math.max(info.nx, info.ny) * info.cell;
  /** A chosen opening view, { from, at, aspect }, used in place of the usual one. */
  let own = null; const setHome = v => { own = v; };
  /** Which of the set views the camera is still in, or '' once it has been moved by hand. */
  let set = ''; orbit.addEventListener('start', () => { set = ''; });
  function place(where, w, h) {
    const d = span() * 1.05 / Math.min(1.6, w / h), to = new THREE.Vector3(...{ home: [-0.42 * d, 0.6 * d, 0.72 * d], top: [0, 1.25 * d, 0.001 * d], side: [0, 0.05 * d, 1.1 * d] }[where]), at = new THREE.Vector3();
    // With the photo on, both it and the bed below are in sight.
    const up = shift.position.y * stretch.scale.y; if (photo.visible && where === 'top') to.y = Math.max(to.y, up + d);
    // Step back on a narrower window so the same width still fits.
    if (where === 'home' && own) { at.set(...own.at); to.set(...own.from).sub(at).multiplyScalar(Math.max(1, own.aspect / (w / h))).add(at); }
    return { to, at };
  }
  function view(where = 'home', smooth = false) {
    size(); const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) { needView = true; return; }
    needView = false; set = where; const { to, at } = place(where, w, h);
    if (smooth) move = { t: performance.now(), a: camera.position.clone(), b: to, c: orbit.target.clone(), d: at }; else { move = null; orbit.target.copy(at); camera.position.copy(to); orbit.update(); } draw();
  }
  function setVolume(i, bedDepth) {
    const same = info && info.area.join() === i.area.join(); info = i; uniforms.cell.value = i.cell;
    uniforms.beds.value?.dispose(); const beds = new THREE.DataTexture(bedDepth, i.nx, i.ny, THREE.RedFormat, THREE.FloatType); beds.needsUpdate = true; uniforms.beds.value = beds; uniforms.grid.value.set(i.dz, i.from, 0); uniforms.half_.value.set((i.nx - 1) / 2, (i.ny - 1) / 2); clearPoints();
    const { nx, ny, cell } = i, pos = [], idx = [], at = new Int32Array(nx * ny).fill(-1), d = bedDepth.filter(Number.isFinite).sort();
    bedMid = d[d.length >> 1] ?? i.from; shift.position.y = bedMid + 0.5;
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const q = y * nx + x; if (!Number.isFinite(bedDepth[q])) continue;
      at[q] = pos.length / 3; pos.push((x - (nx - 1) / 2) * cell, -bedDepth[q], -(y - (ny - 1) / 2) * cell);
      if (x && y) { const a = at[q], b = at[q - 1], c = at[q - nx], e = at[q - nx - 1]; if (b >= 0 && c >= 0 && e >= 0) idx.push(a, c, b, b, c, e); }
    }
    bed.geometry.dispose(); bed.geometry = new THREE.BufferGeometry(); bed.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3)); bed.geometry.setIndex(idx); bed.geometry.computeVertexNormals();
    if (!same) { world.position.set(0, 0, 0); world.rotation.set(0, 0, 0); world.scale.setScalar(1); view(); } draw(); wear();
  }
  // Points come in batches, each weakest first and weaker than the batch before. So the ones above the
  // cut are always the last part of each, and the graphics card is only given those. Strong ones are drawn last, on top.
  let batches = [], from = 1;
  function dots(points16, bodies = new Uint8Array(points16.length / 4)) {
    const g = new THREE.BufferGeometry(), b = new THREE.InterleavedBuffer(points16, 4), o = new THREE.Points(g, pointMat);
    g.setAttribute('position', new THREE.InterleavedBufferAttribute(b, 3, 0)); g.setAttribute('v', new THREE.InterleavedBufferAttribute(b, 1, 3)); g.setAttribute('body', new THREE.BufferAttribute(bodies, 1));
    o.frustumCulled = false; o.renderOrder = 2; return o;
  }
  function clearPoints() { for (const b of batches) { points.remove(b.o); b.o.geometry.dispose(); } batches = []; }
  /** False if the graphics card has no room for them. */
  function addPoints(buf) {
    const p = new Uint16Array(buf), gl = renderer.getContext(); if (!p.length) return true; while (gl.getError());
    const o = dots(p); o.renderOrder = 2 - batches.length / 1e4; o.geometry.setDrawRange(0, 0); points.add(o); if (headset?.on) return !!batches.push({ o, p, n: p.length / 4 }) && (headset.changed(), true); renderer.render(scene, camera);
    if (gl.getError() === gl.OUT_OF_MEMORY || gl.isContextLost()) { points.remove(o); o.geometry.dispose(); return false; }
    batches.push({ o, p, n: p.length / 4 }); draw(); headset?.changed(); return true;
  }
  /** Index of the first point in a batch at least as strong as `v`. */
  const start = (b, v) => { let lo = 0, hi = b.n; while (lo < hi) { const m = (lo + hi) >> 1; if (b.p[m * 4 + 3] >= v) hi = m; else lo = m + 1; } return lo; };
  const veil = makeVeil(renderer, scene, camera, points, pointMat, () => [surface, fence]);
  function lay() {
    allot(1); veil.take((mat, f) => { const v = Math.ceil(from + (255 - from) * 0.3); for (const b of batches) { const a = start(b, v); b.o.material = mat; b.o.visible = a < b.n; b.o.geometry.setDrawRange(a, b.n - a); } f(); });
    for (const b of batches) { b.o.material = pointMat; b.o.visible = false; }
  }
  const showing = () => batches.reduce((a, b) => a + b.n - start(b, from), 0);
  /** Draws an even share of every strength, made more opaque to match, so that thinning does not change the picture. */
  function allot(share) {
    uniforms.boost.value = 1 / share; veil.off();
    for (const b of batches) {
      const g = b.o.geometry, a = start(b, from); b.o.visible = a < b.n; g.clearGroups(); b.o.material = share < 1 ? thinned : pointMat;
      if (share === 1) { g.setDrawRange(a, b.n - a); continue; }
      g.setDrawRange(0, Infinity); b.levels ||= Array.from({ length: 257 }, (_, v) => start(b, v));
      for (let v = from; v < 256; v++) { const n = b.levels[v + 1] - b.levels[v]; if (n) g.addGroup(b.levels[v], Math.ceil(n * share), 0); }
    }
  }
  /** False if these belong to points that have since been replaced. */
  function setBodies(buf) {
    if (buf.byteLength !== batches.reduce((a, b) => a + b.n, 0)) return false; let i = 0;
    for (const b of batches) { const a = b.o.geometry.getAttribute('body'); a.array.set(new Uint8Array(buf, i, b.n)); a.needsUpdate = true; i += b.n; } draw(); headset?.changed(); return true;
  }
  /** Up to about `most` of the points in view under the present settings, in random order, and how many there are in all. Done in steps, so a headset can fit them between frames. */
  function* gather(most = Infinity) {
    const { x: top, y: bottom } = uniforms.range.value, sp = uniforms.speck.value, { image: { data: beds } } = uniforms.beds.value, { nx, dz, from: top0 } = info, n = showing(), share = Math.min(1, most / Math.max(1, n)), skip = 1 / Math.log(1 - share), o = new Uint32Array(2 * Math.min(n, Math.ceil(n * share * 1.01) + 2000)); let m = 0, k = 0;
    const hop = share === 1 ? () => 0 : () => Math.floor(Math.log(1 - Math.random()) * skip);
    for (const { p, n: many, o: { geometry }, ...b } of [...batches]) { const body = geometry.getAttribute('body').array, w = new Uint32Array(p.buffer);
      for (let i = start({ p, n: many, ...b }, from) + hop(); i < many && m < o.length; i += 1 + hop()) {
        const d = top0 + (p[i * 4 + 2] + 0.5) * dz - beds[p[i * 4 + 1] * nx + p[i * 4]]; if (d >= top && d <= bottom && !(body[i] > 0 && body[i] <= sp)) { o[m++] = w[i * 2]; o[m++] = w[i * 2 + 1]; } if (!(++k & 4095)) yield;
      } }
    for (let i = m / 2 - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)), a = o[i * 2], b = o[i * 2 + 1]; o[i * 2] = o[j * 2]; o[i * 2 + 1] = o[j * 2 + 1]; o[j * 2] = a; o[j * 2 + 1] = b; if (!(i & 4095)) yield; }
    return { points: new Uint16Array(o.buffer, 0, m * 2), total: Math.round(m / 2 / share) };
  }
  /** Where the middle 96% of the points on screen lie, by strength 0 to 1 or by depth below the bed. Nothing if there are too few. */
  function inView(byDepth) {
    const { x: top, y: bottom } = uniforms.range.value, sp = uniforms.speck.value, beds = uniforms.beds.value.image.data, { x: hx, y: hy } = uniforms.half_.value, at = [], n = showing(), every = Math.max(1, Math.ceil(n / 2e6));
    points.updateWorldMatrix(true, false); camera.updateMatrixWorld(); const e = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(points.matrixWorld).elements;
    for (const b of batches) { const body = b.o.geometry.getAttribute('body').array, p = b.p;
      for (let i = start(b, from); i < b.n; i += every) {
        if (body[i] > 0 && body[i] <= sp) continue; const deep = info.from + (p[i * 4 + 2] + 0.5) * info.dz, d = deep - beds[p[i * 4 + 1] * info.nx + p[i * 4]]; if (!(d >= top && d <= bottom)) continue;
        const x = (p[i * 4] - hx) * info.cell, z = -(p[i * 4 + 1] - hy) * info.cell, w = e[3] * x - e[7] * deep + e[11] * z + e[15]; if (w <= 0) continue;
        if (Math.abs(e[0] * x - e[4] * deep + e[8] * z + e[12]) < w && Math.abs(e[1] * x - e[5] * deep + e[9] * z + e[13]) < w) at.push(byDepth ? d : (p[i * 4 + 3] - 1) / 254);
      } }
    if (at.length < 20) return null; const v = Float32Array.from(at).sort(); return [0.02, 0.98].map(q => v[Math.floor((v.length - 1) * q)]);
  }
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

  /** A north-up picture, w by h metres, over the middle of the volume. */
  function setPhoto(picture, w, h) {
    photoMats[0].map?.dispose(); const t = picture && new THREE.CanvasTexture(picture); if (t) { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; photo.scale.set(w, 1, h); }
    for (const m of photoMats) { m.map = t; m.needsUpdate = true; } photo.visible = photoOn && !!t; draw();
  }

  /** Where the labels are in a view w by h, leaving out any behind it. Each is { at: [east, north], d, text, key }. */
  function spots(w, h, of = names()) {
    if (!info) return []; const [e, n] = middle(), v = new THREE.Vector3(); shift.updateWorldMatrix(true, false);
    return of.map(q => { v.set(q.at[0] - e, -q.d, -(q.at[1] - n)).applyMatrix4(shift.matrixWorld).project(camera); return { x: (v.x + 1) * w / 2, y: (1 - v.y) * h / 2, text: q.text, key: q.key, seen: Math.abs(v.z) < 1 }; }).filter(q => q.seen);
  }

  /** The place on the riverbed under a point of the canvas, 0 to 1 across and down, as { at: [east, north], d }. The bed is a height at each cell, so the sight line is walked until it goes under. */
  function touch(x, y) {
    if (!info) return null; const [e, n] = middle(), ray = new THREE.Raycaster(); camera.updateMatrixWorld(); ray.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), camera); shift.updateWorldMatrix(true, false); const r = ray.ray.applyMatrix4(shift.matrixWorld.clone().invert());
    const beds = uniforms.beds.value.image.data, w = (info.nx - 1) * info.cell / 2, h = (info.ny - 1) * info.cell / 2, bedAt = p => { const i = Math.round((p.x + w) / info.cell), j = Math.round((h - p.z) / info.cell); return i < 0 || j < 0 || i >= info.nx || j >= info.ny ? NaN : beds[j * info.nx + i]; };
    const box = new THREE.Box3(new THREE.Vector3(-w, -bedMid - 30, -h), new THREE.Vector3(w, -bedMid + 30, h)), p = new THREE.Vector3(), d = r.direction.clone().normalize(), o = r.origin.clone(); if (!box.containsPoint(o)) { if (!r.intersectBox(box, p)) return null; o.copy(p); }
    const pace = Math.max(info.cell, span() / 1500), most = span() * 3 + 60; let last = null; for (let t = 0; t < most; t += pace) { p.copy(d).multiplyScalar(t).add(o); if (!box.containsPoint(p) && t > pace) break; const b = bedAt(p); if (Number.isFinite(b)) { if (-p.y >= b) return { at: [p.x + e, n - p.z], d: b }; last = p.clone(); } }
    // Past the edge of what was surveyed, the usual depth of the bed stands in.
    const t = (-bedMid - o.y) / d.y; if (!(t > 0) || t > most * 2) return null; p.copy(d).multiplyScalar(t).add(o); return Math.abs(p.x) < w * 1.5 && Math.abs(p.z) < h * 1.5 ? { at: [p.x + e, n - p.z], d: bedMid } : null;
  }

  // ---- measurements between two places ----
  // Each is a line with a ball at each end. They are drawn over everything, a few pixels wide however far away they are.
  let tapes = [], loose = () => []; const ropes = new THREE.Group(), rod = new THREE.CylinderGeometry(1, 1, 1, 8).rotateX(Math.PI / 2), ball = new THREE.SphereGeometry(1, 12, 8), inks = [[0x0b0e11, 1008, 1.9], [0xffffff, 1009, 1]].map(([color, o, fat]) => ({ m: new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true }), o, fat })); world.add(ropes);
  const ta = new THREE.Vector3(), tb = new THREE.Vector3(), tc = new THREE.Vector3(), eyeAt = new THREE.Vector3();
  function layTapes(cam) {
    const all = info ? [...tapes, ...loose()] : []; while (ropes.children.length > all.length) ropes.remove(ropes.children.at(-1)); if (!all.length) return;
    while (ropes.children.length < all.length) { const g = new THREE.Group(); for (const { m, o } of inks) for (const shape of [rod, ball, ball]) { const p = new THREE.Mesh(shape, m); p.renderOrder = o; p.frustumCulled = false; g.add(p); } ropes.add(g); }
    const [e, n] = middle(), put = (v, q) => world.worldToLocal(shift.localToWorld(v.set(q[0] - e, -q[2], n - q[1]))); shift.updateWorldMatrix(true, false); cam.getWorldPosition(eyeAt); const k = 1 / world.getWorldScale(tc).x; 
    all.forEach((t, i) => { put(ta, t.a); put(tb, t.b); const g = ropes.children[i], long = ta.distanceTo(tb), thick = world.localToWorld(tc.lerpVectors(ta, tb, 0.5)).distanceTo(eyeAt) * k * 0.0013; g.children.forEach((p, j) => { const fat = thick * inks[j < 3 ? 0 : 1].fat, part = j % 3; if (part) { p.position.copy(part === 1 ? ta : tb); p.scale.setScalar(fat * 2.2); } else { p.position.lerpVectors(ta, tb, 0.5); p.scale.set(fat, fat, Math.max(long, 1e-6)); p.up.set(0, 1, 0.0001); p.lookAt(world.localToWorld(tc.copy(tb))); } }); });
  }

  // The headset code is only fetched where there is a headset, once there is something to show in it.
  let headset = null, asked = false, company = null; // the other people in a shared space
  async function wear() {
    if (asked || !navigator.xr) return; asked = true;
    if (!(await Promise.all(['immersive-ar', 'immersive-vr'].map(m => navigator.xr.isSessionSupported(m).catch(() => false)))).some(Boolean)) return;
    headset = await (await import('./headset.js')).makeHeadset({ renderer, scene, camera, host, world, points, dots, gather, cloud, solids: [surface, bed, sea], uniforms, extent: () => [span(), info.dz * info.nz * stretch.scale.y || 3],
      frame: shift, marks: () => { const all = labelled(), [e, n] = middle(); const spot = ({ at, d }, v) => v.set(at[0] - e, -d, -(at[1] - n)); return names().filter(q => all || q.live).map(q => ({ key: q.key, text: q.text, at: spot(q, new THREE.Vector3()), ...(q.live && { live: v => { const p = q.live(); if (p) spot(p, v); } }) })); },
      company: () => company, tapes: layTapes, onStart() { veil.off(); orbit.enabled = false; host.classList.add('worn'); }, onEnd() { orbit.enabled = true; host.classList.remove('worn'); camera.fov = 45; camera.zoom = 1; size(); view(); } });
  }

  // A plain scale bar, true on the riverbed at the middle of the view.
  const rule = host.querySelector('#scale');
  /** A round length and its width in pixels, for a view this many pixels high. */
  function rulerFor(high) {
    const away = camera.position.distanceTo(orbit.target), down = (camera.position.y - orbit.target.y) / away, bed = (camera.position.y - 0.5 * stretch.scale.y) / down;
    const m = 2 * (down > 0.2 && bed > away * 0.5 && bed < away * 2 ? bed : away) * Math.tan(camera.fov * Math.PI / 360) / high, most = 130 * m, p = 10 ** Math.floor(Math.log10(most)), n = [5, 2, 1].find(k => k * p <= most) * p;
    return { width: n / m, text: `${n < 1 ? `${Math.round(n * 100)} cm` : `${n} m`}${stretched(stretch.scale.y)}` };
  }
  function scaleBar() { const r = rulerFor(canvas.clientHeight); rule.hidden = false; rule.firstChild.textContent = r.text; rule.lastChild.style.width = `${r.width}px`; }

  function size() { const w = canvas.clientWidth, h = canvas.clientHeight, k = renderer.getPixelRatio(); if (!w || !h || renderer.xr.isPresenting) return; if (canvas.width !== Math.floor(w * k) || canvas.height !== Math.floor(h * k)) renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); draw(); uniforms.px.value = h * renderer.getPixelRatio(); }
  new ResizeObserver(() => { size(); if (needView && info) view(); }).observe(canvas);
  let quick = 8e6, share = 1, slow = 0, last = 0;
  renderer.setAnimationLoop(now => {
    if (headset?.on) { headset.frame(now); return; }
    if (!info || !canvas.clientWidth) return;
    if (move) { const t = Math.min(1, (performance.now() - move.t) / 350), e = 1 - (1 - t) ** 3; camera.position.lerpVectors(move.a, move.b, e); orbit.target.lerpVectors(move.c, move.d, e); if (t === 1) move = null; draw(); }
    orbit.update(); if (company?.screen(performance.now())) stirred = true;
    // The nearest distance drawn follows the zoom. Fixed close up, surfaces lying together would flicker through each other from far away.
    if (dirty) { const near = Math.min(1, Math.max(0.05, camera.position.distanceTo(orbit.target) / 60)); if (Math.abs(near / camera.near - 1) > 0.2) { camera.near = near; camera.updateProjectionMatrix(); } }
    if (dirty) {
      // While the view moves, a slow graphics card gets a share of the points, which only ever goes down until it stops.
      // The next move starts from what this one could keep up with.
      const ms = now - last, n = showing(), going = ms < 250; last = now; dirty = false;
      if (!going) { share = Math.min(1, quick / n); slow = 0; } else { slow = ms > 40 ? slow + 1 : 0; if (slow > 3 && share * n > 5e5) { share *= 0.6; quick = share * n; slow = 0; } else if (ms < 20) quick = Math.max(quick, Math.min(2e7, share * n * 1.15)); }
      allot(share); layTapes(camera); renderer.render(scene, camera); scaleBar(); drawn(); stirred = false;
    } else if (stirred) {
      // While the view itself is moving, the next frame of that shows this too.
      stirred = false; if (points.visible && batches.length && !veil.on && now - last > 200) { share = 1; lay(); } layTapes(camera); renderer.render(scene, camera); scaleBar(); drawn();
    } else if (share < 1 && now - last > 200) { share = 1; allot(1); renderer.render(scene, camera); }
  });
  return {
    get headset() { return headset; }, get company() { return company; }, set company(c) { company = c; }, setVolume, addPoints, get counts() { return { shown: showing(), held: batches.reduce((a, b) => a + b.n, 0), share }; }, setBodies, setSurface, inView, setSea, seaPaint, seaStyle, setFence, setPhoto, setHome, view, spots, touch, draw, stir, setTapes(t) { tapes = t; stir(); }, set loose(f) { loose = f; }, get space() { return info && { frame: shift, middle: middle(), scene, renderer, camera, world, spin: orbit }; },
    show(o) { points.visible = o.points; surface.visible = o.surface; bed.visible = o.bed; seaOn = o.sea; seaShow(); fence.visible = o.fence; photoOn = o.photo; photo.visible = o.photo && !!photoMats[0].map; for (const m of photoMats) m.opacity = o.photoOpacity; draw(); },
    style(o) { stretch.scale.y = o.stretch; uniforms.size.value = o.size; uniforms.opacity.value = o.opacity; uniforms.level.value = o.level; uniforms.tint.value.set(...o.tint); from = o.from; uniforms.speck.value = o.speck; uniforms.range.value.set(o.top, o.bottom); const k = `${o.palette} ${o.by}${surface.visible ? ` ${o.deep}` : ''}`; look = o; if (k !== painted) { painted = k; paint(); } draw(); headset?.changed(o.size); },
    /** Where the camera is, to come back to. */
    get eye() { if (needView) view(); return { set, from: camera.position.toArray(), at: orbit.target.toArray() }; },
    set eye(v) { if (v.set) return view(v.set); size(); needView = false; move = null; set = ''; orbit.target.set(...v.at); camera.position.set(...v.from); orbit.update(); draw(); },
    /** Which way the camera looks from, degrees from north, and how steeply down, 0 to 1. */
    get facing() { const v = camera.position.clone().sub(orbit.target); return { from: (Math.atan2(v.x, -v.z) * 180 / Math.PI + 360) % 360, down: v.y / (v.length() || 1) }; },
    /** Turns the view about its middle, by angles, and moves it `near` times as far away. */
    turn(across, up, near = 1) {
      if (needView) view(); if (set && !move) camera.position.copy(place(set, canvas.clientWidth, canvas.clientHeight).to); move = null; set = '';
      const v = camera.position.clone().sub(orbit.target), q = new THREE.Spherical().setFromVector3(v); q.theta -= across; q.phi = Math.max(0.02, Math.min(Math.PI - 0.02, q.phi - up)); q.radius = Math.max(orbit.minDistance, Math.min(orbit.maxDistance, q.radius * near)); camera.position.copy(orbit.target).add(v.setFromSpherical(q)); orbit.update(); draw();
    },
    /** The view now, w by h pixels of page at k times that, on a canvas of its own. */
    image({ w, h, k, scale, credit, labels, names: of, ropes: t = tapes }) {
      if (needView) view(); const eye = camera.position.clone(); orbit.update(); if (set && !move) { camera.position.copy(place(set, w, h).to); camera.lookAt(orbit.target); }
      camera.near = Math.min(1, Math.max(0.05, camera.position.distanceTo(orbit.target) / 60));
      const bg = scene.background, ratio = renderer.getPixelRatio(), was = renderer.getSize(new THREE.Vector2()), aspect = camera.aspect, px = uniforms.px.value, c = document.createElement('canvas'), g = c.getContext('2d'); c.width = Math.round(w * k); c.height = Math.round(h * k);
      renderer.setPixelRatio(1); renderer.setSize(c.width, c.height, false); camera.aspect = w / h; camera.updateProjectionMatrix(); uniforms.px.value = c.height; scene.background = new THREE.Color(0x0b0e11); allot(1); const had = tapes, free = loose; tapes = t; loose = () => []; layTapes(camera); renderer.render(scene, camera); tapes = had; loose = free; g.drawImage(canvas, 0, 0, c.width, c.height);
      if (labels) c.names = paintLabels(g, labels(spots(w, h, of)), w, h, k);
      const r = rulerFor(h); camera.position.copy(eye); camera.lookAt(orbit.target); scene.background = bg; renderer.setPixelRatio(ratio); renderer.setSize(was.x, was.y, false); camera.aspect = aspect; camera.updateProjectionMatrix(); uniforms.px.value = px; allot(share); renderer.render(scene, camera); draw();
      g.fillStyle = '#fff'; if (scale) { const x = c.width - 16 * k, y = c.height - 18 * k; g.fillRect(x - r.width * k, y, r.width * k, 2 * k); g.font = `${12 * k}px system-ui, sans-serif`; g.textAlign = 'center'; g.fillText(r.text, x - r.width * k / 2, y - 6 * k); }
      if (credit) { g.font = `${8 * k}px system-ui, sans-serif`; g.textAlign = 'left'; g.fillText(credit, 12 * k, c.height - 12 * k); } return c;
    },
  };
}
