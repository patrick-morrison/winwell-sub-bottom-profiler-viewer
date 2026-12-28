/**
 * A box around a tileset's content that every device computes the same way.
 *
 * The box of whatever tiles are loaded depends on the camera, the network and
 * the cache, so two headsets centring on it disagree by centimetres. The root
 * bounding volume is fixed, but Metashape pads it to a cube whose centre can
 * be tens of metres off the content. The shallowest tiles with content (for
 * Metashape, the root's own coarse mesh) are both fixed and on the content:
 * they cover the whole model and load first.
 *
 * TilesetLoader records the box as those tiles load, in the tiles group's own
 * space, on tilesGroup.userData.belowContentBox. It is kept after the tiles
 * are evicted.
 */

import * as THREE from 'three';

const _inverse = new THREE.Matrix4();

/**
 * The shallowest tiles with renderable content on every branch.
 * @param {object} root - TilesRenderer.root
 * @returns {{tiles: object[], complete: boolean}} complete is false while a
 *   branch still waits on an external tileset to load.
 */
export function contentAnchorTiles(root) {
  const tiles = [];
  let complete = Boolean(root);
  const visit = (tile) => {
    const internal = tile.internal || {};
    if (internal.hasRenderableContent) {
      tiles.push(tile);
      return;
    }
    const children = tile.children || [];
    if (internal.hasUnrenderableContent && children.length === 0) complete = false;
    for (const child of children) visit(child);
  };
  if (root) visit(root);
  return { tiles, complete: complete && tiles.length > 0 };
}

/**
 * Bounds of a loaded tile scene in its tiles group's space. The scene may or
 * may not be in the group yet.
 * @param {THREE.Object3D} scene
 * @returns {THREE.Box3}
 */
export function sceneBoxInGroupSpace(scene) {
  if (!scene.parent) scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  if (scene.parent) box.applyMatrix4(_inverse.copy(scene.parent.matrixWorld).invert());
  return box;
}

/**
 * Record one loaded tile. Once every anchor tile has been seen, the union is
 * written to tilesGroup.userData.belowContentBox and never changes.
 * @param {Map<object, THREE.Box3>} boxes - per-tile boxes seen so far
 * @param {object} root - TilesRenderer.root
 * @param {object} tile
 * @param {THREE.Object3D} scene
 * @param {THREE.Object3D} tilesGroup
 */
export function recordContentAnchor(boxes, root, tile, scene, tilesGroup) {
  if (tilesGroup.userData.belowContentBox) return;
  const anchors = contentAnchorTiles(root);
  if (!anchors.tiles.includes(tile)) return;
  boxes.set(tile, sceneBoxInGroupSpace(scene));
  if (!anchors.complete || !anchors.tiles.every((t) => boxes.has(t))) return;
  const union = new THREE.Box3();
  for (const t of anchors.tiles) union.union(boxes.get(t));
  if (!union.isEmpty()) tilesGroup.userData.belowContentBox = union;
}

/**
 * The tiles group inside a model, if the model is a tileset.
 * @param {THREE.Object3D} model
 * @returns {THREE.Object3D|null}
 */
export function findTilesGroup(model) {
  let level = [model];
  for (let depth = 0; depth < 5 && level.length; depth++) {
    const next = [];
    for (const object of level) {
      if (object.userData?.belowTilesGroup) return object;
      next.push(...object.children);
    }
    level = next;
  }
  return null;
}
