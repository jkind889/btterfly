import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

export type Obstacle = { x: number; z: number; radius: number };
const CENTER_Z = -3;

function randomGenerator(seed: number) {
  return () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 4294967296; };
}

function plaster(color: string) {
  const material = new THREE.MeshStandardMaterial({ color, roughness: .79 });
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vStonePosition;');
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvStonePosition=(modelMatrix*vec4(position,1.)).xyz;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vStonePosition;
      float plasterHash(vec3 p){return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453);}
    `);
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      float grain=plasterHash(floor(vStonePosition*140.0));
      float damp=(1.0-smoothstep(.02,.42,vStonePosition.y))*.15;
      diffuseColor.rgb*=.96+grain*.065-damp;
    `);
  };
  return material;
}

function cliffMaterial(texture: THREE.Texture) {
  const material = new THREE.MeshStandardMaterial({ color: '#829ba7', roughness: .94 });
  material.onBeforeCompile = shader => {
    shader.uniforms.cliffMap = { value: texture };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
      varying vec3 vRockPosition; varying vec3 vRockNormal;`);
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      vRockPosition=(modelMatrix*vec4(position,1.)).xyz;
      vRockNormal=normalize(mat3(modelMatrix)*normal);`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      uniform sampler2D cliffMap; varying vec3 vRockPosition; varying vec3 vRockNormal;
      vec3 cliffTexture(vec3 p){
        vec3 weights=pow(abs(normalize(vRockNormal)),vec3(5.0));weights/=dot(weights,vec3(1.));
        return texture2D(cliffMap,p.yz*.31).rgb*weights.x+
          texture2D(cliffMap,p.xz*.31).rgb*weights.y+
          texture2D(cliffMap,p.xy*.31).rgb*weights.z;
      }
    `);
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      vec3 stone=cliffTexture(vRockPosition);
      float wet=1.0-smoothstep(.08,1.0,vRockPosition.y);
      diffuseColor.rgb*=stone*(1.75-wet*.65);
    `);
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      float height=dot(cliffTexture(vRockPosition),vec3(.333))*.032;
      vec3 q0=dFdx(-vViewPosition),q1=dFdy(-vViewPosition);
      vec3 s=cross(q1,normal),t=cross(normal,q0);
      float det=dot(q0,s);
      vec3 gradient=sign(det)*(dFdx(height)*s+dFdy(height)*t);
      normal=normalize(abs(det)*normal-gradient);
    `);
  };
  return material;
}

export function createArchitecture(scene: THREE.Scene) {
  const group = new THREE.Group();
  const lilac = plaster('#bab3cc');
  const recess = plaster('#ada3c1');
  const molding = plaster('#cec4e1');
  const ivory = plaster('#e2e1ed');
  const innerRoof = plaster('#bbb3d1');
  const texture = new THREE.TextureLoader().load(`${import.meta.env.BASE_URL}textures/fractured-basalt.png`);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  const basalt = cliffMaterial(texture);
  const obstacles: Obstacle[] = [];
  const batches = new Map<THREE.Material, THREE.BufferGeometry[]>();

  function add(geometry: THREE.BufferGeometry, material: THREE.Material, position = new THREE.Vector3(), rotation = new THREE.Euler(), parent?: THREE.Group) {
    if (parent) {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.copy(position); mesh.rotation.copy(rotation); parent.add(mesh); return;
    }
    geometry.applyMatrix4(new THREE.Matrix4().compose(position, new THREE.Quaternion().setFromEuler(rotation), new THREE.Vector3(1, 1, 1)));
    const geometries = batches.get(material) ?? [];
    geometries.push(geometry); batches.set(material, geometries);
  }
  function box(w: number, h: number, d: number, x: number, y: number, z: number, material: THREE.Material, parent?: THREE.Group) {
    add(new THREE.BoxGeometry(w, h, d), material, new THREE.Vector3(x, y, z), undefined, parent);
  }
  function bake(parent: THREE.Group) {
    parent.updateMatrixWorld(true);
    parent.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      const geometry = object.geometry.clone().applyMatrix4(object.matrixWorld);
      const geometries = batches.get(object.material) ?? [];
      geometries.push(geometry); batches.set(object.material, geometries);
      object.geometry.dispose();
    });
  }
  function arch(width: number, bottom: number, spring: number) {
    const shape = new THREE.Shape();
    shape.moveTo(-width / 2, bottom); shape.lineTo(width / 2, bottom);
    shape.lineTo(width / 2, spring); shape.absarc(0, spring, width / 2, 0, Math.PI, false);
    shape.lineTo(-width / 2, bottom); shape.closePath(); return shape;
  }
  function archMolding(width: number, thickness: number, bottom: number, spring: number) {
    const shape = arch(width, bottom, spring), hole = new THREE.Path(), r = width / 2 - thickness;
    hole.moveTo(-r, bottom + thickness); hole.lineTo(-r, spring);
    hole.absarc(0, spring, r, Math.PI, 0, true); hole.lineTo(r, bottom + thickness); hole.closePath();
    shape.holes.push(hole);
    return new THREE.ExtrudeGeometry(shape, { depth: .09, bevelEnabled: true, bevelThickness: .025, bevelSize: .025, bevelSegments: 2, curveSegments: 22 });
  }
  function annulus(inner: number, outer: number, y: number, thickness: number, material: THREE.Material, sector: 'full' | 'rear' | 'front' = 'full') {
    const shape = new THREE.Shape();
    if (sector === 'full') {
      shape.absarc(0, 0, outer, 0, Math.PI * 2, false);
      const hole = new THREE.Path(); hole.absarc(0, 0, inner, 0, Math.PI * 2, true); shape.holes.push(hole);
    } else {
      const start = sector === 'rear' ? -.18 : Math.PI + .05;
      const end = sector === 'rear' ? Math.PI + .18 : 2 * Math.PI - .05;
      shape.absarc(0, 0, outer, start, end, false);
      shape.lineTo(Math.cos(end) * inner, Math.sin(end) * inner);
      shape.absarc(0, 0, inner, end, start, true); shape.closePath();
    }
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, curveSegments: 192 });
    // Smooth the curved fascia while preserving the hard top/soffit edges.
    const p = geometry.attributes.position, n = geometry.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      if (Math.abs(n.getZ(i)) > .5) continue;
      const radius = Math.hypot(p.getX(i), p.getY(i));
      if (Math.abs(radius - inner) > .02 && Math.abs(radius - outer) > .02) continue;
      const sign = n.getX(i) * p.getX(i) + n.getY(i) * p.getY(i) < 0 ? -1 : 1;
      n.setXYZ(i, p.getX(i) / radius * sign, p.getY(i) / radius * sign, 0);
    }
    add(geometry, material,
      new THREE.Vector3(0, y, CENTER_Z), new THREE.Euler(-Math.PI / 2, 0, 0));
  }

  // The new reference: a three-level, inward-stepping rotunda under a deep annular canopy.
  const radius = 13.2, angleStep = .245, bays = 13;
  for (let i = 1; i < bays; i++) {
    const angle = (i - 6) * angleStep;
    const bay = new THREE.Group(); bay.position.set(Math.sin(angle) * radius, 0, CENTER_Z - Math.cos(angle) * radius); bay.rotation.y = -angle;
    const width = 2 * Math.tan(angleStep / 2) * radius + .025;
    box(width, 6.7, .62, 0, 3.26, -.4, lilac, bay);
    add(new THREE.ShapeGeometry(arch(2.29, .18, 4.35), 24), recess, new THREE.Vector3(0, 0, -.084), undefined, bay);
    add(archMolding(2.44, .065, .15, 4.35), molding, new THREE.Vector3(0, 0, -.035), undefined, bay);
    // Tall rectangular panel molding around each blind arch.
    for (const sign of [-1, 1]) {
      box(.075, 5.95, .10, sign * 1.39, 3.24, .015, molding, bay);
      box(.12, 6.25, .17, sign * (width / 2 - .07), 3.28, .035, molding, bay);
    }
    box(2.85, .075, .1, 0, 6.2, .015, molding, bay);
    box(width, .17, .83, 0, .11, -.29, molding, bay);
    box(width, .14, .84, 0, 6.48, -.26, molding, bay);
    box(width, .28, 1.10, 0, 6.68, -.27, ivory, bay);
    bake(bay);
  }

  function gallery(radius: number, bottom: number, height: number, count: number, fullCircle = false) {
    const step = fullCircle ? Math.PI * 2 / count : .245;
    for (let i = 0; i < count; i++) {
      const angle = fullCircle ? i * step : (i - (count - 1) / 2) * step;
      const bay = new THREE.Group(); bay.position.set(Math.sin(angle) * radius, 0, CENTER_Z - Math.cos(angle) * radius); bay.rotation.y = -angle;
      const width = 2 * Math.tan(step / 2) * radius + .018;
      const opening = width * .51;
      box(width, .48, .61, 0, bottom + .24, -.34, lilac, bay);
      box(width, .42, .62, 0, bottom + height - .21, -.34, lilac, bay);
      for (const sign of [-1, 1]) {
        box((width - opening) / 2, height - .9, .63, sign * (width + opening) / 4, bottom + height / 2, -.34, lilac, bay);
        box(.12, height - .53, .15, sign * (opening / 2 + .08), bottom + height / 2, .035, molding, bay);
        box(.1, height - .22, .21, sign * (opening / 2 + .24), bottom + height / 2, .02, molding, bay);
        box(.2, height - .12, .25, sign * (width / 2 - .1), bottom + height / 2, .05, molding, bay);
      }
      box(opening + .27, .13, .22, 0, bottom + .42, .035, molding, bay);
      box(opening + .27, .13, .22, 0, bottom + height - .4, .035, ivory, bay);
      box(opening + .57, .18, .32, 0, bottom + height - .12, .025, ivory, bay);
      box(width, .12, .81, 0, bottom + .06, -.22, molding, bay);
      box(width, .22, .88, 0, bottom + height + .03, -.22, ivory, bay);
      bake(bay);
    }
  }
  gallery(13.15, 6.92, 2.65, 13);
  gallery(10.7, 10.87, 2.75, 28, true);
  annulus(12.55, 13.9, 6.8, .18, ivory, 'rear');
  annulus(11.15, 15.25, 9.82, 1.02, ivory);
  annulus(10.15, 13.5, 10.77, .21, molding);
  annulus(9.97, 11.76, 13.65, .27, ivory);
  annulus(10.0, 11.12, 10.78, .12, innerRoof);
  annulus(11.15, 11.72, 10.9, 2.75, ivory, 'front');

  // The left wall is structural, pierced by actual doorways (not painted arches).
  const portal = new THREE.Group(); portal.position.set(-10.85, 0, 3.0); portal.rotation.y = -.57;
  const portalShape = new THREE.Shape();
  portalShape.moveTo(-3.9, -.18); portalShape.lineTo(3.9, -.18); portalShape.lineTo(3.9, 10.0); portalShape.lineTo(-3.9, 10.0); portalShape.closePath();
  for (const center of [-2.12, 1.58]) {
    const r = 1.12, spring = 5.95, hole = new THREE.Path();
    hole.moveTo(center - r, -.15); hole.lineTo(center - r, spring);
    hole.absarc(center, spring, r, Math.PI, 0, true); hole.lineTo(center + r, -.15); hole.closePath(); portalShape.holes.push(hole);
  }
  add(new THREE.ExtrudeGeometry(portalShape, { depth: 1.05, bevelEnabled: true, bevelThickness: .025, bevelSize: .025, bevelSegments: 2, curveSegments: 40 }), ivory, new THREE.Vector3(0, 0, -.53), undefined, portal);
  bake(portal);
  for (const offset of [-3.55, -.26, 3.42]) {
    const point = new THREE.Vector3(offset, 0, 0).applyEuler(portal.rotation).add(portal.position);
    obstacles.push({ x: point.x, z: point.z, radius: .7 });
  }

  function column(x: number, z: number, height: number, radius: number) {
    add(new THREE.CylinderGeometry(radius, radius * 1.012, height, 96), ivory, new THREE.Vector3(x, height / 2, z));
    add(new THREE.CylinderGeometry(radius * 1.016, radius * 1.016, .025, 96), molding, new THREE.Vector3(x, 1.7, z));
    obstacles.push({ x, z, radius: radius * 1.03 });
  }
  column(11.05, 3.9, 10.0, 1.34);
  column(-12.15, -4.3, 9.9, .59);

  const rand = randomGenerator(819);
  function rock(x: number, z: number, sx: number, sy: number, sz: number, elevation = 0, block = false) {
    const source = block ? new THREE.BoxGeometry(2, 2, 2, 10, 13, 10) : new THREE.IcosahedronGeometry(1, Math.max(sx, sy, sz) > 2 ? 4 : 2);
    source.deleteAttribute('normal'); source.deleteAttribute('uv');
    const geometry = mergeVertices(source); source.dispose(); const p = geometry.attributes.position;
    const phase = rand() * 12;
    for (let i = 0; i < p.count; i++) {
      let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const n = Math.sin(x * 3.6 + y * 2.1 + phase) * Math.cos(z * 3.1 - y * 1.2) * .10 + Math.sin(x * 11.3 + y * 8.6 - z * 5.2 + phase) * .025;
      if (block) {
        // Broad planar fracture faces, rounded broken edges, and diagonal bedding.
        const bevel = .17;
        const base = new THREE.Vector3(THREE.MathUtils.clamp(x, -1 + bevel, 1 - bevel), THREE.MathUtils.clamp(y, -1 + bevel, 1 - bevel), THREE.MathUtils.clamp(z, -1 + bevel, 1 - bevel));
        const delta = new THREE.Vector3(x, y, z).sub(base).normalize().multiplyScalar(bevel + n);
        x = base.x + delta.x + .10 * y; y = base.y + delta.y; z = base.z + delta.z + .08 * Math.sin(y * 6 + phase);
      } else { x *= 1 + n; y *= 1 + n; z *= 1 + n; }
      p.setXYZ(i, x * sx, y * sy, z * sz);
    }
    geometry.computeVertexNormals(); geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(p.count * 2), 2));
    add(geometry, basalt, new THREE.Vector3(x, sy * .72 + elevation - .13, z), new THREE.Euler(rand() * .12, (rand() - .5) * .65, (rand() - .5) * .15));
    if (elevation < 1) obstacles.push({ x, z, radius: Math.min(sx, sz) * .9 });
  }
  // A vertical, fractured cliff supports the canopy at the right, as in the film.
  rock(14.0, .7, 2.4, 1.8, 2.65, 0, true);
  rock(14.5, .1, 2.3, 2.4, 2.45, 2.5, true);
  rock(12.9, .9, 1.1, 2.2, 1.8, 3.2, true);
  rock(13.8, .0, 2.0, 1.9, 2.15, 6.5, true);
  rock(15.7, -.1, 1.2, 2.6, 1.9, 5.4, true);
  rock(16.9, -.2, 1.8, 4.8, 2.6, 0, true);
  rock(14.5, 4.7, 3.0, 1.75, 2.4, 0, true);
  rock(16.2, 8.2, 3.8, 2.3, 3.4);
  rock(12.8, 8.0, 1.8, .9, 2.1);
  rock(-16.0, 5.9, 3.3, 3.9, 3.4, 0, true);
  rock(-14.1, 10.9, 3.4, 2.5, 3.1);
  rock(-17.7, 1.3, 3.0, 4.6, 3.6, 0, true);
  rock(-14.8, -8.4, 2.4, 3.0, 2.8);
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 18; i++) rock(sign * (12.5 + rand() * 4.5), -9 + rand() * 17, .25 + rand() * 1.05, .18 + rand() * .6, .3 + rand() * .8);
  }

  for (const [material, geometries] of batches) {
    const nonIndexed = geometries.map(geometry => geometry.index ? geometry.toNonIndexed() : geometry);
    const merged = mergeGeometries(nonIndexed, false)!;
    const mesh = new THREE.Mesh(merged, material); mesh.castShadow = true; mesh.receiveShadow = true; group.add(mesh);
    new Set([...geometries, ...nonIndexed]).forEach(geometry => geometry.dispose());
  }
  scene.add(group);

  const clothMaterial = new THREE.MeshStandardMaterial({ color: '#e2eff0', roughness: .92, side: THREE.DoubleSide });
  const railMaterial = new THREE.MeshStandardMaterial({ color: '#707c89', roughness: .4, metalness: .65 });
  const cloths: { mesh: THREE.Mesh; original: Float32Array; phase: number; height: number }[] = [];
  // Hang the fabric from an actual rail fixed into a facade bay, directly below its cornice.
  // Both top edges are pinned; the old cloth floated several meters in front of the wall.
  for (const [angle, width, phase] of [[-.98, 2.65, 0], [-1.225, 2.3, 2]]) {
    const rig = new THREE.Group(); rig.name = 'Wall-mounted curtain rail';
    rig.position.set(Math.sin(angle) * 13.08, 0, CENTER_Z - Math.cos(angle) * 13.08); rig.rotation.y = -angle;
    const height = 6.42, top = 6.57;
    const rail = new THREE.Mesh(new THREE.CylinderGeometry(.037, .037, width + .38, 16), railMaterial);
    rail.rotation.z = Math.PI / 2; rail.position.set(0, top + .095, .24); rig.add(rail);
    for (const sign of [-1, 1]) {
      const bracket = new THREE.Mesh(new THREE.BoxGeometry(.13, .22, .43), railMaterial);
      bracket.position.set(sign * (width / 2 + .10), top + .095, .045); rig.add(bracket);
    }
    for (let i = 0; i <= 12; i++) {
      const hook = new THREE.Mesh(new THREE.TorusGeometry(.07, .013, 6, 12), railMaterial);
      hook.rotation.y = Math.PI / 2; hook.position.set((i / 12 - .5) * width, top + .038, .24); rig.add(hook);
    }
    const geometry = new THREE.PlaneGeometry(width, height, 26, 40);
    const mesh = new THREE.Mesh(geometry, clothMaterial); mesh.name = 'Pinned drapery';
    mesh.position.set(0, top - height / 2, .24); mesh.castShadow = true; mesh.receiveShadow = true; rig.add(mesh); scene.add(rig);
    rig.traverse(object => { if (object instanceof THREE.Mesh) { object.castShadow = true; object.receiveShadow = true; } });
    cloths.push({ mesh, original: new Float32Array(geometry.attributes.position.array), phase, height });
  }
  function updateCloth(time: number) {
    for (const { mesh, original, phase, height } of cloths) {
      const p = mesh.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = original[i * 3], y = original[i * 3 + 1];
        const free = THREE.MathUtils.clamp((height / 2 - y) / height, 0, 1);
        const envelope = Math.pow(free, 1.25);
        // A gust travels from the pinned rail toward the hem; the loose edge lags and flutters.
        const gust = .65 + .35 * Math.sin(time * .83 + phase);
        const billow = .5 + .5 * Math.sin(free * 4.5 - time * 1.65 + phase);
        const sway = Math.sin(time * 1.12 - free * 2.9 + phase) * (.42 + gust * .34);
        const flutter = Math.sin(x * 5.2 - free * 11 + time * 3.8 + phase) * .13 * free * free;
        const folds = Math.sin(x * 9.5 + free * .7 * Math.sin(time * 1.4 + phase)) * .12;
        // Positive local z keeps every fold in front of the facade throughout the gust.
        p.setXYZ(i, x + sway * envelope + flutter,
          y + envelope * (.10 + .14 * billow + .065 * Math.sin(x * 3.1 + time * 2.2 + phase)),
          envelope * (.24 + (1.15 + gust * .62) * billow + folds + flutter));
      }
      p.needsUpdate = true; mesh.geometry.computeVertexNormals();
    }
  }
  updateCloth(0);
  return { group, obstacles, updateCloth, dispose: () => texture.dispose() };
}
