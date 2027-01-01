// The cloud of points kept as a picture while the camera is still. Other people, pointers and measurements can then move
// about in front of it and behind it without the millions of points being drawn again.
import * as THREE from 'three';

/** `cloud` holds the points, `mat` is their material, and `solid()` gives what hides points behind it. */
export function makeVeil(renderer, scene, camera, cloud, mat, solid) {
  const size = new THREE.Vector2(), u = { picture: { value: null }, front: { value: null } }; let target = null;
  // It is as far away as the front of the stronger points, so a hand nearer than that is clear of it and one further in is seen through it.
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: u, transparent: true, premultipliedAlpha: true, depthWrite: false,
    vertexShader: 'void main(){ gl_Position=vec4(position.xy,0.,1.); }',
    fragmentShader: 'uniform sampler2D picture; uniform highp sampler2D front; void main(){ ivec2 p=ivec2(gl_FragCoord.xy); gl_FragColor=texelFetch(picture,p,0); gl_FragDepth=texelFetch(front,p,0).r; }' }));
  sheet.frustumCulled = false; sheet.renderOrder = 2; sheet.visible = false; scene.add(sheet);
  const depth = mat.clone(); depth.uniforms = mat.uniforms; depth.transparent = false; depth.depthWrite = true; depth.colorWrite = false; depth.blending = THREE.NoBlending;
  /** Draws with only some things in sight. */
  function only(keep) {
    const put = [], hide = o => { for (const c of o.children) { if (keep.includes(c) || c === cloud) continue; let up = cloud; while (up && up !== c) up = up.parent; if (up) hide(c); else { put.push([c, c.visible]); c.visible = false; } } };
    hide(scene); renderer.render(scene, camera); for (const [o, v] of put) o.visible = v;
  }
  return {
    get on() { return sheet.visible; }, off() { sheet.visible = false; },
    /** Takes the picture. `strong(f)` runs f with only the stronger points left in. */
    take(strong) {
      renderer.getDrawingBufferSize(size); const { x: w, y: h } = size;
      if (target?.width !== w || target?.height !== h) { target?.dispose(); u.picture.value?.dispose(); target = new THREE.WebGLRenderTarget(w, h, { depthTexture: new THREE.DepthTexture(w, h) }); u.front.value = target.depthTexture; u.picture.value = new THREE.FramebufferTexture(w, h); }
      const back = solid().filter(o => o.visible), bg = scene.background; scene.background = null; sheet.visible = false; for (const o of back) o.material.colorWrite = false; only(back); for (const o of back) o.material.colorWrite = true;
      renderer.copyFramebufferToTexture(u.picture.value);
      strong(depth, () => { renderer.setRenderTarget(target); renderer.clear(); only([]); renderer.setRenderTarget(null); }); scene.background = bg; sheet.visible = true;
    },
  };
}
