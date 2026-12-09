import * as THREE from 'three';
import type { Obstacle } from './architecture';

export const WATER_SIZE = 96;
export const WATER_DEPTH = .26;
export const FIXED_STEP = 1 / 120;
const MAX_IMPULSES = 16;
type Force = { footprint: THREE.Vector4; motion: THREE.Vector4 };

/** Nonlinear shallow water: depth and two horizontal velocities, plus advected foam.
 * Rusanov finite-volume fluxes conserve water between cells. Reflective solid faces,
 * positive depth, capped flow speed, and a fixed CFL-safe timestep bound fast gestures.
 * Airborne water is handled separately by SplashSystem and feeds back on reentry.
 */
export class WaveField {
  readonly resolution: number;
  private read: THREE.WebGLRenderTarget;
  private write: THREE.WebGLRenderTarget;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private material: THREE.ShaderMaterial;
  private accumulator = 0;
  private pending: Force[] = [];
  readonly mask: THREE.DataTexture;

  constructor(private renderer: THREE.WebGLRenderer, obstacles: Obstacle[], resolution = 512) {
    this.resolution = resolution;
    const options = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, stencilBuffer: false };
    this.read = new THREE.WebGLRenderTarget(resolution, resolution, options); this.write = this.read.clone();
    const data = new Uint8Array(resolution * resolution * 4);
    for (let y = 0; y < resolution; y++) for (let x = 0; x < resolution; x++) {
      const wx = ((x + .5) / resolution - .5) * WATER_SIZE, wz = (.5 - (y + .5) / resolution) * WATER_SIZE;
      const solid = obstacles.some(o => (wx - o.x) ** 2 + (wz - o.z) ** 2 < o.radius ** 2) || Math.hypot(wx, wz) > WATER_SIZE / 2 - 1.5;
      data[(y * resolution + x) * 4] = solid ? 255 : 0; data[(y * resolution + x) * 4 + 3] = 255;
    }
    this.mask = new THREE.DataTexture(data, resolution, resolution, THREE.RGBAFormat); this.mask.needsUpdate = true;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        previous: { value: this.read.texture }, mask: { value: this.mask }, texel: { value: 1 / resolution },
        dt: { value: FIXED_STEP }, cell: { value: WATER_SIZE / resolution },
        impulses: { value: Array.from({ length: MAX_IMPULSES }, () => new THREE.Vector4()) },
        motion: { value: Array.from({ length: MAX_IMPULSES }, () => new THREE.Vector4()) }, count: { value: 0 },
      },
      vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}',
      fragmentShader: /* glsl */`
        varying vec2 vUv;
        uniform sampler2D previous,mask;
        uniform float texel,dt,cell;
        uniform vec4 impulses[16],motion[16];uniform int count;
        const float depth=${WATER_DEPTH.toFixed(2)},g=9.81;
        vec3 state(vec2 p,vec3 center,vec2 axis){
          if(texture2D(mask,p).r>.5)return vec3(center.x,center.yz*(vec2(1.)-2.*axis));
          return texture2D(previous,p).rgb;
        }
        vec3 conserved(vec3 s){float h=max(.035,depth+s.x);return vec3(h,s.yz*h);}
        vec3 flux(vec3 s,vec2 axis){
          float h=max(.035,depth+s.x),v=dot(s.yz,axis);
          return vec3(h*v,h*s.yz*v+axis*(.5*g*h*h));
        }
        vec3 face(vec3 a,vec3 b,vec2 axis){
          float c=max(abs(dot(a.yz,axis))+sqrt(g*max(.035,depth+a.x)),abs(dot(b.yz,axis))+sqrt(g*max(.035,depth+b.x)));
          return .5*(flux(a,axis)+flux(b,axis)-c*(conserved(b)-conserved(a)));
        }
        void main(){
          if(texture2D(mask,vUv).r>.5){gl_FragColor=vec4(0.);return;}
          vec4 center=texture2D(previous,vUv);
          vec3 l=state(vUv-vec2(texel,0),center.rgb,vec2(1,0));
          vec3 r=state(vUv+vec2(texel,0),center.rgb,vec2(1,0));
          vec3 b=state(vUv-vec2(0,texel),center.rgb,vec2(0,1));
          vec3 t=state(vUv+vec2(0,texel),center.rgb,vec2(0,1));
          vec3 q=conserved(center.rgb)-dt/cell*(face(center.rgb,r,vec2(1,0))-face(l,center.rgb,vec2(1,0))+face(center.rgb,t,vec2(0,1))-face(b,center.rgb,vec2(0,1)));
          float h=clamp(q.x,.035,1.46);vec2 velocity=q.yz/max(h,.08)*exp(-.65*dt);
          float foam=texture2D(previous,clamp(vUv-center.gb*dt/${WATER_SIZE.toFixed(1)},vec2(0.),vec2(1.))).a*exp(-.72*dt);
          float compression=max(0.,-(r.y-l.y+t.z-b.z)/(2.*cell));
          foam+=smoothstep(.7,3.0,compression)*smoothstep(.12,.5,length(center.gb))*dt*1.8;
          float elevation=h-depth;
          for(int i=0;i<16;i++){
            if(i>=count)break;
            vec2 offset=(vUv-impulses[i].xy)*${WATER_SIZE.toFixed(1)}/impulses[i].z;
            float d2=dot(offset,offset),envelope=exp(-d2*1.8);
            if(motion[i].w>.5){
              // Lift the leading edge and pull a trough behind a moving hand/foot.
              vec2 direction=normalize(motion[i].xy+vec2(.00001));
              elevation+=dot(offset,direction)*envelope*impulses[i].w*2.3;
              velocity+=motion[i].xy*envelope;
            }else{
              elevation+=impulses[i].w*(1.-2.*d2)*exp(-d2*2.);
              velocity+=offset*envelope*abs(impulses[i].w)*5.;
            }
            foam+=motion[i].z*envelope;
          }
          float speed=length(velocity);velocity*=min(1.,6.5/max(speed,.001));
          float edge=min(min(vUv.x,1.-vUv.x),min(vUv.y,1.-vUv.y));
          float absorb=mix(exp(-5.*dt),1.,smoothstep(.018,.09,edge));
          gl_FragColor=vec4(clamp(elevation,-.225,1.2)*absorb,velocity*absorb,clamp(foam,0.,1.));
        }`,
      depthTest: false, depthWrite: false,
    });
    this.scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material));
    const previous = renderer.getRenderTarget(), clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    renderer.setClearColor(0, 0); for (const target of [this.read, this.write]) { renderer.setRenderTarget(target); renderer.clear(); }
    renderer.setClearColor(clear, alpha); renderer.setRenderTarget(previous);
  }
  get texture() { return this.read.texture; }
  private enqueue(x: number, z: number, strength: number, radius: number, motion: THREE.Vector4) {
    if (this.pending.length >= MAX_IMPULSES) return;
    this.pending.push({ footprint: new THREE.Vector4(x / WATER_SIZE + .5, .5 - z / WATER_SIZE, Math.max(.3, radius), strength), motion });
  }
  disturb(x: number, z: number, strength = .085, radius = .6, foam = 0) {
    this.enqueue(x, z, strength, radius, new THREE.Vector4(0, 0, foam, 0));
  }
  push(x: number, z: number, directionX: number, directionZ: number, speed: number, radius: number, strength: number, foam = .65) {
    const length = Math.hypot(directionX, directionZ) || 1;
    this.enqueue(x, z, strength, radius, new THREE.Vector4(directionX / length * speed, -directionZ / length * speed, foam, 1));
  }
  update(delta: number) {
    this.accumulator += Math.min(delta, .05);
    const previous = this.renderer.getRenderTarget();
    while (this.accumulator + 1e-8 >= FIXED_STEP) {
      this.material.uniforms.previous.value = this.read.texture; this.material.uniforms.count.value = this.pending.length;
      this.pending.forEach((force, i) => { this.material.uniforms.impulses.value[i].copy(force.footprint); this.material.uniforms.motion.value[i].copy(force.motion); }); this.pending = [];
      this.renderer.setRenderTarget(this.write); this.renderer.render(this.scene, this.camera);
      [this.read, this.write] = [this.write, this.read]; this.accumulator -= FIXED_STEP;
    }
    this.renderer.setRenderTarget(previous);
  }
  /** Diagnostic GPU readback; texture y is opposite world z. */
  sample(x: number, z: number) {
    const px = THREE.MathUtils.clamp(Math.floor((x / WATER_SIZE + .5) * this.resolution), 0, this.resolution - 1);
    const py = THREE.MathUtils.clamp(Math.floor((.5 - z / WATER_SIZE) * this.resolution), 0, this.resolution - 1);
    const buffer = new Uint16Array(4); this.renderer.readRenderTargetPixels(this.read, px, py, 1, 1, buffer);
    const value = Array.from(buffer, v => THREE.DataUtils.fromHalfFloat(v));
    return { height: value[0], velocity: Math.hypot(value[1], value[2]), velocityX: value[1], velocityZ: -value[2], foam: value[3] };
  }
  dispose() { this.read.dispose(); this.write.dispose(); this.mask.dispose(); this.material.dispose(); this.scene.traverse(o => { if (o instanceof THREE.Mesh) o.geometry.dispose(); }); }
}
