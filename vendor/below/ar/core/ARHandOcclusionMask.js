/**
 * Keep the user's own hand models (gloves) out of hard AR occlusion.
 *
 * three.js's hard occluder writes the headset's depth map into the depth
 * buffer before anything else draws. The real hand is where the glove is, so
 * its depth hides the glove. The gloves are translucent and so draw last;
 * they can't simply draw before the occluder.
 *
 * Instead the occluder skips the real hand: for each tracked hand and eye we
 * project its joints to a screen box and a depth range (padded by the glove's
 * thickness), and the occluder writes no real depth for texels inside the box
 * whose real depth lies in that range. A table behind the hand or a person in
 * front of it is outside the range and still occludes. The gloves then depth-
 * test against the model only, so they still sit correctly in front of or
 * behind it.
 *
 * Soft occlusion needs none of this: it hides three's occluder and fades only
 * the model's materials.
 */

import * as THREE from 'three';
import { REENCODE_DEPTH_GLSL, rangeUniform } from './ARNearPlane.js';

const HANDS = 2;
const EYES = 2;
// Glove thickness around each joint, in metres.
const JOINT_PADDING = 0.025;

const _view = new THREE.Vector3();

/**
 * Screen box and window-depth range of a set of joints seen by one eye.
 * @param {THREE.Vector3[]} points - joint world positions
 * @param {THREE.Camera} camera - an eye camera (matrixWorldInverse, projectionMatrix current)
 * @param {number} [padding] - metres added around each joint
 * @returns {{rect: number[], depth: number[]}|null} rect is [minU, minV, maxU, maxV]
 *   in the eye's 0..1 coordinates (v up); depth is [near, far] window depth.
 *   null when no joint is in front of the eye.
 */
export function handScreenBounds(points, camera, padding = JOINT_PADDING) {
  const e = camera.projectionMatrix.elements;
  let minU = Infinity; let minV = Infinity; let maxU = -Infinity; let maxV = -Infinity;
  let minD = Infinity; let maxD = -Infinity;
  for (const point of points) {
    _view.copy(point).applyMatrix4(camera.matrixWorldInverse);
    const w = -_view.z;
    if (w <= padding) {
      // A joint at or behind the eye: the hand may cover the whole view.
      minU = 0; minV = 0; maxU = 1; maxV = 1; minD = 0;
      continue;
    }
    const x = (e[0] * _view.x + e[8] * _view.z) / w;
    const y = (e[5] * _view.y + e[9] * _view.z) / w;
    const padX = (padding * Math.abs(e[0])) / w;
    const padY = (padding * Math.abs(e[5])) / w;
    minU = Math.min(minU, (x - padX) * 0.5 + 0.5);
    maxU = Math.max(maxU, (x + padX) * 0.5 + 0.5);
    minV = Math.min(minV, (y - padY) * 0.5 + 0.5);
    maxV = Math.max(maxV, (y + padY) * 0.5 + 0.5);
    for (const z of [_view.z + padding, _view.z - padding]) {
      const zw = Math.max(-z, 1e-6);
      const depth = ((e[10] * z + e[14]) / zw) * 0.5 + 0.5;
      minD = Math.min(minD, depth);
      maxD = Math.max(maxD, depth);
    }
  }
  if (minU === Infinity) return null;
  return { rect: [minU, minV, maxU, maxV], depth: [Math.max(0, minD), Math.min(1, maxD)] };
}

const MASK_FRAGMENT = `
uniform sampler2DArray depthColor;
uniform vec2 depthFrom;
uniform vec2 depthTo;
uniform float depthWidth;
uniform float depthHeight;
uniform vec4 handRect[${EYES * HANDS}];
uniform vec2 handDepth[${EYES * HANDS}];
${REENCODE_DEPTH_GLSL}

void main() {
	vec2 coord = vec2( gl_FragCoord.x / depthWidth, gl_FragCoord.y / depthHeight );
	int eye = coord.x >= 1.0 ? 1 : 0;
	vec2 uv = vec2( coord.x - float( eye ), coord.y );
	// Real depth comes in the depth map's range; the scene may render with a nearer near plane.
	float depth = belowReencodeDepth( texture( depthColor, vec3( uv, eye ) ).r, depthFrom, depthTo );
	for ( int i = 0; i < ${HANDS}; i ++ ) {
		vec4 box = handRect[ eye * ${HANDS} + i ];
		vec2 range = handDepth[ eye * ${HANDS} + i ];
		if ( all( greaterThanEqual( uv, box.xy ) ) && all( lessThanEqual( uv, box.zw ) )
			&& depth >= range.x && depth <= range.y ) discard;
	}
	gl_FragDepth = depth;
}`;

const MASK_VERTEX = `
void main() {
	gl_Position = vec4( position, 1.0 );
}`;

export class ARHandOcclusionMask {
  constructor(renderer) {
    this.renderer = renderer;
    this.material = null;
    this._threeMaterial = null;
    this._points = [];
  }

  /**
   * Call once per XR frame, before rendering.
   * @param {Array<THREE.Group|null>} hands - XR hand groups (joints in world space)
   * @param {THREE.Camera} [camera] - the scene camera, to bring the eye cameras
   *   up to this frame's pose (three.js otherwise does it inside render())
   * @param {{from: {near: number, far: number}, to: {near: number, far: number}}|null} [depthRanges]
   *   the depth map's range and the scene's (ARNearPlane.ranges()); null when they match
   */
  update(hands, camera, depthRanges = null) {
    const xr = this.renderer.xr;
    const mesh = xr.getDepthSensingMesh?.();
    if (!mesh || !mesh.visible) return;
    if (mesh.material !== this.material) this._adopt(mesh);
    const { depthFrom, depthTo } = this.material.uniforms;
    if (depthRanges) {
      depthFrom.value.fromArray(rangeUniform(depthRanges.from));
      depthTo.value.fromArray(rangeUniform(depthRanges.to));
    } else {
      depthFrom.value.set(0.1, 1e9);
      depthTo.value.set(0.1, 1e9);
    }

    if (camera && hands.some((hand) => hand?.userData?.handModel?.visible)) xr.updateCamera?.(camera);
    const cameras = xr.getCamera?.()?.cameras || [];
    const rects = this.material.uniforms.handRect.value;
    const depths = this.material.uniforms.handDepth.value;
    for (let eye = 0; eye < EYES; eye++) {
      for (let h = 0; h < HANDS; h++) {
        const slot = eye * HANDS + h;
        const bounds = cameras[eye] ? this._bounds(hands[h], cameras[eye]) : null;
        if (bounds) {
          rects[slot].fromArray(bounds.rect);
          depths[slot].fromArray(bounds.depth);
        } else {
          rects[slot].set(2, 2, -1, -1); // empty box
        }
      }
    }
  }

  _bounds(hand, camera) {
    if (!hand?.userData?.handModel?.visible || !hand.joints) return null;
    const points = this._points;
    points.length = 0;
    for (const name in hand.joints) {
      const joint = hand.joints[name];
      if (joint.visible) points.push(joint.getWorldPosition(joint.userData.belowWorld ||= new THREE.Vector3()));
    }
    return points.length ? handScreenBounds(points, camera) : null;
  }

  // Take over three's occluder with the same shader plus the hand mask. The
  // depth uniforms are shared, so three's per-frame updates still apply.
  _adopt(mesh) {
    const source = mesh.material;
    this.material?.dispose();
    this.material = new THREE.ShaderMaterial({
      vertexShader: MASK_VERTEX,
      fragmentShader: MASK_FRAGMENT,
      uniforms: {
        depthColor: source.uniforms.depthColor,
        depthWidth: source.uniforms.depthWidth,
        depthHeight: source.uniforms.depthHeight,
        depthFrom: { value: new THREE.Vector2(0.1, 1e9) },
        depthTo: { value: new THREE.Vector2(0.1, 1e9) },
        handRect: { value: Array.from({ length: EYES * HANDS }, () => new THREE.Vector4(2, 2, -1, -1)) },
        handDepth: { value: Array.from({ length: EYES * HANDS }, () => new THREE.Vector2()) }
      }
    });
    this._threeMaterial = source;
    mesh.material = this.material;
  }

  dispose() {
    const mesh = this.renderer.xr.getDepthSensingMesh?.();
    if (mesh && this._threeMaterial && mesh.material === this.material) mesh.material = this._threeMaterial;
    this.material?.dispose();
    this.material = null;
    this._threeMaterial = null;
  }
}
