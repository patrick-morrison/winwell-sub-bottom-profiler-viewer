// Labels in a headset: a dot on each spot, with its text standing on it. The look and the sizes follow BelowJS 2.1's AR annotations.
import * as THREE from 'three';

const { clamp, smoothstep } = THREE.MathUtils, LINE = 96;   // pixels in a line of text
const turn = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
/** How far off text can be read, in metres, for a model this long in the room and at this scale. */
const reach = (long, scale) => Math.max(clamp((scale / 0.3) ** 0.4, 1.6, 3), Math.min(10, long / 4));
/** Text height for its distance: a steady size to the eye, but no smaller close up, so leaning in reads more. */
const tall = (away, scale, far) => Math.max(clamp(away * 0.016, 0.009, 0.03) * clamp((scale / 0.017) ** 0.39, 1, 1.6), Math.min(away, far * 1.4) * 0.016);
const dotSize = away => Math.max(0.002, away * 0.004);

/** `marks()` gives each label as { key, text, at }, with `at` a point inside `frame`. */
export function makeTags({ scene, frame, marks, px }) {
  const group = new THREE.Group(), eye = new THREE.Vector3(), look = new THREE.Vector3(), spot = new THREE.Vector3(), size = new THREE.Vector3(); group.visible = false; scene.add(group);
  const dots = new THREE.Points(new THREE.BufferGeometry(), new THREE.ShaderMaterial({ uniforms: { px }, transparent: true, depthTest: false, depthWrite: false,
    vertexShader: `attribute float r; uniform float px; void main(){ vec4 p=viewMatrix*vec4(position,1.); gl_Position=projectionMatrix*p; gl_PointSize=max(5.,r*px*projectionMatrix[1][1]/max(-p.z,.001)); }`,
    fragmentShader: `void main(){ float d=length(gl_PointCoord-.5)*2.; gl_FragColor=vec4(mix(vec3(1.),vec3(.01,.015,.025),smoothstep(.68,.82,d)),.9*(1.-smoothstep(.86,1.,d)));
      #include <colorspace_fragment>
      }` })); dots.frustumCulled = false; dots.renderOrder = 1003; group.add(dots);
  // Upright, and turned about the vertical only, so a tilted head never tips the text.
  const plane = new THREE.PlaneGeometry(), material = map => new THREE.ShaderMaterial({ uniforms: { map: { value: map }, fade: { value: 0 }, right: { value: new THREE.Vector3(1, 0, 0) } }, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `varying vec2 at; uniform vec3 right; void main(){ at=uv; gl_Position=projectionMatrix*viewMatrix*vec4(modelMatrix[3].xyz+right*position.x*length(modelMatrix[0].xyz)+vec3(0.,position.y*length(modelMatrix[1].xyz),0.),1.); }`,
    fragmentShader: `varying vec2 at; uniform sampler2D map; uniform float fade; void main(){ gl_FragColor=texture2D(map,at); gl_FragColor.a*=fade; if(gl_FragColor.a<.01) discard;
      #include <colorspace_fragment>
      }` });
  function write(text) {
    const c = document.createElement('canvas'), g = c.getContext('2d'), font = `600 ${LINE / 1.5}px system-ui, sans-serif`; g.font = font;
    let s = text; while (s.length > 1 && g.measureText(s).width > 990) s = `${s.replace(/\u2026$/, '').slice(0, -1).trimEnd()}\u2026`;
    c.width = Math.ceil(g.measureText(s).width + 28); c.height = LINE; g.font = font; g.textBaseline = 'middle'; g.lineJoin = 'round';
    g.strokeStyle = 'rgba(12,18,28,.8)'; g.lineWidth = 11; g.strokeText(s, 14, LINE / 2 + 2); g.fillStyle = '#fff'; g.fillText(s, 14, LINE / 2 + 2);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return { map: t, shape: c.width / LINE };
  }
  let tags = [], read = 0, fresh = false;
  /** A label that has just been made springs into place. */
  const spring = age => age >= 420 ? 1 : 1 + 1.9 * (age / 420 - 1) ** 3 + 0.9 * (age / 420 - 1) ** 2;
  let begun = false; const wipe = t => { group.remove(t.mesh); t.mesh.material.uniforms.map.value.dispose(); t.mesh.material.dispose(); };
  function refresh() {
    const was = new Map(tags.map(t => [t.key, t])), now = marks(), read0 = begun; begun = true;
    tags = now.map(m => {
      const old = was.get(m.key); let t = old; if (t?.text === m.text) was.delete(m.key); else { const w = write(m.text); t = { key: m.key, text: m.text, shape: w.shape, mesh: new THREE.Mesh(plane, material(w.map)), yaw: old?.yaw ?? NaN, turning: false, clear: old?.clear ?? 0, open: old?.open ?? false, born: old?.born ?? (read0 ? performance.now() : 0) }; t.mesh.renderOrder = 1004; t.mesh.frustumCulled = false; group.add(t.mesh); }
      t.at = m.at; t.live = m.live; t.spot ??= new THREE.Vector3(); return t;
    });
    for (const t of was.values()) wipe(t);
    if (dots.geometry.getAttribute('position')?.count !== tags.length) { dots.geometry.dispose(); dots.geometry = new THREE.BufferGeometry(); dots.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tags.length * 3), 3)); dots.geometry.setAttribute('r', new THREE.BufferAttribute(new Float32Array(tags.length), 1)); }
    group.visible = tags.length > 0;
  }
  return {
    end() { tags.forEach(wipe); tags = []; group.visible = false; read = 0; begun = false; },
    /** Labels have changed, so they are read again at the next frame. */
    soon() { fresh = true; },
    /** Places every label for this frame, seen from `camera`. `long` is the model's length in the room. */
    update(ms, now, camera, long) {
      if (!read || now - read > (fresh ? 60 : 500)) { read = now; fresh = false; refresh(); } if (!tags.length) return;
      const s = Math.min(0.1, ms / 1000), ease = k => 1 - Math.exp(-k * s); frame.updateWorldMatrix(true, false); const scale = frame.getWorldScale(size).x, far = reach(long, scale);
      eye.setFromMatrixPosition(camera.matrixWorld); look.setFromMatrixColumn(camera.matrixWorld, 2).negate(); const p = dots.geometry.getAttribute('position'), r = dots.geometry.getAttribute('r');
      tags.forEach((t, i) => {
        t.live?.(t.at); t.spot.copy(t.at).applyMatrix4(frame.matrixWorld); t.away = t.spot.distanceTo(eye); t.dot = dotSize(t.away); p.setXYZ(i, ...t.spot); r.setX(i, t.dot / 0.84);
        // Each turns to the wearer once it is 10 degrees out, and at once if it was out of sight.
        const to = Math.atan2(eye.x - t.spot.x, eye.z - t.spot.z), off = Math.abs(turn(t.yaw, to)), seen = spot.copy(t.spot).sub(eye).normalize().dot(look) > 0.12;
        if (Number.isNaN(t.yaw) || (seen && !t.seen)) { t.yaw = to; t.turning = false; } else { t.turning = off > (t.turning ? 0.026 : 0.175); if (t.turning) t.yaw += turn(t.yaw, to) * ease(4.5); } t.seen = seen;
        const h = tall(t.away, scale, far) * 1.5 * (t.live ? 1 : Math.max(0.01, spring(performance.now() - t.born))), w = h * t.shape, u = t.mesh.material.uniforms; u.right.value.set(Math.cos(t.yaw), 0, -Math.sin(t.yaw));
        t.mesh.position.copy(t.spot).addScaledVector(u.right.value, w / 2 - t.dot * 0.6); t.mesh.position.y += t.dot * 0.9 + h / 2; t.mesh.scale.set(w, h, 1);
        // Its box as the wearer sees it, in radians, for keeping labels off each other.
        const dy = t.mesh.position.y - eye.y, flat = Math.hypot(t.spot.x - eye.x, t.spot.z - eye.z) || 0.01; t.box = [Math.atan2(t.spot.x - eye.x, eye.z - t.spot.z), w / flat, Math.atan2(dy, flat), h * flat / t.away ** 2];
      });
      p.needsUpdate = r.needsUpdate = true;
      // The nearest is placed first. One already showing keeps its place until something is clearly nearer, so nothing flickers.
      const placed = []; for (const t of [...tags].sort((a, b) => a.away * (a.open ? 0.85 : 1) - b.away * (b.open ? 0.85 : 1))) {
        const [x, w, y, h] = t.box, gap = t.open ? 0 : 0.012, hit = placed.some(([X, W, Y, H]) => { const d = turn(X, x); return d < W + gap && -d < w + gap && Math.abs(Y - y) < (H + h) * 0.36 + gap; });
        t.open = !hit; if (t.seen && t.away < far * 1.4 && !hit) placed.push(t.box);
        t.clear += ((hit ? 0 : 1) - t.clear) * ease(8); const f = t.clear * (1 - smoothstep(t.away, far, far * 1.4)); t.mesh.material.uniforms.fade.value = f; t.mesh.visible = f > 0.01;
      }
    },
  };
}
