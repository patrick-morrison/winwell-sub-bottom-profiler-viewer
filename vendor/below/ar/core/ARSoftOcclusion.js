/**
 * Soft real-world occlusion for AR (WebXR depth sensing), after Meta's Depth
 * API soft occlusion.
 *
 * three.js's built-in occluder writes the headset's depth map straight into
 * the depth buffer: crisp but blocky. Quest's browser already reprojects the
 * depth map to each eye, so what remains is how edges are resolved.
 *
 * Each XR frame one small pass runs at depth-map resolution (320² per eye) and
 * stores, per texel, the nearest, farthest and mean depth of its neighbourhood
 * (in metres). The model's materials take one bilinear sample of that:
 *   - flat neighbourhoods (min ≈ max: walls, floor, tabletops) get a crisp
 *     comparison against the mean, so they don't shimmer;
 *   - at a real depth step (the edge of a person or chair) the model fades
 *     across the near-to-far gap, softening only true edges.
 * No history is kept, so nothing lags or wobbles when you move. The fade goes
 * to premultiplied alpha, so occluded parts blend into passthrough.
 *
 * Only the AR model is patched; hands and the world cube are not. Patched
 * materials still work everywhere else: occlusion is gated by a uniform.
 */

import * as THREE from 'three';

const PATCHED = Symbol('belowSoftOcclusion');
const EYE_SIZE = 320; // per-eye resolution of the depth statistics (Quest 3 depth is 320²)

export class ARSoftOcclusion {
  constructor(renderer) {
    this.renderer = renderer;
    this.enabled = false;
    this.uniforms = {
      belowSmoothDepth: { value: null },
      belowEyeSize: { value: new THREE.Vector2(1, 1) },
      belowOcclusionOn: { value: 0 },
      // Depth tolerance in metres: base + fraction of distance (sensor noise grows with range)
      belowOcclusionBand: { value: new THREE.Vector2(0.02, 0.02) }
    };
    this._target = null;
  }

  setEnabled(enabled) {
    this.enabled = enabled === true;
    if (!this.enabled) this.uniforms.belowOcclusionOn.value = 0;
  }

  /**
   * Call once per XR frame, before the scene renders.
   * @param {THREE.Object3D} root - the AR model group
   * @param {{from: {near: number, far: number}}|null} [depthRanges] - ARNearPlane.ranges();
   *   from is the range the depth map is encoded in, which need not be the session's
   */
  update(root, depthRanges = null) {
    const xr = this.renderer.xr;
    const texture = this.enabled ? xr.getDepthTexture?.() : null;
    if (!texture) {
      this.uniforms.belowOcclusionOn.value = 0;
      return;
    }
    // Soft occlusion replaces three's hard depth occluder.
    const hardMesh = xr.getDepthSensingMesh?.();
    if (hardMesh) hardMesh.visible = false;

    const session = xr.getSession?.();
    const viewport = xr.getCamera?.()?.cameras?.[0]?.viewport;
    if (viewport) this.uniforms.belowEyeSize.value.set(viewport.z, viewport.w);

    const range = depthRanges?.from
      || { near: session?.renderState?.depthNear ?? 0.1, far: session?.renderState?.depthFar ?? 1000 };
    this._prepare(texture, range.near, range.far);
    this.uniforms.belowOcclusionOn.value = 1;

    root?.traverse?.((object) => {
      if (!object.isMesh) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) this.patch(material);
    });
  }

  _ensurePass() {
    if (this._target) return;
    this._target = new THREE.WebGLRenderTarget(EYE_SIZE * 2, EYE_SIZE, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      generateMipmaps: false
    });
    this._material = new THREE.ShaderMaterial({
      uniforms: {
        envDepth: { value: null },
        depthRange: { value: new THREE.Vector2(0.1, 1000) },
        texel: { value: new THREE.Vector2(1 / EYE_SIZE, 1 / EYE_SIZE) }
      },
      vertexShader: PREPARE_VERTEX,
      fragmentShader: PREPARE_FRAGMENT,
      depthTest: false,
      depthWrite: false
    });
    this._quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this._material);
    this._quad.frustumCulled = false;
    this._scene = new THREE.Scene();
    this._scene.add(this._quad);
    this._camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  _prepare(envTexture, near, far) {
    this._ensurePass();
    const renderer = this.renderer;
    const u = this._material.uniforms;
    u.envDepth.value = envTexture;
    u.depthRange.value.set(near, far);

    const previousTarget = renderer.getRenderTarget();
    const xrEnabled = renderer.xr.enabled;
    renderer.xr.enabled = false;
    try {
      renderer.setRenderTarget(this._target);
      renderer.render(this._scene, this._camera);
    } finally {
      renderer.xr.enabled = xrEnabled;
      renderer.setRenderTarget(previousTarget);
    }
    this.uniforms.belowSmoothDepth.value = this._target.texture;
  }

  patch(material) {
    if (!material || material[PATCHED]) return;
    if (material.isShaderMaterial || material.isRawShaderMaterial) return;
    material[PATCHED] = true;

    const uniforms = this.uniforms;
    const previousCompile = material.onBeforeCompile;
    const previousKey = material.customProgramCacheKey;
    material.onBeforeCompile = function onBeforeCompile(shader, renderer) {
      previousCompile?.call(this, shader, renderer);
      // Lit materials carry vViewPosition; unlit ones are left unoccluded.
      if (!shader.fragmentShader.includes('#include <dithering_fragment>')
        || !shader.fragmentShader.includes('vViewPosition')) return;
      Object.assign(shader.uniforms, uniforms);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${OCCLUSION_PARS}`)
        .replace('#include <dithering_fragment>', `#include <dithering_fragment>\n${OCCLUSION_MAIN}`);
    };
    material.customProgramCacheKey = function customProgramCacheKey() {
      const base = previousKey ? previousKey.call(this) : '';
      return `${base}|belowSoftOcclusion`;
    };
    material.needsUpdate = true;
  }

  dispose() {
    this._target?.dispose();
    this._target = null;
    this._material?.dispose();
    this._quad?.geometry.dispose();
    this._material = null;
    this._quad = null;
    this._scene = null;
  }
}

const PREPARE_VERTEX = /* glsl */`
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = vec4( position.xy, 0.0, 1.0 );
}`;

// Per texel: (nearest, farthest, mean) linear depth over a 3x3 neighbourhood.
const PREPARE_FRAGMENT = /* glsl */`
uniform sampler2DArray envDepth;
uniform vec2 depthRange;
uniform vec2 texel;
varying vec2 vUv;

float linearDepth( float d ) {
	float n = depthRange.x;
	float f = depthRange.y;
	if ( f > 1.0e5 ) return n / max( 1.0 - d, 1.0e-6 );
	return ( n * f ) / max( f - d * ( f - n ), 1.0e-6 );
}

void main() {
	// Left half of the target is the left eye, right half the right eye.
	float layer = vUv.x < 0.5 ? 0.0 : 1.0;
	vec2 uv = vec2( fract( vUv.x * 2.0 ), vUv.y );
	float nearest = 1.0e4;
	float farthest = 0.0;
	float sum = 0.0;
	for ( int x = - 1; x <= 1; x ++ ) {
		for ( int y = - 1; y <= 1; y ++ ) {
			float d = min( linearDepth( texture( envDepth, vec3( uv + vec2( x, y ) * texel, layer ) ).r ), 1.0e4 );
			nearest = min( nearest, d );
			farthest = max( farthest, d );
			sum += d;
		}
	}
	gl_FragColor = vec4( nearest, farthest, sum / 9.0, 1.0 );
}`;

const OCCLUSION_PARS = /* glsl */`
uniform sampler2D belowSmoothDepth;
uniform vec2 belowEyeSize;
uniform float belowOcclusionOn;
uniform vec2 belowOcclusionBand;
`;

const OCCLUSION_MAIN = /* glsl */`
	if ( belowOcclusionOn > 0.5 ) {
		// Eyes are side by side in the framebuffer and in the depth statistics.
		vec2 belowUv = gl_FragCoord.xy / belowEyeSize;
		belowUv.x *= 0.5;
		vec3 belowEnv = texture2D( belowSmoothDepth, belowUv ).rgb; // nearest, farthest, mean
		float belowFragZ = vViewPosition.z; // three stores vViewPosition = -mvPosition, so .z is the positive distance
		float belowTol = belowOcclusionBand.x + belowOcclusionBand.y * belowFragZ;
		float belowVis;
		if ( belowEnv.y - belowEnv.x < 2.0 * belowTol ) {
			// Flat surface: crisp test against the mean, with a narrow anti-aliased edge.
			belowVis = smoothstep( - belowTol, belowTol * 0.25, belowEnv.z - belowFragZ );
		} else {
			// Depth step: fade across the gap between the near and far surfaces.
			belowVis = 1.0 - smoothstep( belowEnv.x - belowTol, belowEnv.y - belowTol, belowFragZ );
			belowVis = max( belowVis, smoothstep( - belowTol, belowTol * 0.25, belowEnv.x - belowFragZ ) );
		}
		gl_FragColor *= belowVis;
	}
`;
