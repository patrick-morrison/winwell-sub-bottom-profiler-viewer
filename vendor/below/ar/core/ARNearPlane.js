/**
 * Keep AR's near clipping plane close to the eye.
 *
 * With depth sensing on (occlusion), three.js sets the session's near plane to
 * the depth map's: 0.1 m on Quest 3. Anything within 10 cm of the eye is then
 * clipped and passthrough shows through, so leaning in to look at a model
 * cuts away its nearest surface. Without depth the near plane is the camera's.
 *
 * This keeps the session's near plane at AR_NEAR and remembers the range three
 * asked for, which is the range the depth map is encoded in. The occluders use
 * it to re-encode real depth into the scene's depth range.
 */

export const AR_NEAR = 0.02;

// Far planes beyond this are treated as infinite (Quest reports Infinity).
const INFINITE_FAR = 1e5;

export class ARNearPlane {
  constructor(near = AR_NEAR) {
    this.near = near;
    this.session = null;
    this._ownMethod = null;
    this.requested = null;
  }

  /**
   * Route the session's render-state updates through the near-plane limit.
   * @param {XRSession} session
   */
  attach(session) {
    if (!session || session === this.session) return;
    this.detach();
    const original = session.updateRenderState;
    if (typeof original !== 'function') return;
    this.session = session;
    this._ownMethod = Object.prototype.hasOwnProperty.call(session, 'updateRenderState') ? original : null;
    this.requested = null;
    const plane = this;
    session.updateRenderState = function updateRenderState(state) {
      if (state && typeof state.depthNear === 'number') {
        plane.requested = {
          near: state.depthNear,
          far: typeof state.depthFar === 'number' ? state.depthFar : plane.requested?.far ?? Infinity
        };
        if (state.depthNear > plane.near) state = { ...state, depthNear: plane.near };
      }
      return original.call(this, state);
    };
  }

  detach() {
    if (this.session) {
      if (this._ownMethod) this.session.updateRenderState = this._ownMethod;
      else delete this.session.updateRenderState;
    }
    this.session = null;
    this._ownMethod = null;
    this.requested = null;
  }

  /**
   * Depth ranges for re-encoding real depth, or null when there is nothing to do.
   * @returns {{from: {near: number, far: number}, to: {near: number, far: number}}|null}
   *   from is the depth map's range, to is the range the scene renders with.
   */
  ranges() {
    const requested = this.requested;
    if (!requested) return null;
    return {
      from: { near: requested.near, far: requested.far },
      to: { near: Math.min(requested.near, this.near), far: requested.far }
    };
  }
}

function distance(d, near, far) {
  if (!(far < INFINITE_FAR)) return near / Math.max(1 - d, 1e-7);
  return (near * far) / Math.max(far - d * (far - near), 1e-7);
}

function windowDepth(z, near, far) {
  if (!(far < INFINITE_FAR)) return 1 - near / z;
  return (far * (z - near)) / (z * (far - near));
}

/**
 * Window depth d written with one near/far range, as the same distance in another.
 * The GLSL in the occluders follows this exactly.
 */
export function reencodeDepth(d, from, to) {
  if (d >= 1) return 1;
  return windowDepth(distance(d, from.near, from.far), to.near, to.far);
}

/** GLSL for reencodeDepth; uniforms are vec2(near, far), far > 1e5 meaning infinite. */
export const REENCODE_DEPTH_GLSL = /* glsl */`
float belowDepthDistance( float d, vec2 range ) {
	if ( range.y > 1.0e5 ) return range.x / max( 1.0 - d, 1.0e-7 );
	return ( range.x * range.y ) / max( range.y - d * ( range.y - range.x ), 1.0e-7 );
}
float belowReencodeDepth( float d, vec2 fromRange, vec2 toRange ) {
	if ( d >= 1.0 ) return 1.0;
	float z = belowDepthDistance( d, fromRange );
	if ( toRange.y > 1.0e5 ) return 1.0 - toRange.x / z;
	return ( toRange.y * ( z - toRange.x ) ) / ( z * ( toRange.y - toRange.x ) );
}
`;

/** Uniform value for a range: Infinity is not a safe GLSL uniform. */
export function rangeUniform(range) {
  return [range.near, range.far < INFINITE_FAR ? range.far : 1e9];
}
