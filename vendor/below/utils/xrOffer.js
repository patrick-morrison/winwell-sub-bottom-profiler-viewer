/**
 * One pending WebXR session offer per page.
 *
 * `navigator.xr.offerSession()` lets Quest Browser show its own "Enter VR/AR"
 * prompt (and re-enter after the headset sleeps) without a page click. A page
 * may only have one offer pending: a second call cancels the first with
 * "OfferSession promise was cancelled because it was called more than once".
 * BelowJS can have a VR and an AR button, or several viewers in one page, so
 * every offer goes through here and only the first one is made.
 */

let pending = null;

function isCancellation(error) {
  return error?.name === 'AbortError'
    || error?.name === 'InvalidStateError'
    || /cancel/i.test(error?.message || '');
}

/**
 * Offer a session if the browser supports offers and none is pending.
 * @param {XRSessionMode} mode
 * @param {XRSessionInit} init
 * @param {(session: XRSession) => unknown} onSession - called if the user accepts
 * @param {object} [owner] - pass the same value to releaseXROffer() on dispose
 * @returns {Promise<unknown>|null} null when no offer was made
 */
export function offerXRSession(mode, init, onSession, owner = null) {
  const xr = typeof navigator !== 'undefined' ? navigator.xr : null;
  if (!xr || typeof xr.offerSession !== 'function' || pending) return null;

  const promise = xr.offerSession(mode, init)
    .then((session) => {
      if (pending?.promise === promise) pending = null;
      return session ? onSession(session) : null;
    })
    .catch((error) => {
      if (pending?.promise === promise) pending = null;
      // A button-driven requestSession() cancels the offer; that is expected.
      if (!isCancellation(error)) console.warn(`BelowJS: could not offer ${mode} session`, error);
      return null;
    });
  pending = { mode, promise, owner };
  return promise;
}

/**
 * Free the page's offer slot when its owner goes away, so a viewer created
 * later can offer. The browser cancels the old native offer when the next one
 * is made.
 * @param {object} owner
 */
export function releaseXROffer(owner) {
  if (owner && pending?.owner === owner) pending = null;
}

