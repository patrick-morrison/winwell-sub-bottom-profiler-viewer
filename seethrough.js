// Hands are often inside the cloud. A second copy, drawn after the cloud and brightest at the edges, keeps their shape in sight.
import * as THREE from 'three';

export function seeThrough(root, colour, strength = 1) {
  const had = []; root.traverse(o => { if (o.isMesh && !o.userData.ghost) had.push(o); });
  for (const o of had) {
    const m = new THREE.MeshLambertMaterial({ color: colour, emissive: colour, emissiveIntensity: 0.35, transparent: true, opacity: strength, depthWrite: false });
    m.onBeforeCompile = s => { s.fragmentShader = s.fragmentShader.replace('#include <opaque_fragment>', 'diffuseColor.a*=mix(.95,.38,pow(saturate(normal.z),1.5));\n#include <opaque_fragment>'); };
    const c = o.isSkinnedMesh ? new THREE.SkinnedMesh(o.geometry, m) : new THREE.Mesh(o.geometry, m); if (o.isSkinnedMesh) { c.bind(o.skeleton, o.bindMatrix); c.bindMode = o.bindMode; }
    c.userData.ghost = true; c.frustumCulled = false; c.renderOrder = 5; if (o.isSkinnedMesh) { c.position.copy(o.position); c.quaternion.copy(o.quaternion); c.scale.copy(o.scale); o.parent.add(c); } else o.add(c);
  }
}
