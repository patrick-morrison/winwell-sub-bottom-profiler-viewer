/**
 * ARManager - AR session coordination and lifecycle management
 */

import * as THREE from 'three';
import { ARCore } from '../ar/core/ARCore.js';
import { ARHandTracking } from '../ar/core/ARHandTracking.js';
import { ARSoftOcclusion } from '../ar/core/ARSoftOcclusion.js';
import { ARHandOcclusionMask } from '../ar/core/ARHandOcclusionMask.js';
import { ARNearPlane } from '../ar/core/ARNearPlane.js';
import { findTilesGroup } from '../utils/tilesetContentAnchor.js';
import { EventSystem } from '../utils/EventSystem.js';

const _meshBox = new THREE.Box3();
const _meshToSpace = new THREE.Matrix4();

/** Bounding box of an object's meshes, in the space toSpace maps world into. */
function boxInSpace(object, toSpace) {
  const box = new THREE.Box3();
  object.updateWorldMatrix(true, true);
  object.traverse((child) => {
    const geometry = child.geometry;
    if (!geometry?.attributes?.position) return;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    _meshToSpace.multiplyMatrices(toSpace, child.matrixWorld);
    box.union(_meshBox.copy(geometry.boundingBox).applyMatrix4(_meshToSpace));
  });
  return box;
}

export class ARManager extends EventSystem {
  constructor(renderer, camera, scene, config = {}, container = null, options = {}) {
    super();

    this.renderer = renderer;
    this.camera = camera;
    this.scene = scene;
    this.config = {
      enableHandTracking: true,
      enableWorldCube: true,
      defaultScale: 0.05,
      worldCubeSize: 1000.0,
      worldCubeOpacity: 0.1,
      // Meta recommends 72 Hz for passthrough on Quest 3: each frame gets
      // 25% more GPU time than at 90 Hz. null keeps the browser default.
      targetFrameRate: 72,
      // Fixed foveation for AR, 0..1, separate from VR's. Quest 3 at 72 Hz
      // holds frame rate with none (0), and higher levels show blocky edges
      // around a small model. null keeps the renderer's current setting.
      foveation: 0,
      // Hide the model behind real objects (WebXR depth sensing, Quest 3).
      occlusion: false,
      // 'hard' uses three.js's depth-buffer occluder: crisp, and it looked
      // best on Quest 3. 'soft' fades only real depth edges into passthrough.
      occlusionMode: 'hard',
      // Request depth in every AR session, even with occlusion off, so
      // setOcclusion() applies at once instead of from the next session.
      liveOcclusion: false,
      // Extra WebXR features to ask for; the browser ignores unsupported ones.
      optionalFeatures: [],
      ...config
    };
    this.container = container;
    this.options = options;

    this.arCore = new ARCore(renderer, camera, scene, container);
    this.arCore.targetFrameRate = this.config.targetFrameRate;
    this.arCore.occlusion = this.config.occlusion === true;
    this.arCore.liveOcclusion = this.config.liveOcclusion === true;
    this.arCore.extraOptionalFeatures = this.config.optionalFeatures || [];
    this.arCore.configureRecovery(this.config);
    this.softOcclusion = new ARSoftOcclusion(renderer);
    this.handOcclusionMask = new ARHandOcclusionMask(renderer);
    this.nearPlane = new ARNearPlane();
    this.syncSoftOcclusion();
    this._foveationBeforeAR = null;
    this.handTracking = this.config.enableHandTracking ? new ARHandTracking(renderer, options) : null;

    this.modelGroup = new THREE.Group();
    this.modelGroup.name = 'AR Model Group';
    this.scene.add(this.modelGroup);
    // Sits between the placed group and the model so the model's content,
    // not its origin, lands on the anchor. A tileset's origin is the centre of
    // its root bounding volume, which need not be near the content (Metashape
    // writes a padded cube). The model's own coordinates are left alone, so
    // annotations and saved views are unaffected.
    this.contentOffset = new THREE.Group();
    this.contentOffset.name = 'AR Model Content Offset';
    this.modelGroup.add(this.contentOffset);
    this._contentCentred = false;
    // The model's largest horizontal size at scale 1; 0 until it is known.
    this.contentExtent = 0;
    this.currentModel = null;
    this.pendingModel = null;
    this.pendingModelConfig = null;
    this.currentModelScale = this.config.defaultScale;

    this.worldCube = null;
    if (this.config.enableWorldCube) {
      this.createWorldCube();
    }

    this.isARPresenting = false;
    this.previousGestureType = null;

    this.init();
  }

  setCamera(camera) {
    this.camera = camera;
    this.arCore.camera = camera;
  }

  init() {
    this.arCore.init();

    if (this.handTracking) {
      this.handTracking.init(this.scene);

      this.handTracking.onGestureStart = (type) => {
        if (this.previousGestureType !== type) {
          this.emit('gesture-start', type);
          this.previousGestureType = type;
        }
      };

      this.handTracking.onGestureEnd = () => {
        if (this.previousGestureType) {
          this.emit('gesture-end', this.previousGestureType);
          this.previousGestureType = null;
        }
      };
    }

    this.setupSessionLifecycle();
  }

  setupSessionLifecycle() {
    this.arCore.onSessionStart = () => {
      this.isARPresenting = true;
      const session = this.renderer.xr.getSession?.();
      // Passthrough sessions only: an opaque (VR) session keeps its own near plane.
      if (session && session.environmentBlendMode !== 'opaque') this.nearPlane.attach(session);
      this.applyARFoveation();
      this.activateModel();

      if (this.worldCube) {
        this.worldCube.visible = this.shouldShowWorldCube();
      }

      this.emit('session-start');
    };

    this.arCore.onSessionEnd = () => {
      this.isARPresenting = false;
      this.nearPlane.detach();
      this.restoreFoveation();

      if (this.worldCube) {
        this.worldCube.visible = false;
      }

      if (this.handTracking) {
        this.handTracking.stop();
        this.handTracking.hideGloves();
      }

      this.emit('session-end');
    };

    this.arCore.onSessionPause = () => {
      // Headset sleep can leave WebXR hand pinch flags latched. Clear them
      // immediately so the same session can safely resume.
      this.handTracking?.stop();
      this.previousGestureType = null;
      this.emit('session-pause');
    };

    this.arCore.onSessionResume = (session) => {
      this.isARPresenting = true;
      this.handTracking?.stop();
      this.previousGestureType = null;
      this.modelGroup.visible = true;
      if (this.worldCube) this.worldCube.visible = this.shouldShowWorldCube();

      // Leave the live XR compositor and animation loop untouched. Quest
      // resumes the same session itself; resetting WebGL state here can make
      // an alpha-blended AR layer opaque black.
      this.emit('session-resume', session);
    };
  }

  prepareModel(model, modelConfig = null) {
    if (this.handTracking) {
      this.handTracking.stop();
    }

    this.pendingModel = model;
    this.pendingModelConfig = modelConfig;

    if (model) {
      const modelScale = modelConfig?.defaultScale || model.userData?.defaultScale || this.config.defaultScale;
      this.currentModelScale = modelScale;

      if (this.isARPresenting) {
        this.activateModel();
      }
    } else {
      if (this.isARPresenting) {
        this.activateModel();
      }
    }
  }

  activateModel() {
    if (this.currentModel &&
        this.currentModel === this.pendingModel &&
        this.currentModel.parent === this.contentOffset) {
      this.modelGroup.visible = true;
      return;
    }

    if (this.currentModel) {
      this.contentOffset.remove(this.currentModel);
      for (const child of [...this.modelGroup.children]) {
        if (child !== this.contentOffset) this.modelGroup.remove(child);
      }
      for (const child of [...this.contentOffset.children]) this.contentOffset.remove(child);
    }

    this.currentModel = this.pendingModel;
    this.contentOffset.position.set(0, 0, 0);
    this._contentCentred = false;
    this.contentExtent = 0;
    if (this.handTracking) {
      this.handTracking.contentExtent = 0;
      this.handTracking.contentSize = null;
    }
    if (this.currentModel) {
      this.contentOffset.add(this.currentModel);
      this.centreContent();
      this.modelGroup.position.set(0, 0, 0);
      this.modelGroup.rotation.set(0, 0, 0);
      this.modelGroup.scale.setScalar(this.currentModelScale);
    }
  }

  setTargetModel(model, modelConfig = null) {
    this.prepareModel(model, modelConfig);
  }

  update(deltaTime) {
    if (!this.isActive()) return;
    this.handTracking?.syncHandVisibility();
    // three.js creates its occluder when depth first arrives, visible; keep it
    // in step with the setting, then let the hands and soft mode adjust it.
    this.arCore.applyOcclusionVisibility();
    if (!this._contentCentred) this.centreContent();
    const depthRanges = this.nearPlane.ranges();
    this.softOcclusion?.update(this.modelGroup, depthRanges);
    this.handOcclusionMask?.update([this.handTracking?.hand1, this.handTracking?.hand2], this.camera, depthRanges);
    if (!this.currentModel) return;

    if (this.handTracking) {
      this.handTracking.update(deltaTime / 1000, this.modelGroup, this.camera);
    }
  }

  /**
   * Once the model has geometry (a streamed tileset may not yet), move it so
   * the centre of its content sits at the placed group's origin. For a
   * tileset that is the box TilesetLoader records from its coarsest tiles.
   */
  centreContent() {
    if (!this.currentModel || this._contentCentred) return;
    this.modelGroup.updateMatrixWorld(true);
    // A tileset centres on its coarsest content, which every device has the
    // same, not on whatever tiles this one happens to have loaded: headsets
    // sharing a room must put the model in the same place.
    // Measured in the placed group's own space, so its size is at scale 1
    // and unaffected by how the group is turned.
    const toGroup = new THREE.Matrix4().copy(this.modelGroup.matrixWorld).invert();
    const tilesGroup = findTilesGroup(this.currentModel);
    let box;
    if (tilesGroup) {
      const anchor = tilesGroup.userData.belowContentBox;
      if (!anchor) return;
      box = new THREE.Box3().copy(anchor).applyMatrix4(toGroup.multiply(tilesGroup.matrixWorld));
    } else {
      box = boxInSpace(this.currentModel, toGroup);
    }
    if (box.isEmpty() || !Number.isFinite(box.min.x) || !Number.isFinite(box.max.x)) return;
    this.contentOffset.position.sub(box.getCenter(new THREE.Vector3()));
    this.contentOffset.updateMatrixWorld(true);
    const size = box.getSize(new THREE.Vector3());
    this.contentExtent = Math.max(size.x, size.z);
    if (this.handTracking) {
      this.handTracking.contentExtent = this.contentExtent;
      this.handTracking.contentSize = size;
    }
    this._contentCentred = true;
  }

  // A fully transparent cube still costs a full-screen blended draw per eye.
  shouldShowWorldCube() {
    return Number(this.worldCube?.material?.opacity ?? this.config.worldCubeOpacity) > 0;
  }

  createWorldCube() {
    const size = this.config.worldCubeSize;
    const geometry = new THREE.BoxGeometry(size, size, size);
    // The cube dims the passthrough behind everything. Real-world depth
    // (occlusion) is always nearer than its walls, so it must not depth-test:
    // it draws first, in the opaque pass, and the model and hands draw over
    // it. CustomBlending keeps the same alpha blend outside the transparent
    // pass (three.js drops NormalBlending there).
    const material = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      opacity: this.config.worldCubeOpacity,
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false
    });

    this.worldCube = new THREE.Mesh(geometry, material);
    this.worldCube.name = 'AR World Cube';
    this.worldCube.renderOrder = -1000;
    this.worldCube.frustumCulled = false;
    this.worldCube.visible = false;
    this.scene.add(this.worldCube);
  }

  setWorldCubeOpacity(opacity) {
    if (this.worldCube) {
      this.worldCube.material.opacity = Math.max(0, Math.min(1, opacity));
    }
  }

  setModelScale(scale) {
    if (this.modelGroup) {
      const smallest = this.handTracking?.minScale() ?? 0.01;
      this.modelGroup.scale.setScalar(Math.max(smallest, Math.min(1.0, scale)));
    }
  }

  setModelOpacity(opacity) {
    if (this.currentModel) {
      this.currentModel.traverse((child) => {
        if (child.isMesh && child.material) {
          child.material.transparent = true;
          child.material.opacity = Math.max(0, Math.min(1, opacity));
        }
      });
    }
  }

  getModelTransform() {
    return {
      position: {
        x: this.modelGroup.position.x,
        y: this.modelGroup.position.y,
        z: this.modelGroup.position.z
      },
      rotation: {
        x: this.modelGroup.rotation.x,
        y: this.modelGroup.rotation.y,
        z: this.modelGroup.rotation.z
      },
      scale: {
        x: this.modelGroup.scale.x,
        y: this.modelGroup.scale.y,
        z: this.modelGroup.scale.z
      }
    };
  }

  setModelTransform(transform) {
    if (transform.position) {
      this.modelGroup.position.set(transform.position.x, transform.position.y, transform.position.z);
    }
    if (transform.rotation) {
      this.modelGroup.rotation.set(transform.rotation.x, transform.rotation.y, transform.rotation.z);
    }
    if (transform.scale) {
      this.modelGroup.scale.set(transform.scale.x, transform.scale.y, transform.scale.z);
    }
  }

  isActive() {
    return this.isARPresenting;
  }

  applyARFoveation() {
    const xr = this.renderer.xr;
    const level = this.config.foveation;
    if (typeof level !== 'number' || !xr?.setFoveation) return;
    this._foveationBeforeAR ??= xr.getFoveation?.() ?? null;
    xr.setFoveation(Math.min(1, Math.max(0, level)));
  }

  // The renderer is shared with VR; put its foveation back after AR.
  restoreFoveation() {
    if (this._foveationBeforeAR === null) return;
    this.renderer.xr?.setFoveation?.(this._foveationBeforeAR);
    this._foveationBeforeAR = null;
  }

  getARStatus() {
    return this.arCore.getARStatus();
  }

  /**
   * Hide the model behind real-world objects using headset depth.
   * @param {boolean} enabled
   * @returns {boolean} true if it took effect in the running session; false
   *   means it applies from the next AR session (or the device has no depth)
   */
  setOcclusion(enabled) {
    this.config.occlusion = enabled === true;
    const applied = this.arCore.setOcclusion(this.config.occlusion);
    this.syncSoftOcclusion();
    this.emit('occlusion-change', { enabled: this.config.occlusion, mode: this.config.occlusionMode, applied });
    return applied;
  }

  /**
   * Switch between 'soft' (edges fade into passthrough) and 'hard' (three.js
   * depth-buffer occluder). Applies live.
   * @param {'soft'|'hard'} mode
   */
  setOcclusionMode(mode) {
    this.config.occlusionMode = mode === 'soft' ? 'soft' : 'hard';
    this.syncSoftOcclusion();
    this.arCore.applyOcclusionVisibility();
    this.emit('occlusion-change', { enabled: this.config.occlusion, mode: this.config.occlusionMode, applied: true });
  }

  syncSoftOcclusion() {
    this.softOcclusion?.setEnabled(this.config.occlusion === true && this.config.occlusionMode === 'soft');
  }

  getOcclusion() {
    return {
      enabled: this.arCore.occlusion,
      mode: this.config.occlusionMode,
      available: this.arCore.isOcclusionAvailable()
    };
  }

  dispose() {
    if (this.arCore) {
      this.arCore.dispose();
    }

    this.softOcclusion?.dispose();
    this.softOcclusion = null;
    this.handOcclusionMask?.dispose();
    this.handOcclusionMask = null;

    if (this.handTracking) {
      this.handTracking.dispose();
    }

    if (this.worldCube) {
      this.scene.remove(this.worldCube);
      this.worldCube.geometry.dispose();
      this.worldCube.material.dispose();
    }

    if (this.modelGroup) {
      this.scene.remove(this.modelGroup);
    }

    this.isARPresenting = false;
    this.currentModel = null;
  }
}
