/**
 * ARCore - AR Session management, device detection, and WebXR setup
 *
 * Handles core AR functionality including session management,
 * device detection, and WebXR AR initialization with passthrough.
 */

import { offerXRSession, releaseXROffer } from '../../utils/xrOffer.js';

export class ARCore {
  constructor(renderer, camera, scene, container = null) {
    this.renderer = renderer;
    this.camera = camera;
    this.scene = scene;
    this.container = container || document.body;

    // AR support status
    this.isARSupported = false;
    this.isARPresenting = false;

    // Device detection
    this.isQuest2 = false;
    this.isQuest3 = false;

    // AR button reference
    this.arButton = null;

    // DOM observer for cleanup
    this.buttonObserver = null;

    // Callbacks
    this.onSessionStart = null;
    this.onSessionEnd = null;
    this.onSessionPause = null;
    this.onSessionResume = null;
    this.activeSession = null;
    this.sessionVisibilityHandler = null;
    this.sessionInit = null;
    this.sessionRequestPromise = null;
    this.sessionRequestGeneration = 0;
    this.sessionRequestTimeoutId = null;
    this.sessionVisibilityState = 'none';
    this.sessionHiddenAt = 0;
    this.sessionResumedAt = 0;
    this.lastHiddenDurationMs = 0;
    this.failedResumeRecoveryTimer = null;
    this.longHiddenRecoveryTimer = null;
    this.targetFrameRate = null;
    // Real-world occlusion via WebXR depth sensing. Off by default: the
    // headset's depth stream costs GPU time, so it is only requested when on.
    this.occlusion = false;
    // Request depth even with occlusion off, so it can be switched on live.
    this.liveOcclusion = false;
    // Extra WebXR features the page asks for (`ar.settings.optionalFeatures`).
    this.extraOptionalFeatures = [];
    this.sessionFrameHeartbeatId = null;
    this.sessionFrameWatchInterval = null;
    this.sessionFrameValidationTimer = null;
    this.lastSessionFrameAt = 0;
    this.sessionOfferPromise = null;
    this.recoverySuggested = false;
    this.endingFailedResume = false;
    this.failedResumeWindowMs = 2500;
    this.failedResumeMinHiddenMs = 1000;
    this.failedResumeValidationMs = 500;
    // How long a session may stay hidden (headset off, system menu) or stop
    // drawing frames before it is ended so the AR button can start a fresh
    // one. 0 keeps the session however long it lasts. See configureRecovery().
    this.longHiddenRecoveryMs = 12000;
    this.frameStallRecoveryMs = 12000;
    this.endFailedResumes = true;
    this.frameStallValidationMs = 1000;
    this.frameStallPollMs = 1000;
    this.sessionRequestTimeoutMs = 12000;
    this.isDisposed = false;
  }

  /**
   * Tune when a stalled AR session is ended (`ar.settings` in the viewer config).
   *
   * - `hiddenSessionTimeoutMs`: end a session that stays hidden this long with
   *   no controllers or hands (default 12000, 0 = never).
   * - `frameStallTimeoutMs`: end a visible session that has drawn no frames
   *   this long (default 12000, 0 = never).
   * - `endFailedResume`: end a session that wakes for a moment and goes hidden
   *   again with no inputs (default true).
   *
   * A headset passed between people goes hidden each time it comes off; a
   * longer hidden timeout and `endFailedResume: false` keep the session, and
   * the placed model, through the hand-over.
   * @param {Object} [settings]
   */
  configureRecovery(settings = {}) {
    const ms = (value, fallback) => (
      Number.isFinite(value) && value >= 0 ? value : fallback
    );
    this.longHiddenRecoveryMs = ms(settings.hiddenSessionTimeoutMs, this.longHiddenRecoveryMs);
    this.frameStallRecoveryMs = ms(settings.frameStallTimeoutMs, this.frameStallRecoveryMs);
    if (typeof settings.endFailedResume === 'boolean') {
      this.endFailedResumes = settings.endFailedResume;
    }
  }

  init() {
    // Enable XR on renderer
    this.renderer.xr.enabled = true;

    // Remove any existing AR buttons
    this.removeExistingARButtons();

    // Create AR button when ready
    this.checkARSupported().then(() => {
      if (this.isARSupported) {
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', () => {
            this.createARButton();
          });
        } else {
          // DOM already ready
          this.createARButton();
        }
      }
    });

    // Setup session event listeners
    this.setupSessionListeners();

    // Monitor for legacy AR buttons
    if ('xr' in navigator) {
      // Check if AR is supported
      navigator.xr.isSessionSupported('immersive-ar')
        .then(supported => {
          if (!supported) {
            this.startARButtonMonitoring();
          }
        })
        .catch(() => {
          this.startARButtonMonitoring();
        });
    } else {
      this.startARButtonMonitoring();
    }
  }

  checkARSupported() {
    return new Promise((resolve) => {
      try {
        if ('xr' in navigator) {
          navigator.xr.isSessionSupported('immersive-ar')
            .then(supported => {
              this.isARSupported = supported;
              resolve();
            })
            .catch(() => {
              this.isARSupported = false;
              resolve();
            });
        } else {
          this.isARSupported = false;
          resolve();
        }
      } catch {
        this.isARSupported = false;
        resolve();
      }
    });
  }

  createARButton() {
    this.waitForARCSS().then(() => {
      this.sessionInit = this.buildSessionInit();
      this.arButton = document.createElement('button');
      this.arButton.id = 'ARButton';
      this.arButton.type = 'button';
      this.arButton.className = 'ar-button--glass ar-button-available';
      this.arButton.dataset.belowjsArButton = 'true';
      this.arButton.addEventListener('click', () => {
        if (this.activeSession) {
          this.recoverySuggested = false;
          this.endingFailedResume = false;
          this.activeSession.end().catch((error) => {
            console.warn('Unable to end AR session', error);
          });
        } else {
          this.recoverySuggested = false;
          this.requestARSession();
        }
      });
      this.arButton.style.cssText = `
        position: fixed !important;
        bottom: 140px !important;
        left: 50% !important;
        transform: translateX(-50%) !important;
        z-index: 2147483647 !important;
        display: flex !important;
        visibility: visible !important;
        opacity: 1 !important;
        pointer-events: auto !important;
        cursor: pointer !important;
      `;
      this.container.appendChild(this.arButton);
      this.updateARButtonState();
      this.styleARButton();
      this.offerARSession();
    });
  }

  getOptionalFeatures() {
    const features = ['hand-tracking'];
    if (this.wantsDepth()) features.push('depth-sensing');
    return [...new Set([...features, ...(this.extraOptionalFeatures ?? [])])];
  }

  buildSessionInit() {
    const init = {
      requiredFeatures: ['local'],
      optionalFeatures: this.getOptionalFeatures()
    };
    if (this.wantsDepth()) {
      // three.js renders GPU depth as an occluder before the scene, so real
      // objects (people, furniture, walls) hide the model behind them.
      init.depthSensing = {
        usagePreference: ['gpu-optimized'],
        dataFormatPreference: []
      };
    }
    return init;
  }

  wantsDepth() {
    return this.occlusion || this.liveOcclusion;
  }

  /**
   * Turn real-world occlusion on or off. In a session that already has GPU
   * depth this applies at once; otherwise depth is requested from the next
   * session.
   * @param {boolean} enabled
   * @returns {boolean} true if it applies to the running session now
   */
  setOcclusion(enabled) {
    const next = enabled === true;
    if (next !== this.occlusion) {
      this.occlusion = next;
      this.sessionInit = null;
    }
    return this.applyOcclusionVisibility();
  }

  /** Whether the running session provides depth for occlusion. */
  isOcclusionAvailable() {
    const session = this.activeSession;
    return Boolean(session?.enabledFeatures?.includes?.('depth-sensing')
      && session.depthUsage === 'gpu-optimized');
  }

  applyOcclusionVisibility() {
    if (!this.isOcclusionAvailable()) return false;
    const mesh = this.renderer.xr.getDepthSensingMesh?.();
    if (mesh) mesh.visible = this.occlusion;
    return true;
  }

  /**
   * Ask the runtime for `targetFrameRate` when it lists that rate. Unsupported
   * rates and browsers without the API keep their default rate.
   * @param {XRSession|null} session
   * @returns {Promise<number|null>} the rate requested, or null
   */
  async applyTargetFrameRate(session) {
    const target = Number(this.targetFrameRate);
    if (!session || !Number.isFinite(target) || target <= 0) return null;
    if (typeof session.updateTargetFrameRate !== 'function') return null;
    const supported = Array.from(session.supportedFrameRates || []);
    if (!supported.includes(target)) return null;
    try {
      await session.updateTargetFrameRate(target);
      return target;
    } catch (error) {
      console.warn('BelowJS AR: could not set frame rate', target, error);
      return null;
    }
  }

  styleARButton() {
    const applyStyles = () => {
      const arBtn = document.querySelector('button.ar-button--glass') ||
        this.arButton;
      if (!arBtn) return false;

      arBtn.style.display = 'flex';
      arBtn.style.visibility = 'visible';
      arBtn.style.opacity = '1';
      this.updateARButtonState();

      if (!arBtn.classList.contains('ar-button--glass')) {
        arBtn.classList.add('ar-button--glass');
      }

      return true;
    };

    if (!applyStyles()) {
      setTimeout(applyStyles, 100);
      setTimeout(applyStyles, 300);
      setTimeout(applyStyles, 500);
    }
  }

  setupSessionListeners() {
    this.renderer.xr.addEventListener('sessionstart', () => {
      this.isARPresenting = true;
      this.activeSession = this.renderer.xr.getSession?.() || null;
      this.sessionVisibilityState = this.activeSession?.visibilityState || 'visible';
      this.sessionHiddenAt = 0;
      this.sessionResumedAt = Date.now();
      this.lastHiddenDurationMs = 0;
      this.sessionOfferPromise = null;
      this.recoverySuggested = false;
      this.endingFailedResume = false;
      this.updateARButtonState();
      if (this.activeSession) {
        const session = this.activeSession;
        this.sessionVisibilityHandler = () => {
          this.handleSessionVisibilityChange(session);
        };
        session.addEventListener('visibilitychange', this.sessionVisibilityHandler);
        this.startSessionFrameHeartbeat(session);
      }
      const deviceType = this.detectQuestDevice();
      this.applyQuestOptimizations(deviceType);
      this.applyTargetFrameRate(this.activeSession);

      if (this.onSessionStart) {
        this.onSessionStart();
      }
    });

    this.renderer.xr.addEventListener('sessionend', () => {
      this.isARPresenting = false;
      this.clearFailedResumeRecoveryTimer();
      this.clearLongHiddenRecoveryTimer();
      this.stopSessionFrameHeartbeat();
      if (this.activeSession && this.sessionVisibilityHandler) {
        this.activeSession.removeEventListener('visibilitychange', this.sessionVisibilityHandler);
      }
      this.activeSession = null;
      this.sessionVisibilityHandler = null;
      this.sessionVisibilityState = 'none';
      this.sessionHiddenAt = 0;
      this.sessionResumedAt = 0;
      this.lastHiddenDurationMs = 0;
      this.recoverySuggested = this.endingFailedResume;
      this.endingFailedResume = false;
      this.updateARButtonState();
      this.offerARSession();

      if (this.onSessionEnd) {
        this.onSessionEnd();
      }
    });
  }

  updateARButtonState() {
    if (!this.arButton) return;

    const busy = Boolean(this.sessionRequestPromise);
    this.arButton.disabled = busy;
    this.arButton.classList.toggle('ar-generic-disabled', busy);
    if (this.activeSession) {
      this.arButton.textContent = 'EXIT AR';
    } else if (busy) {
      this.arButton.textContent = 'STARTING AR';
    } else if (this.recoverySuggested) {
      this.arButton.textContent = 'RECOVER AR';
    } else {
      this.arButton.textContent = 'ENTER AR';
    }
  }

  getSessionInit() {
    if (!this.sessionInit) {
      this.sessionInit = this.buildSessionInit();
    }
    return this.sessionInit;
  }

  async activateSession(session) {
    if (!session || this.isDisposed) {
      await session?.end?.();
      return null;
    }

    this.renderer.xr.setReferenceSpaceType?.('local');
    await this.renderer.xr.setSession(session);
    return session;
  }

  requestARSession() {
    if (this.activeSession || this.sessionRequestPromise || this.isDisposed) {
      return this.sessionRequestPromise || this.activeSession;
    }

    const generation = ++this.sessionRequestGeneration;
    const nativeRequest = navigator.xr.requestSession('immersive-ar', this.getSessionInit())
      .then(async (session) => {
        if (generation !== this.sessionRequestGeneration || this.isDisposed) {
          await session?.end?.();
          return null;
        }
        return this.activateSession(session);
      })
      .catch((error) => {
        console.warn('Unable to start AR session', error);
        return null;
      });
    const timeout = new Promise((resolve) => {
      this.sessionRequestTimeoutId = setTimeout(() => {
        if (generation === this.sessionRequestGeneration && !this.activeSession) {
          this.sessionRequestGeneration += 1;
          this.recoverySuggested = true;
          console.warn('AR session request timed out; the launch control is available to retry');
        }
        resolve(null);
      }, this.sessionRequestTimeoutMs);
    });
    const request = Promise.race([nativeRequest, timeout])
      .finally(() => {
        if (this.sessionRequestTimeoutId) {
          clearTimeout(this.sessionRequestTimeoutId);
          this.sessionRequestTimeoutId = null;
        }
        if (this.sessionRequestPromise === request) {
          this.sessionRequestPromise = null;
          this.updateARButtonState();
        }
      });

    this.sessionRequestPromise = request;
    this.updateARButtonState();
    return request;
  }

  /**
   * Mirror Three.js VRButton's native re-entry path. Quest Browser owns this
   * pending offer and can expose it in browser chrome even when the page cannot
   * manufacture the transient user activation required by requestSession().
   */
  offerARSession() {
    if (
      this.activeSession
      || this.sessionRequestPromise
      || this.sessionOfferPromise
      || this.isDisposed
      || typeof navigator?.xr?.offerSession !== 'function'
    ) {
      return this.sessionOfferPromise;
    }

    // Shared with VR: a page may only have one pending offer.
    const made = offerXRSession('immersive-ar', this.getSessionInit(), (session) => {
      if (this.activeSession || this.isDisposed) {
        session.end?.();
        return null;
      }
      return this.activateSession(session);
    }, this);
    if (!made) return null;
    const offer = made
      .finally(() => {
        if (this.sessionOfferPromise === offer) {
          this.sessionOfferPromise = null;
        }
      });

    this.sessionOfferPromise = offer;
    return offer;
  }

  handleSessionVisibilityChange(session) {
    if (!session || session !== this.activeSession) return;

    const now = Date.now();
    const nextState = session.visibilityState || 'hidden';
    const previousState = this.sessionVisibilityState;

    if (nextState === 'visible') {
      this.clearFailedResumeRecoveryTimer();
      this.clearLongHiddenRecoveryTimer();
      this.lastHiddenDurationMs = this.sessionHiddenAt
        ? now - this.sessionHiddenAt
        : 0;
      this.sessionHiddenAt = 0;
      this.sessionResumedAt = now;
      // The runtime draws no frames while hidden; start the stall clock again.
      this.lastSessionFrameAt = now;
      this.sessionVisibilityState = 'visible';
      this.isARPresenting = true;
      this.onSessionResume?.(session);
      return;
    }

    this.sessionVisibilityState = nextState;
    if (!this.sessionHiddenAt) {
      this.sessionHiddenAt = now;
    }

    // Quest can occasionally report a successful don for a fraction of a
    // second, then collapse the retained session back to hidden with no input
    // sources. That is distinct from an ordinary doff: it follows a substantial
    // hidden period and a very short visible resume. End only that failed
    // retained session so the browser returns to a usable RECOVER AR button.
    const failedResumeCandidate = previousState === 'visible'
      && this.lastHiddenDurationMs >= this.failedResumeMinHiddenMs
      && this.sessionResumedAt > 0
      && now - this.sessionResumedAt <= this.failedResumeWindowMs;
    if (failedResumeCandidate && this.endFailedResumes) {
      this.scheduleFailedResumeRecovery(session);
    }
    this.scheduleLongHiddenRecovery(session);

    this.onSessionPause?.(session);
  }

  clearFailedResumeRecoveryTimer() {
    if (this.failedResumeRecoveryTimer) {
      clearTimeout(this.failedResumeRecoveryTimer);
      this.failedResumeRecoveryTimer = null;
    }
  }

  clearLongHiddenRecoveryTimer() {
    if (this.longHiddenRecoveryTimer) {
      clearTimeout(this.longHiddenRecoveryTimer);
      this.longHiddenRecoveryTimer = null;
    }
  }

  scheduleLongHiddenRecovery(session) {
    if (this.longHiddenRecoveryTimer || !this.longHiddenRecoveryMs) return;
    this.longHiddenRecoveryTimer = setTimeout(() => {
      this.longHiddenRecoveryTimer = null;
      this.endStalledSession(
        session,
        'AR session remained hidden without frames or inputs; ending it and restoring the native AR offer'
      );
    }, this.longHiddenRecoveryMs);
  }

  startSessionFrameHeartbeat(session) {
    this.stopSessionFrameHeartbeat();
    if (!session || typeof session.requestAnimationFrame !== 'function') return;

    this.lastSessionFrameAt = Date.now();
    const observeFrame = () => {
      if (this.isDisposed || session !== this.activeSession) return;
      this.lastSessionFrameAt = Date.now();
      this.sessionFrameHeartbeatId = session.requestAnimationFrame(observeFrame);
    };
    this.sessionFrameHeartbeatId = session.requestAnimationFrame(observeFrame);

    this.sessionFrameWatchInterval = setInterval(() => {
      if (
        this.isDisposed
        || session !== this.activeSession
        || !this.frameStallRecoveryMs
        || Date.now() - this.lastSessionFrameAt < this.frameStallRecoveryMs
        || this.sessionFrameValidationTimer
      ) {
        return;
      }
      // Page timers may resume slightly before the XR compositor. Give the
      // runtime one final frame-sized grace period before retiring the session.
      this.sessionFrameValidationTimer = setTimeout(() => {
        this.sessionFrameValidationTimer = null;
        // No frames while hidden is normal (headset off): the hidden timeout
        // covers that, so only a visible session can stall.
        if (session.visibilityState === 'hidden') return;
        if (Date.now() - this.lastSessionFrameAt < this.frameStallRecoveryMs) return;
        this.endStalledSession(
          session,
          'AR session stopped producing XR frames; ending it and restoring the native AR offer',
          { allowVisible: true, allowInputs: true }
        );
      }, this.frameStallValidationMs);
    }, this.frameStallPollMs);
  }

  stopSessionFrameHeartbeat() {
    const session = this.activeSession;
    if (
      this.sessionFrameHeartbeatId !== null
      && session
      && typeof session.cancelAnimationFrame === 'function'
    ) {
      try {
        session.cancelAnimationFrame(this.sessionFrameHeartbeatId);
      } catch {
        // The runtime may already have invalidated the frame handle.
      }
    }
    this.sessionFrameHeartbeatId = null;
    this.lastSessionFrameAt = 0;
    if (this.sessionFrameWatchInterval) {
      clearInterval(this.sessionFrameWatchInterval);
      this.sessionFrameWatchInterval = null;
    }
    if (this.sessionFrameValidationTimer) {
      clearTimeout(this.sessionFrameValidationTimer);
      this.sessionFrameValidationTimer = null;
    }
  }

  async endStalledSession(
    session,
    warning,
    { allowVisible = false, allowInputs = false } = {}
  ) {
    if (
      this.isDisposed
      || session !== this.activeSession
      || (!allowVisible && session.visibilityState === 'visible')
    ) {
      return false;
    }
    const inputSources = Array.from(session.inputSources || []);
    if (!allowInputs && inputSources.length > 0) return false;

    this.endingFailedResume = true;
    this.recoverySuggested = true;
    this.updateARButtonState();
    console.warn(warning);
    try {
      await session.end();
      return true;
    } catch (error) {
      this.endingFailedResume = false;
      console.warn('Unable to end stalled AR session', error);
      return false;
    }
  }

  scheduleFailedResumeRecovery(session) {
    this.clearFailedResumeRecoveryTimer();
    this.failedResumeRecoveryTimer = setTimeout(async () => {
      this.failedResumeRecoveryTimer = null;
      await this.endStalledSession(
        session,
        'AR session briefly resumed then returned hidden without inputs; ending the stalled session for explicit recovery'
      );
    }, this.failedResumeValidationMs);
  }

  detectQuestDevice() {
    try {
      const userAgent = navigator.userAgent.toLowerCase();

      if (userAgent.includes('quest 2') ||
        userAgent.includes('oculus quest 2') ||
        (userAgent.includes('oculus') && userAgent.includes('android') && !userAgent.includes('quest 3'))) {
        this.isQuest2 = true;
        return 'quest2';
      }

      if (userAgent.includes('quest 3') ||
        userAgent.includes('oculus quest 3') ||
        userAgent.includes('meta quest 3')) {
        this.isQuest3 = true;
        return 'quest3';
      }

      return 'unknown';
    } catch {
      return 'unknown';
    }
  }

  applyQuestOptimizations(deviceType) {
    if (deviceType === 'quest2' || deviceType === 'quest3') {
      this.camera.far = 2000;
      this.camera.updateProjectionMatrix();
    }
  }

  async waitForARCSS() {
    return new Promise((resolve) => {
      const checkCSS = () => {
        const testElement = document.createElement('div');
        testElement.className = 'ar-mode-active';
        testElement.style.display = 'none';
        this.container.appendChild(testElement);

        const computed = window.getComputedStyle(testElement);
        const hasARCSS = computed.getPropertyValue('--ar-css-loaded') === 'true' ||
          computed.opacity === '0.998';

        this.container.removeChild(testElement);

        if (hasARCSS) {
          resolve();
        } else {
          setTimeout(checkCSS, 50);
        }
      };

      setTimeout(checkCSS, 100);
    });
  }

  removeExistingARButtons() {
    const existingButtons = document.querySelectorAll(
      '#ARButton, button.legacy-ar-button, a[href="#AR"]'
    );
    existingButtons.forEach(button => {
      if (button.parentNode) {
        button.parentNode.removeChild(button);
      }
    });
  }

  startARButtonMonitoring() {
    if (this.buttonObserver) return; // Already monitoring

    this.buttonObserver = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        mutation.addedNodes.forEach((node) => {
          if (node.nodeType === Node.ELEMENT_NODE) {
            const arButtons = node.querySelectorAll ?
              node.querySelectorAll('button.legacy-ar-button, a[href="#AR"]') : [];
            if (arButtons.length > 0 ||
              (node.tagName === 'BUTTON' && node.classList.contains('legacy-ar-button'))) {
              const buttonToHide = arButtons.length > 0 ? arButtons[0] : node;
              buttonToHide.style.display = 'none';
            }
          }
        });
      });
    });
    this.buttonObserver.observe(document.body, { childList: true, subtree: true });
  }

  getARStatus() {
    return {
      supported: this.isARSupported,
      presenting: this.isARPresenting,
      isQuest2: this.isQuest2,
      isQuest3: this.isQuest3
    };
  }

  dispose() {
    this.isDisposed = true;
    releaseXROffer(this);
    this.sessionRequestGeneration += 1;
    if (this.sessionRequestTimeoutId) {
      clearTimeout(this.sessionRequestTimeoutId);
      this.sessionRequestTimeoutId = null;
    }
    this.clearFailedResumeRecoveryTimer();
    this.clearLongHiddenRecoveryTimer();
    this.stopSessionFrameHeartbeat();
    if (this.activeSession && this.sessionVisibilityHandler) {
      this.activeSession.removeEventListener('visibilitychange', this.sessionVisibilityHandler);
    }
    this.activeSession = null;
    this.sessionVisibilityHandler = null;
    this.sessionRequestPromise = null;
    if (this.buttonObserver) {
      this.buttonObserver.disconnect();
      this.buttonObserver = null;
    }

    if (this.arButton && this.arButton.parentNode) {
      this.arButton.parentNode.removeChild(this.arButton);
    }

    this.isQuest2 = false;
    this.isQuest3 = false;
    this.isARSupported = false;
    this.isARPresenting = false;
  }
}
