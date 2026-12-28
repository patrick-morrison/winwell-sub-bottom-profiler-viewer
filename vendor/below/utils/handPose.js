/**
 * Quest reports a hand it has lost track of as a full pose with every joint at
 * one point (the reference space origin, radius 0), not as a missing pose.
 * three.js then marks every joint visible, and the thumb and index tips touch,
 * so the lost hand looks tracked and pinching. A real hand spans far more
 * than this from wrist to middle fingertip, even in a tight fist. Only the
 * span is tested: a radius of 0 might be what another runtime reports for a
 * tracked hand.
 */
export const MIN_HAND_SPAN = 0.02;

/**
 * Whether a wrist and middle fingertip position describe a collapsed,
 * untracked hand: either missing, or closer together than MIN_HAND_SPAN.
 * @param {{x:number,y:number,z:number}|null} wrist
 * @param {{x:number,y:number,z:number}|null} middleTip
 * @returns {boolean}
 */
export function isCollapsedHandPose(wrist, middleTip) {
  if (!wrist || !middleTip) return true;
  const dx = wrist.x - middleTip.x;
  const dy = wrist.y - middleTip.y;
  const dz = wrist.z - middleTip.z;
  return dx * dx + dy * dy + dz * dz < MIN_HAND_SPAN * MIN_HAND_SPAN;
}

/**
 * isCollapsedHandPose for a three.js XR hand group (renderer.xr.getHand()).
 * @param {{joints?: Object}} hand
 * @returns {boolean}
 */
export function isCollapsedHand(hand) {
  const wrist = hand?.joints?.wrist;
  const tip = hand?.joints?.['middle-finger-tip'];
  // three.js makes joint objects on the first pose; without them there is
  // nothing to judge, and the callers' own missing-joint checks apply.
  if (!wrist || !tip || wrist.visible === false || tip.visible === false) return false;
  return isCollapsedHandPose(wrist.position, tip.position);
}
