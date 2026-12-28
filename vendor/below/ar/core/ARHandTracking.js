/**
 * ARHandTracking - Hand tracking, gestures, and inertia
 */

import * as THREE from 'three';
import { HandGloves } from '../../utils/HandGloves.js';
import { isCollapsedHand } from '../../utils/handPose.js';

export class ARHandTracking extends HandGloves {
  constructor(renderer, options = {}) {
    super(renderer, options);

    // Interaction control
    this.interactionEnabled = true;

    // Gesture state
    this.dragging = false;
    this.scaling = false;
    this.rotating = false;
    this.dragStartPos = new THREE.Vector3();
    this.scaleStartDistance = 0;
    this.rotateStartAngle = 0;

    // Pinch intent delay
    this.pinchIntent = {
      hand1Start: 0,
      hand2Start: 0,
      // Whether each pinch began with the hand in view: null until judged.
      hand1InView: null,
      hand2InView: null,
      delay: 100
    };

    // Inertia
    this.inertiaActive = false;
    this.posVelocity = new THREE.Vector3();
    this.rotVelocity = 0;
    this.scaleVelocity = 0;

    // Damping: high position damping (100) = no inertia, medium rotation/scale (8) = smooth
    this.POSITION_DAMPING = 100;
    this.ROTATION_DAMPING = 8;
    this.SCALE_DAMPING = 8;
    this.MAX_ROT_VELOCITY = Math.PI;
    this.MAX_SCALE_VELOCITY = 0.5;
    // A model can be shrunk to 1:100 or 30 cm long, whichever is smaller, but
    // never under 10 cm.
    this.MIN_SCALE = 0.01;
    this.SMALL_LENGTH = 0.3;
    this.MIN_LENGTH = 0.1;
    this.MAX_SCALE = 1.0;
    this.VELOCITY_DEAD_ZONE = 0.001;

    // A drag moves the model exactly as far as the hand, unless the model is
    // out of reach: once its nearest side is past the threshold the movement is
    // amplified, up to MAX_DISTANCE_GAIN. Chosen when a hand takes hold and
    // kept until it lets go, so moving out and back returns to the start.
    this.dragGain = 1;
    this.DISTANCE_GAIN_THRESHOLD = 5.0;
    this.MAX_DISTANCE_GAIN = 3.0;
    this.MAX_DELTA_PER_FRAME = 0.5;
    this.MIN_TWO_HAND_DISTANCE = 0.04;
    // A hand outside this cone around the view direction counts as unseen.
    // Quest keeps reporting a hand, and even pinches, after it leaves the
    // cameras, with a stale pose; acting on that made a one-hand drag jump
    // into a two-hand scale and rotate. Quest 3's view is about 55 degrees
    // either side of centre; the margin allows for hands at the edge.
    this.VIEW_CONE_COS = Math.cos(THREE.MathUtils.degToRad(65));
    this.dragHand = null;
    this.tempVec3 = new THREE.Vector3();
    this.tempVec4 = new THREE.Vector3();
    this.MAX_ROT_DELTA_PER_FRAME = 0.35;

    this.VELOCITY_SMOOTHING = 0.3;

    this.tempVec1 = new THREE.Vector3();
    this.tempVec2 = new THREE.Vector3();
    this.worldUp = new THREE.Vector3(0, 1, 0);
    this.tempYawQuaternion = new THREE.Quaternion();

    // Two-hand rotate and scale act about a pivot that blends from the
    // model's centre, when the viewer can see all of it, to the point between
    // the hands, when the viewer stands inside it; there the spot being
    // reached for stays put. The blend runs over 1-1.6 times the model's
    // horizontal half-size, measured from the head to the model's centre.
    // The pivot is chosen once when the gesture starts and kept, as a world
    // point, through the gesture and its inertia, so it never drifts as the
    // model's size changes.
    // contentExtent is the model's largest horizontal size at scale 1, set by
    // ARManager once the content is centred; 0 means not known yet.
    this.contentExtent = 0;
    // The model's size at scale 1 on each axis, centred on the model group;
    // set with contentExtent, null until known.
    this.contentSize = null;
    this.PIVOT_BLEND_NEAR = 1.0;
    this.PIVOT_BLEND_FAR = 1.6;
    this.handPivot = new THREE.Vector3();
    this.pivot = new THREE.Vector3();
    this.tempHead = new THREE.Vector3();
    this.tempPivotOffset = new THREE.Vector3();

    this.onGestureStart = null;
    this.onGestureEnd = null;
  }

  init(scene) {
    this.hand1 = this.setupHand(scene, 0, 'hand1Start');
    this.hand2 = this.setupHand(scene, 1, 'hand2Start');
  }

  setupHand(scene, index, intentKey) {
    const hand = this.renderer.xr.getHand(index);
    hand.userData.pinch = false;
    hand.userData.handedness = null;

    hand.addEventListener('pinchstart', () => {
      if (!this.interactionEnabled) {
        hand.userData.pinch = false;
        this.pinchIntent[intentKey] = 0;
        return;
      }
      hand.userData.pinch = true;
      this.pinchIntent[intentKey] = performance.now();
      this.pinchIntent[intentKey.replace('Start', 'InView')] = null;
    });

    hand.addEventListener('pinchend', () => {
      hand.userData.pinch = false;
      this.onPinchEnd();
    });

    hand.addEventListener('connected', (event) => {
      const handedness = event.data?.handedness || null;
      hand.userData.handedness = handedness;
      hand.userData.pinch = false;
      this.pinchIntent[intentKey] = 0;
    });

    hand.addEventListener('disconnected', () => {
      hand.userData.handedness = null;
      hand.userData.pinch = false;
      this.pinchIntent[intentKey] = 0;
      this.onPinchEnd();
    });

    this.addGlove(hand);
    scene.add(hand);

    return hand;
  }

  update(deltaSeconds, modelGroup, camera) {
    if (!modelGroup) return;

    this.handleGestures(deltaSeconds, modelGroup, camera);

    if (this.inertiaActive && !this.dragging && !this.scaling && !this.rotating) {
      this.applyInertia(deltaSeconds, modelGroup);
    }
  }

  /**
   * True while the hand's index tip is tracked and in front of the viewer.
   * Without a camera there is nothing to judge against, so the hand counts.
   */
  isHandInView(hand, camera) {
    const tip = hand?.joints?.['index-finger-tip'];
    if (!tip || tip.visible === false) return false;
    if (isCollapsedHand(hand)) return false;
    if ((hand.userData.frozenFrames || 0) >= this.FROZEN_FRAMES) return false;
    if (!camera?.matrixWorld) return true;
    camera.getWorldPosition(this.tempVec3);
    tip.getWorldPosition(this.tempVec4).sub(this.tempVec3);
    const distance = this.tempVec4.length();
    if (distance < 1e-4) return false;
    camera.getWorldDirection(this.tempVec3);
    return this.tempVec4.dot(this.tempVec3) / distance >= this.VIEW_CONE_COS;
  }

  /**
   * A hand drives a gesture only if it stayed in view for the whole pinch
   * intent delay, and only while it is still in view. A pinch rejected once
   * stays rejected until the hand lets go.
   */
  isHandActive(hand, key, now, camera) {
    if (!hand.userData.pinch) return false;
    const inView = this.isHandInView(hand, camera);
    const viewKey = `${key}InView`;
    let verdict = this.pinchIntent[viewKey];
    if (verdict === null || verdict === undefined) {
      if (!inView) verdict = false;
      else if ((now - this.pinchIntent[`${key}Start`]) >= this.pinchIntent.delay) verdict = true;
      else verdict = null;
      this.pinchIntent[viewKey] = verdict;
    }
    return verdict === true && inView;
  }

  handleGestures(deltaSeconds, modelGroup, camera) {
    if (!this.interactionEnabled) return;
    if (!this.hand1 || !this.hand2) return;

    const tip1 = this.hand1.joints?.['index-finger-tip'];
    const tip2 = this.hand2.joints?.['index-finger-tip'];

    // syncHandVisibility counts frozen frames once per frame; count here
    // only when it was not called this frame.
    if (!this._freshnessTracked) {
      this.trackHandFreshness(this.hand1);
      this.trackHandFreshness(this.hand2);
    }
    this._freshnessTracked = false;

    const now = performance.now();
    const hand1Ready = !!tip1 && this.isHandActive(this.hand1, 'hand1', now, camera);
    const hand2Ready = !!tip2 && this.isHandActive(this.hand2, 'hand2', now, camera);

    if (!hand1Ready && !hand2Ready) {
      // Both hands released, or the only pinching hand left the view.
      if (this.dragging || this.scaling || this.rotating) this.endGesture();
      return;
    }

    if (hand1Ready !== hand2Ready) {
      const activeHand = hand1Ready ? this.hand1 : this.hand2;
      const indexTip = activeHand.joints['index-finger-tip'];

      // Re-seed whenever the dragging hand changes, not only when a drag
      // starts: otherwise the first frame on the new hand moves the model by
      // the distance between the two hands.
      if (!this.dragging || this.dragHand !== activeHand) {
        // Clear velocities when transitioning from two-hand gesture
        if (this.scaling || this.rotating) {
          this.rotVelocity = 0;
          this.scaleVelocity = 0;
        }
        const wasDragging = this.dragging;
        this.dragging = true;
        this.dragHand = activeHand;
        this.scaling = false;
        this.rotating = false;
        indexTip.getWorldPosition(this.dragStartPos);
        this.dragGain = this.chooseDragGain(modelGroup, camera);
        if (!wasDragging && this.onGestureStart) this.onGestureStart('drag');
      } else {
        indexTip.getWorldPosition(this.tempVec1);
        const delta = this.tempVec1.clone().sub(this.dragStartPos);

        if (delta.length() > this.MAX_DELTA_PER_FRAME) {
          delta.normalize().multiplyScalar(this.MAX_DELTA_PER_FRAME);
        }

        delta.multiplyScalar(this.dragGain);
        modelGroup.position.add(delta);

        if (deltaSeconds > 0) {
          const instantVelocity = delta.clone().divideScalar(deltaSeconds);
          this.posVelocity.lerp(instantVelocity, this.VELOCITY_SMOOTHING);
        }

        this.dragStartPos.copy(this.tempVec1);
      }
    }
    else if (hand1Ready && hand2Ready) {
      // XR input-source slots can swap after a headset sleep/reconnect. Always
      // form the rotation vector left -> right when handedness is available so
      // the same physical gesture cannot invert between sessions.
      const slotsReversed =
        this.hand1.userData.handedness === 'right' &&
        this.hand2.userData.handedness === 'left';
      const firstTip = slotsReversed ? tip2 : tip1;
      const secondTip = slotsReversed ? tip1 : tip2;
      firstTip.getWorldPosition(this.tempVec1);
      secondTip.getWorldPosition(this.tempVec2);

      const currentDistance = this.tempVec1.distanceTo(this.tempVec2);
      // Direction becomes numerically unstable as fingertips meet/cross.
      // Re-arm from the next separated sample instead of applying a scale or
      // half-turn spike to the model.
      if (currentDistance < this.MIN_TWO_HAND_DISTANCE) {
        this.dragging = false;
        this.scaling = false;
        this.rotating = false;
        this.rotVelocity = 0;
        this.scaleVelocity = 0;
        return;
      }

      if (!this.scaling && !this.rotating) {
        this.dragging = false;
        this.dragHand = null;
        this.scaling = true;
        this.rotating = true;

        this.scaleStartDistance = currentDistance;

        const dx = this.tempVec2.x - this.tempVec1.x;
        const dz = this.tempVec2.z - this.tempVec1.z;
        // Three.js positive Y rotation turns +X toward -Z. Express the hand
        // vector in that same yaw convention so the model follows the hands
        // exactly, like a grabbed object, rather than mirroring the gesture.
        this.rotateStartAngle = Math.atan2(-dz, dx);
        this.handPivot.addVectors(this.tempVec1, this.tempVec2).multiplyScalar(0.5);
        this.choosePivot(modelGroup, camera);

        if (this.onGestureStart) this.onGestureStart('two-hand');
      } else {
        // Logarithmic scaling: same hand movement doubles or halves scale at any level
        const distanceRatio = currentDistance / this.scaleStartDistance;

        const currentLogScale = Math.log(modelGroup.scale.x);
        const logScaleDelta = Math.log(distanceRatio);
        const newLogScale = currentLogScale + logScaleDelta;

        const newScale = this.limitScale(Math.exp(newLogScale), modelGroup.scale.x);
        const scaleRatio = newScale / modelGroup.scale.x;

        if (deltaSeconds > 0) {
          const instantLogVelocity = logScaleDelta / deltaSeconds;
          const targetVelocity = Math.max(-this.MAX_SCALE_VELOCITY, Math.min(this.MAX_SCALE_VELOCITY, instantLogVelocity));
          this.scaleVelocity = this.scaleVelocity * (1 - this.VELOCITY_SMOOTHING) + targetVelocity * this.VELOCITY_SMOOTHING;
        }

        this.scaleStartDistance = currentDistance;

        const dx = this.tempVec2.x - this.tempVec1.x;
        const dz = this.tempVec2.z - this.tempVec1.z;
        const currentAngle = Math.atan2(-dz, dx);

        let angleDelta = currentAngle - this.rotateStartAngle;
        if (angleDelta > Math.PI) angleDelta -= 2 * Math.PI;
        if (angleDelta < -Math.PI) angleDelta += 2 * Math.PI;
        angleDelta = Math.max(
          -this.MAX_ROT_DELTA_PER_FRAME,
          Math.min(this.MAX_ROT_DELTA_PER_FRAME, angleDelta)
        );

        this.applyAboutPivot(modelGroup, angleDelta, scaleRatio);

        if (deltaSeconds > 0) {
          const instantRotVelocity = angleDelta / deltaSeconds;
          const targetVelocity = Math.max(-this.MAX_ROT_VELOCITY, Math.min(this.MAX_ROT_VELOCITY, instantRotVelocity));
          this.rotVelocity = this.rotVelocity * (1 - this.VELOCITY_SMOOTHING) + targetVelocity * this.VELOCITY_SMOOTHING;
        }

        this.rotateStartAngle = currentAngle;
      }
    }
  }

  /**
   * Distance from the viewer's head to the nearest side of the model's
   * bounding box, as it is turned and scaled: 0 inside it, and 0 while the
   * model's size is unknown.
   */
  distanceToModel(modelGroup, camera) {
    if (!this.contentSize || !camera?.matrixWorld) return 0;
    const head = camera.getWorldPosition(this.tempHead);
    modelGroup.updateWorldMatrix(true, false);
    const nearest = modelGroup.worldToLocal(this.tempVec3.copy(head));
    const { x, y, z } = this.contentSize;
    nearest.set(
      THREE.MathUtils.clamp(nearest.x, -x / 2, x / 2),
      THREE.MathUtils.clamp(nearest.y, -y / 2, y / 2),
      THREE.MathUtils.clamp(nearest.z, -z / 2, z / 2)
    );
    return modelGroup.localToWorld(nearest).distanceTo(head);
  }

  chooseDragGain(modelGroup, camera) {
    const beyondReach = this.distanceToModel(modelGroup, camera) - this.DISTANCE_GAIN_THRESHOLD;
    return THREE.MathUtils.clamp(1 + beyondReach / 7.5, 1, this.MAX_DISTANCE_GAIN);
  }

  onPinchEnd() {
    if (!this.hand1.userData.pinch && !this.hand2.userData.pinch) {
      this.endGesture();
    } else if (!this.hand1.userData.pinch || !this.hand2.userData.pinch) {
      this.scaling = false;
      this.rotating = false;
      this.rotVelocity = 0;
      this.scaleVelocity = 0;
    }
  }

  endGesture() {
    const wasGesturing = this.dragging || this.scaling || this.rotating;
    this.dragHand = null;

    this.dragging = false;
    this.scaling = false;
    this.rotating = false;

    if (wasGesturing) {
      if (this.onGestureEnd) this.onGestureEnd();

      // Dead zone prevents drift from stationary release
      if (this.posVelocity.lengthSq() < this.VELOCITY_DEAD_ZONE) this.posVelocity.set(0, 0, 0);
      if (Math.abs(this.rotVelocity) < this.VELOCITY_DEAD_ZONE) this.rotVelocity = 0;
      if (Math.abs(this.scaleVelocity) < this.VELOCITY_DEAD_ZONE) this.scaleVelocity = 0;

      if (this.posVelocity.lengthSq() > 0 || Math.abs(this.rotVelocity) > 0 || Math.abs(this.scaleVelocity) > 0) {
        this.inertiaActive = true;
      }
    }
  }

  applyInertia(deltaSeconds, modelGroup) {
    const posDecay = Math.exp(-this.POSITION_DAMPING * deltaSeconds);
    const rotDecay = Math.exp(-this.ROTATION_DAMPING * deltaSeconds);
    const scaleDecay = Math.exp(-this.SCALE_DAMPING * deltaSeconds);

    this.posVelocity.multiplyScalar(posDecay);
    this.rotVelocity *= rotDecay;
    this.scaleVelocity *= scaleDecay;

    modelGroup.position.addScaledVector(this.posVelocity, deltaSeconds);

    // Apply scale velocity in log-space
    const currentLogScale = Math.log(modelGroup.scale.x);
    const newLogScale = currentLogScale + this.scaleVelocity * deltaSeconds;
    const newScale = this.limitScale(Math.exp(newLogScale), modelGroup.scale.x);
    this.applyAboutPivot(modelGroup, this.rotVelocity * deltaSeconds, newScale / modelGroup.scale.x);

    if (this.posVelocity.lengthSq() < this.VELOCITY_DEAD_ZONE) this.posVelocity.set(0, 0, 0);
    if (Math.abs(this.rotVelocity) < this.VELOCITY_DEAD_ZONE) this.rotVelocity = 0;
    if (Math.abs(this.scaleVelocity) < this.VELOCITY_DEAD_ZONE) this.scaleVelocity = 0;

    if (this.posVelocity.lengthSq() === 0 && this.rotVelocity === 0 && this.scaleVelocity === 0) {
      this.inertiaActive = false;
    }
  }

  /** The smallest scale for this model. Its size may not be known yet (0). */
  minScale() {
    const extent = this.contentExtent;
    if (!(extent > 0)) return this.MIN_SCALE;
    const smallest = Math.max(this.MIN_LENGTH, Math.min(this.SMALL_LENGTH, this.MIN_SCALE * extent));
    return Math.min(this.MAX_SCALE, smallest / extent);
  }

  /**
   * Keep a scale within limits. A model already smaller than the limit, such
   * as one placed before its size was known, may grow but doesn't jump.
   */
  limitScale(scale, current) {
    return Math.max(Math.min(this.minScale(), current), Math.min(this.MAX_SCALE, scale));
  }

  /**
   * How far the pivot has moved from the model's centre toward the hands:
   * 1 with the head inside the model's horizontal footprint, 0 once it is
   * PIVOT_BLEND_FAR half-sizes away, and 0 while the model's size is unknown.
   */
  handPivotWeight(modelGroup, camera) {
    const halfSize = 0.5 * this.contentExtent * Math.abs(modelGroup.scale.x);
    if (!(halfSize > 0) || !camera?.matrixWorld) return 0;
    camera.getWorldPosition(this.tempHead);
    const distance = Math.hypot(
      this.tempHead.x - modelGroup.position.x,
      this.tempHead.z - modelGroup.position.z
    );
    return 1 - THREE.MathUtils.smoothstep(
      distance / halfSize,
      this.PIVOT_BLEND_NEAR,
      this.PIVOT_BLEND_FAR
    );
  }

  /**
   * Fix the gesture's pivot: lerp(model centre, handPivot, handPivotWeight),
   * as a world point. Called once as a two-hand gesture starts.
   */
  choosePivot(modelGroup, camera) {
    const weight = this.handPivotWeight(modelGroup, camera);
    this.pivot.copy(modelGroup.position).lerp(this.handPivot, weight);
  }

  /**
   * Turn the model group by angleDelta about world up and scale it by
   * scaleRatio, both about the gesture's pivot (see choosePivot).
   */
  applyAboutPivot(modelGroup, angleDelta, scaleRatio) {
    const ratio = Number.isFinite(scaleRatio) && scaleRatio > 0 ? scaleRatio : 1;
    if (ratio !== 1) modelGroup.scale.multiplyScalar(ratio);
    this.applyWorldYaw(modelGroup, angleDelta, this.pivot, ratio);
  }

  /**
   * Turn the model group about world up. With a pivot, its position also
   * moves as p' = pivot + yaw * (scaleRatio * (p - pivot)), so the pivot stays
   * where it is in the world; the caller applies scaleRatio to the scale.
   */
  applyWorldYaw(modelGroup, angleDelta, pivot = null, scaleRatio = 1) {
    if (!modelGroup?.quaternion) return;
    const turn = Number.isFinite(angleDelta) ? angleDelta : 0;
    if (turn === 0 && (!pivot || scaleRatio === 1)) return;
    // Mutating Euler rotation.y can reverse direction once the model crosses
    // the XYZ Euler branch near +/-90 degrees, so apply a quaternion.
    this.tempYawQuaternion.setFromAxisAngle(this.worldUp, turn);
    // Premultiply applies the delta in the model group's parent/world basis,
    // independent of the current Euler representation.
    if (turn !== 0) modelGroup.quaternion.premultiply(this.tempYawQuaternion).normalize();
    if (pivot) {
      const offset = this.tempPivotOffset
        .subVectors(modelGroup.position, pivot)
        .multiplyScalar(scaleRatio)
        .applyQuaternion(this.tempYawQuaternion);
      modelGroup.position.copy(pivot).add(offset);
    }
  }

  stop() {
    this.dragging = false;
    this.dragHand = null;
    this.scaling = false;
    this.rotating = false;
    this.inertiaActive = false;
    this.posVelocity.set(0, 0, 0);
    this.rotVelocity = 0;
    this.scaleVelocity = 0;
    if (this.hand1) this.hand1.userData.pinch = false;
    if (this.hand2) this.hand2.userData.pinch = false;
    this.pinchIntent.hand1Start = 0;
    this.pinchIntent.hand2Start = 0;
    this.pinchIntent.hand1InView = null;
    this.pinchIntent.hand2InView = null;
  }

  /**
   * Enable or disable hand gesture interactions.
   * When disabled, all gestures are silently ignored (useful for remote scenarios).
   * @param {boolean} enabled - true to allow interactions, false to block them
   */
  setInteractionEnabled(enabled) {
    if (this.interactionEnabled !== enabled) {
      this.stop();
    }
    this.interactionEnabled = enabled;
    if (!enabled) {
      // Stop any active gestures when disabling
      this.stop();
    }
  }

  dispose() {
    if (this.hand1) {
      this.hand1.clear();
    }
    if (this.hand2) {
      this.hand2.clear();
    }

    this.stop();
  }
}
