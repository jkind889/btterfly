import * as THREE from 'three';
import { WaveField, WATER_SIZE } from './waves';
import type { Obstacle } from './architecture';

const SURFACE = .035, GRAVITY = 9.81;
type Droplet = { position: THREE.Vector3; velocity: THREE.Vector3; radius: number; life: number; maxLife: number; mass: number };
type Sheet = {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>; age: number; duration: number;
  origin: THREE.Vector3; angle: number; spread: number; radius: number; speed: number; lift: number; seed: number;
};

/** A bounded hybrid splash layer: connected water fans, ballistic ligaments/drops,
 * gravity + aerodynamic drag, solid impacts, and momentum/foam returned to the field.
 * No particle systems are allocated per gesture; all sheets and drops are pooled.
 */
export class SplashSystem {
  readonly group = new THREE.Group();
  private drops: Droplet[] = [];
  private droplets: THREE.InstancedMesh;
  private cursor = 0;
  private sheets: Sheet[] = [];
  private sheetCursor = 0;
  private dummy = new THREE.Object3D();
  private up = new THREE.Vector3(0, 1, 0);
  private direction = new THREE.Vector3();
  private accumulator = 0;
  private count = 0;
  readonly stats = { emitted: 0, landed: 0, obstacleHits: 0, maxHeight: 0, activeDrops: 0, activeSheets: 0, lastPower: 0, lastDirection: [0, 0], lastRadius: 0 };

  constructor(scene: THREE.Scene, private waves: WaveField, private obstacles: Obstacle[], water: THREE.ShaderMaterial, mobile: boolean) {
    this.group.name = 'Airborne water'; scene.add(this.group);
    const capacity = mobile ? 1000 : 2200;
    const dropMaterial = new THREE.MeshPhysicalMaterial({ color: '#c5e8ee', roughness: .11, metalness: .22, clearcoat: 1, clearcoatRoughness: .05, transparent: true, opacity: .82, depthWrite: false });
    this.droplets = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 6), dropMaterial, capacity);
    this.droplets.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.droplets.frustumCulled = false; this.droplets.count = 0; this.group.add(this.droplets);
    for (let i = 0; i < capacity; i++) this.drops.push({ position: new THREE.Vector3(), velocity: new THREE.Vector3(), radius: 0, life: 0, maxLife: 1, mass: 0 });
    for (let i = 0; i < (mobile ? 6 : 10); i++) {
      const material = new THREE.ShaderMaterial({
        uniforms: {
          mask: water.uniforms.mask, sceneColor: water.uniforms.refraction, lightColor: water.uniforms.lightColor,
          lightDirection: water.uniforms.lightDirection, waterColor: water.uniforms.waterColor,
          rimColor: water.uniforms.rimColor, intensity: water.uniforms.intensity,
          age: { value: 0 }, duration: { value: 1 }, seed: { value: 0 },
        },
        vertexShader: /* glsl */`
          varying vec3 vWorld,vNormal;varying vec2 vUv;varying vec4 vScreen;
          void main(){vUv=uv;vWorld=(modelMatrix*vec4(position,1.)).xyz;vNormal=normalize(mat3(modelMatrix)*normal);gl_Position=projectionMatrix*viewMatrix*vec4(vWorld,1.);vScreen=gl_Position;}`,
        fragmentShader: /* glsl */`
          uniform sampler2D sceneColor,mask;uniform vec3 lightColor,lightDirection,waterColor,rimColor;
          uniform float intensity,age,duration,seed;
          varying vec3 vWorld,vNormal;varying vec2 vUv;varying vec4 vScreen;
          float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
          float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
          void main(){
            if(texture2D(mask,vec2(vWorld.x,-vWorld.z)/${WATER_SIZE.toFixed(1)}+.5).r>.5)discard;
            float t=age/duration;
            vec3 n=normalize(vNormal)*(gl_FrontFacing?1.:-1.);vec3 eye=normalize(cameraPosition-vWorld);
            float facing=abs(dot(n,eye)),fresnel=.025+.975*pow(1.-facing,4.);
            vec2 screen=vScreen.xy/vScreen.w*.5+.5;
            vec3 behind=texture2D(sceneColor,clamp(screen+n.xz*.025,vec2(.002),vec2(.998))).rgb;
            float cells=noise(vUv*vec2(38.,19.)+seed)*.65+noise(vUv*vec2(79.,41.)+seed)*.35;
            // Expanding holes tear the thin fan into ligaments as the crest falls.
            float breakup=smoothstep(.23,.86,t)*smoothstep(.15,.85,vUv.y);
            if(cells<breakup*.64)discard;
            float edge=smoothstep(.91,.995,vUv.y)*(.35+.65*noise(vUv*vec2(70,3)+seed));
            float glint=pow(max(dot(n,normalize(eye+lightDirection)),0.),120.);
            vec3 reflection=mix(waterColor*.35,rimColor*.8,.35+.65*max(n.y,0.));
            vec3 result=mix(behind*.84+waterColor*.07,reflection,fresnel*.65);
            result+=lightColor*(glint*2.5*intensity+edge*.75);
            float alpha=(.36+fresnel*.42+edge*.23)*smoothstep(0.,.045,age)*(1.-smoothstep(.73,1.,t));
            gl_FragColor=vec4(result,alpha);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
        transparent: true, side: THREE.DoubleSide, depthWrite: false,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, mobile ? 64 : 96, 20), material);
      mesh.visible = false; mesh.frustumCulled = false; this.group.add(mesh);
      this.sheets.push({ mesh, age: 0, duration: 1, origin: new THREE.Vector3(), angle: 0, spread: 1, radius: 1, speed: 1, lift: 1, seed: 0 });
    }
  }

  emit(point: THREE.Vector3, direction: THREE.Vector2, power: number, kind: 'sweep' | 'impact' = 'sweep') {
    power = THREE.MathUtils.clamp(power, .2, 1);
    const radius = .65 + power * .65, speed = 2.2 + power * 5.6, lift = 2.5 + power * 5.8;
    const angle = Math.atan2(direction.y, direction.x), crown = kind === 'impact';
    const spread = crown ? Math.PI * 2 : 2.05 + power * .55;
    const sheet = this.sheets[this.sheetCursor++ % this.sheets.length];
    Object.assign(sheet, { age: 0, duration: Math.min(1.28, lift * 2 / GRAVITY), angle, spread, radius, speed: crown ? speed * .58 : speed, lift, seed: Math.random() * 100 });
    sheet.origin.copy(point); sheet.origin.y = SURFACE; sheet.mesh.visible = true;
    sheet.mesh.material.uniforms.duration.value = sheet.duration; sheet.mesh.material.uniforms.seed.value = sheet.seed;
    // A moving swipe transfers horizontal momentum; a planted hand/foot displaces a volume.
    if (crown) this.waves.disturb(point.x, point.z, -.20 - power * .18, radius, .85);
    else this.waves.push(point.x, point.z, direction.x, direction.y, 2.6 + power * 3.6, radius, .30 + power * .65, .95);
    const number = Math.round(130 + power * 290);
    for (let i = 0; i < number; i++) {
      const a = angle + (Math.random() - .5) * spread;
      const ring = Math.random() * radius * .45;
      const velocity = speed * (.34 + Math.random() * .75) * (crown ? .7 : 1);
      const up = lift * (.35 + Math.random() * .72);
      // A few large elongated globs lead, many fine droplets trail the sheet.
      const size = .010 + Math.pow(Math.random(), 4) * (.030 + power * .028);
      this.addDrop(point.x + Math.cos(a) * ring, SURFACE + .06, point.z + Math.sin(a) * ring,
        Math.cos(a) * velocity, up, Math.sin(a) * velocity, size);
    }
    this.stats.lastPower = power; this.stats.lastDirection = [direction.x, direction.y]; this.stats.lastRadius = radius;
    this.updateSheets(0); this.writeInstances();
  }

  private addDrop(x: number, y: number, z: number, vx: number, vy: number, vz: number, radius: number) {
    const p = this.drops[this.cursor++ % this.drops.length];
    p.position.set(x, y, z); p.velocity.set(vx, vy, vz); p.radius = radius; p.life = p.maxLife = 2.8;
    p.mass = radius ** 3; this.stats.emitted++;
  }

  private updateSheets(delta: number) {
    let active = 0;
    for (const sheet of this.sheets) {
      if (!sheet.mesh.visible) continue;
      sheet.age += delta;
      if (sheet.age >= sheet.duration) { sheet.mesh.visible = false; continue; }
      active++;
      const t = sheet.age, p = sheet.mesh.geometry.attributes.position, uv = sheet.mesh.geometry.attributes.uv;
      const arcHeight = Math.max(0, sheet.lift * t - .5 * GRAVITY * t * t);
      for (let i = 0; i < p.count; i++) {
        const u = uv.getX(i), q = uv.getY(i), angle = sheet.angle + (u - .5) * sheet.spread;
        const scallop = Math.sin(u * 22 + sheet.seed) * .045 + Math.sin(u * 47 + sheet.seed) * .025;
        const finger = Math.pow(Math.max(0, Math.sin(u * 39 + sheet.seed)), 6) * .14;
        const radius = sheet.radius * .24 + q * (sheet.radius * .4 + sheet.speed * t) * (1 + scallop + finger * q);
        const lift = arcHeight * Math.sin(q * Math.PI * .54) * (1 + scallop * .6 + finger * q * .4);
        p.setXYZ(i, sheet.origin.x + Math.cos(angle) * radius,
          SURFACE + .015 + lift, sheet.origin.z + Math.sin(angle) * radius);
      }
      p.needsUpdate = true; sheet.mesh.geometry.computeVertexNormals();
      sheet.mesh.material.uniforms.age.value = t;
    }
    this.stats.activeSheets = active;
  }

  update(delta: number) {
    // Keep flight/reentry independent of render framerate, including throttled phones.
    this.accumulator += Math.min(delta, .05);
    while (this.accumulator >= 1 / 120) { this.stepDrops(1 / 120); this.accumulator -= 1 / 120; }
    this.updateSheets(delta); this.writeInstances();
  }

  private stepDrops(dt: number) {
    const landings: { x: number; z: number; weight: number; vx: number; vz: number; energy: number }[] = [];
    for (const p of this.drops) {
      if (p.life <= 0) continue;
      p.life -= dt;
      const drag = Math.exp(-dt * (.18 + .006 / p.radius)); p.velocity.multiplyScalar(drag); p.velocity.y -= GRAVITY * dt;
      p.position.addScaledVector(p.velocity, dt); this.stats.maxHeight = Math.max(this.stats.maxHeight, p.position.y);
      // Rocks/columns occupy the entire splash range; reflect and dissipate outward motion.
      for (const obstacle of this.obstacles) {
        const dx = p.position.x - obstacle.x, dz = p.position.z - obstacle.z, distance = Math.hypot(dx, dz);
        if (distance >= obstacle.radius + p.radius || distance < .001) continue;
        const nx = dx / distance, nz = dz / distance, inward = p.velocity.x * nx + p.velocity.z * nz;
        p.position.x = obstacle.x + nx * (obstacle.radius + p.radius); p.position.z = obstacle.z + nz * (obstacle.radius + p.radius);
        if (inward < 0) { p.velocity.x -= inward * nx * 1.3; p.velocity.z -= inward * nz * 1.3; p.velocity.y *= .7; this.stats.obstacleHits++; }
      }
      if (p.position.y <= SURFACE) {
        this.stats.landed++; p.life = 0;
        // Group nearby impacts; a fan returning to the pool becomes a broad secondary splash.
        let landing = landings.find(l => Math.hypot(l.x - p.position.x, l.z - p.position.z) < .7);
        if (!landing) { landing = { x: p.position.x, z: p.position.z, weight: 0, vx: 0, vz: 0, energy: 0 }; landings.push(landing); }
        landing.weight += p.mass; landing.vx += p.velocity.x * p.mass; landing.vz += p.velocity.z * p.mass;
        landing.energy += p.mass * p.velocity.lengthSq();
      }
    }
    // Limit queued forces without losing a landing to thousands of individual splats.
    landings.sort((a, b) => b.energy - a.energy);
    for (const l of landings.slice(0, 5)) {
      const energy = Math.min(1, Math.sqrt(l.energy) * 2.2), vx = l.vx / l.weight, vz = l.vz / l.weight;
      this.waves.push(l.x, l.z, vx, vz, Math.min(2.8, Math.hypot(vx, vz) * .45), .4 + energy * .55, .035 + energy * .22, .16 + energy * .65);
      // Small upward secondary jets are born only for substantial landing energy.
      if (energy > .22 && this.count < this.drops.length * .85) for (let i = 0; i < 3; i++) {
        const angle = Math.random() * Math.PI * 2;
        this.addDrop(l.x, SURFACE + .045, l.z, Math.cos(angle) * energy * 1.6, .65 + energy * 1.6, Math.sin(angle) * energy * 1.6, .014 + energy * .014);
      }
    }
  }

  private writeInstances() {
    let count = 0;
    for (const p of this.drops) {
      if (p.life <= 0) continue;
      const stretch = Math.min(2.6, 1 + p.velocity.length() * .12);
      this.dummy.position.copy(p.position); this.direction.copy(p.velocity).normalize();
      this.dummy.quaternion.setFromUnitVectors(this.up, this.direction);
      this.dummy.scale.set(p.radius / Math.sqrt(stretch), p.radius * stretch, p.radius / Math.sqrt(stretch));
      this.dummy.updateMatrix(); this.droplets.setMatrixAt(count++, this.dummy.matrix);
    }
    this.count = count; this.droplets.count = count; this.droplets.instanceMatrix.needsUpdate = true; this.stats.activeDrops = count;
  }

  dispose() {
    this.droplets.geometry.dispose(); (this.droplets.material as THREE.Material).dispose();
    for (const sheet of this.sheets) { sheet.mesh.geometry.dispose(); sheet.mesh.material.dispose(); }
    this.group.removeFromParent();
  }
}
