/**
 * HandGloves - the glove drawn on each tracked hand, in AR and VR
 */

import * as THREE from 'three';
import { XRHandModelFactory } from 'three/examples/jsm/webxr/XRHandModelFactory.js';
import { joinAssetPath, resolveAssetPaths } from './AssetPathUtils.js';
import { isCollapsedHand } from './handPose.js';

// A glow is flat, so with no other light a glove is a cut-out. Dimming it
// where the surface turns away from the eye keeps the fingers distinct.
function shapeGlow(shader) {
  shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>',
    '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= mix(0.15, 1.0, pow(saturate(normal.z), 1.5));');
}

export class HandGloves {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {Object} [options] - asset paths, handColor, handOpacity
   * @param {string} [gloveKey] - where each hand's userData keeps this glove.
   *   AR and VR in one viewer share the renderer's hands, so each has its own.
   */
  constructor(renderer, options = {}, gloveKey = 'handModel') {
    this.renderer = renderer;
    this.gloveKey = gloveKey;
    this.assetPaths = resolveAssetPaths(options);
    this.handColor = options.handColor ?? 0xffffff;
    this.handOpacity = options.handOpacity ?? 0.5;
    this.gloveCastsShadow = true;
    this.gloveGlow = 0; // 0-1 of its own colour, lit or not
    this.handModelFactory = new XRHandModelFactory(
      null,
      (object) => this.onHandModelLoaded(object)
    );
    this.handModelFactory.setPath(joinAssetPath(this.assetPaths.webxrInputProfilesPath, 'generic-hand/'));

    this.hand1 = null;
    this.hand2 = null;

    // A tracked hand's pose never repeats exactly from frame to frame; one the
    // runtime has stopped tracking can be held bit-for-bit. Six frames is
    // under the pinch intent delay at 72-120 Hz, so a pinch that fires as a
    // hand drops out of tracking is rejected before it can act.
    this.FROZEN_FRAMES = 6;
  }

  /** Give a hand its glove, hidden until syncHandVisibility() finds it live. */
  addGlove(hand) {
    let glove = null;
    // Listens before three.js does, so a glove left over from the other hand
    // is dropped before three.js decides whether it needs to load one.
    hand.addEventListener('connected', (event) => {
      this.prepareHandModelForHandedness(glove, event.data?.handedness || null);
    });
    glove = this.handModelFactory.createHandModel(hand, 'mesh');
    glove.visible = false;
    hand.userData[this.gloveKey] = glove;
    hand.add(glove);
    return glove;
  }

  gloveOf(hand) {
    return hand?.userData?.[this.gloveKey];
  }

  getLoadedHandedness(object) {
    if (object?.getObjectByName?.('l_handMeshNode')) return 'left';
    if (object?.getObjectByName?.('r_handMeshNode')) return 'right';
    return null;
  }

  prepareHandModelForHandedness(handModel, handedness) {
    if (!handModel || !handedness) return;
    const loadedHandedness = handModel.userData.loadedHandedness ||
      handModel.xrInputSource?.handedness ||
      null;

    handModel.userData.expectedHandedness = handedness;
    if (!loadedHandedness || loadedHandedness === handedness) return;

    // Three.js intentionally retains XRHandModel.motionController after an
    // input-source disconnect. Quest can reuse the same XR slot for the other
    // physical hand after sleep, leaving (for example) a left-hand mesh driven
    // by right-hand joints. Rebuild only on that handedness mismatch.
    for (const child of [...handModel.children]) {
      this.disposeHandObject(child);
      handModel.remove(child);
    }
    handModel.motionController = null;
    handModel.xrInputSource = null;
    handModel.userData.loadedHandedness = null;
  }

  onHandModelLoaded(object) {
    const handModel = object?.parent;
    // A load that finished after its hand disconnected (or was replaced) is
    // still added by three.js; nothing drives it, so it would sit at the
    // origin in its bind pose next to the working glove. three.js records the
    // new motion controller only after a cached load returns, so check once
    // this event has finished.
    if (handModel) Promise.resolve().then(() => this.pruneStaleHandMeshes(handModel));
    const loadedHandedness = this.getLoadedHandedness(object);
    const expectedHandedness = handModel?.userData?.expectedHandedness ||
      handModel?.xrInputSource?.handedness ||
      null;

    // An old asynchronous GLB load can complete after a slot has changed
    // handedness. Never let that stale mesh coexist with the replacement.
    if (loadedHandedness && expectedHandedness && loadedHandedness !== expectedHandedness) {
      handModel.remove(object);
      this.disposeHandObject(object);
      return;
    }

    if (handModel) handModel.userData.loadedHandedness = loadedHandedness;
    this.styleHandModel(object, this.handColor, this.handOpacity);
  }

  /**
   * Keep only the mesh driven by the glove's current motion controller. Any
   * other child came from a superseded load.
   * @param {THREE.Object3D} handModel - an XRHandModel
   */
  pruneStaleHandMeshes(handModel) {
    const bone = handModel.motionController?.bones?.find(Boolean) || null;
    for (const child of [...handModel.children]) {
      let owns = false;
      for (let node = bone; node && node !== handModel; node = node.parent) {
        if (node === child) { owns = true; break; }
      }
      if (!owns) {
        handModel.remove(child);
        this.disposeHandObject(child);
      }
    }
  }

  disposeHandObject(object) {
    object?.traverse?.((child) => {
      child.geometry?.dispose?.();
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) material?.dispose?.();
      child.skeleton?.dispose?.();
    });
  }

  styleHandModel(handModel, color, opacity) {
    handModel.traverse((child) => {
      if (child.isMesh) {
        // Hands cast shadows onto the model. ShadowUpdateScheduler caches the
        // model's static shadow and redraws only the hand each frame, so this
        // stays cheap. They don't receive: a translucent hand shadowing itself
        // shows blocky patches on Quest.
        child.castShadow = this.gloveCastsShadow;
        child.receiveShadow = false;
        child.material?.dispose?.();
        child.material = new THREE.MeshStandardMaterial({
          color: color,
          roughness: 0.8,
          metalness: 0.2,
          emissive: color,
          emissiveIntensity: this.gloveGlow,
          transparent: opacity < 1,
          opacity: opacity,
          depthWrite: true,
          side: THREE.FrontSide
        });
        if (this.gloveGlow > 0) child.material.onBeforeCompile = shapeGlow;
      }
    });
  }

  /**
   * Show each glove, and so its occlusion mask, only on a frame when it is a
   * live hand. three.js shows the hand group whenever the input source has a
   * hand, even before any joint is tracked, and a bone whose joint has not
   * been posed stays in its bind pose at the origin. Quest also holds a lost
   * hand's last pose for a while, leaving a glove hanging where the hand was.
   * Call once per frame, before gestures.
   */
  syncHandVisibility() {
    for (const hand of [this.hand1, this.hand2]) {
      if (!hand) continue;
      this.trackHandFreshness(hand);
      const model = this.gloveOf(hand);
      if (!model) continue;
      if (model.children.length > 1) this.pruneStaleHandMeshes(model);
      model.visible = this.isHandLive(hand, model);
    }
    this._freshnessTracked = true;
  }

  /**
   * True when the glove's mesh has loaded (a mesh for the other hand is
   * dropped on connect), every joint the mesh binds to is tracked this frame,
   * and the pose is not one the runtime is holding after losing the hand.
   */
  isHandLive(hand, model = this.gloveOf(hand)) {
    const bones = model?.motionController?.bones;
    if (!bones?.some(Boolean)) return false;
    if (isCollapsedHand(hand)) return false;
    for (const bone of bones) {
      if (!bone?.jointName) continue;
      if (hand.joints?.[bone.jointName]?.visible !== true) return false;
    }
    return (hand.userData?.frozenFrames || 0) < this.FROZEN_FRAMES;
  }

  /** Count the frames for which the hand's index tip pose has not changed. */
  trackHandFreshness(hand) {
    const tip = hand?.joints?.['index-finger-tip'];
    if (!tip) return;
    const pose = tip.matrix.elements;
    const last = hand.userData.lastTipPose ||= new Float64Array(16).fill(NaN);
    let same = true;
    for (let i = 0; i < 16; i++) {
      if (pose[i] !== last[i]) {
        same = false;
        last[i] = pose[i];
      }
    }
    hand.userData.frozenFrames = same ? (hand.userData.frozenFrames || 0) + 1 : 0;
  }

  /** Hide both gloves, once their session is over. */
  hideGloves() {
    for (const hand of [this.hand1, this.hand2]) {
      const glove = this.gloveOf(hand);
      if (glove) glove.visible = false;
    }
  }
}
