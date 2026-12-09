import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { WaveField, WATER_SIZE } from './waves';

// A small directional wave spectrum sits on top of the simulated impulse field.
// Analytic slopes keep fine wavelets crisp without a noisy normal-map lookup.
const waveSpectrum = /* glsl */`
  vec3 wave(vec2 p,vec2 direction,float k,float amplitude,float speed,float phase){
    float a=dot(p,direction)*k-time*speed+phase;
    return vec3(sin(a)*amplitude,direction*cos(a)*k*amplitude);
  }
  vec3 windWaves(vec2 p){
    vec2 warp=p+vec2(sin(p.y*.63-time*.18),cos(p.x*.51+time*.21))*.26;
    vec3 w=wave(warp,vec2(.94,.342),2.2,.028,1.24,0.0);
    w+=wave(warp,vec2(-.36,.933),3.4,.021,1.6,1.3);
    w+=wave(warp,vec2(.64,-.768),5.8,.019,2.1,2.7);
    w+=wave(warp,vec2(.13,.991),10.5,.0105,2.7,1.2);
    w+=wave(warp,vec2(-.82,.572),15.8,.0055,3.15,3.8);
    w+=wave(warp,vec2(.72,.694),22.0,.0025,3.8,.4);
    w+=wave(warp,vec2(-.41,-.912),31.4,.001,4.4,2.1);
    return w*.48;
  }
`;

export function createWater(scene: THREE.Scene, waves: WaveField, mobile: boolean) {
  const floorMaterial = new THREE.MeshStandardMaterial({ color: '#c6d3da', roughness: .87 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(WATER_SIZE, WATER_SIZE), floorMaterial);
  floor.rotation.x = -Math.PI / 2; floor.position.y = -.225; floor.receiveShadow = true; scene.add(floor);
  const refraction = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: true });
  const shader = {
    name: 'StillwaterSurface',
    uniforms: {
      tDiffuse: { value: null }, color: { value: new THREE.Color() }, textureMatrix: { value: new THREE.Matrix4() },
      heightmap: { value: null }, mask: { value: waves.mask }, time: { value: 0 }, texel: { value: 1 / waves.resolution },
      refraction: { value: null }, floorColor: { value: new THREE.Color('#c6d3da') }, waterColor: { value: new THREE.Color('#174e65') },
      lightColor: { value: new THREE.Color('#d4f5ff') }, lightDirection: { value: new THREE.Vector3(-.24, .51, -.82).normalize() },
      rimColor: { value: new THREE.Color('#bba9ff') }, intensity: { value: 1 }, rippleGain: { value: 1.25 },
    },
    vertexShader: /* glsl */`
      uniform mat4 textureMatrix;uniform sampler2D heightmap;uniform float time,rippleGain;
      varying vec4 vMirror,vScreen;varying vec3 vWorld;varying vec2 vUv;
      ${waveSpectrum}
      void main(){
        vUv=uv;vec3 p=position;
        vec3 base=(modelMatrix*vec4(p,1.)).xyz;
        p.z+=max(-.19,texture2D(heightmap,uv).r*rippleGain+windWaves(base.xz).x);
        vMirror=textureMatrix*vec4(position,1.);
        vWorld=(modelMatrix*vec4(p,1.)).xyz;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
        vScreen=gl_Position;
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D tDiffuse,heightmap,mask,refraction;
      uniform float time,texel,intensity,rippleGain;
      uniform vec3 floorColor,waterColor,lightColor,lightDirection,rimColor;
      varying vec4 vMirror,vScreen;varying vec3 vWorld;varying vec2 vUv;
      #include <common>
      ${waveSpectrum}
      float waterSpecular(vec3 n,vec3 v,vec3 l,float alpha){
        vec3 h=normalize(v+l);
        float nv=max(dot(n,v),.001),nl=max(dot(n,l),.001),nh=max(dot(n,h),.001);
        float a2=alpha*alpha,d=nh*nh*(a2-1.0)+1.0;
        float distribution=a2/(PI*d*d);
        float k=alpha*.5;
        float visibility=(nv/(nv*(1.-k)+k))*(nl/(nl*(1.-k)+k));
        float fresnel=.0204+.9796*pow(1.-max(dot(h,v),0.),5.);
        return distribution*visibility*fresnel/(4.*nv);
      }
      float foamHash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
      float foamNoise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(foamHash(i),foamHash(i+vec2(1,0)),f.x),mix(foamHash(i+vec2(0,1)),foamHash(i+vec2(1,1)),f.x),f.y);}
      void main(){
        float left=texture2D(heightmap,vUv-vec2(texel,0)).r;
        float right=texture2D(heightmap,vUv+vec2(texel,0)).r;
        float front=texture2D(heightmap,vUv-vec2(0,texel)).r;
        float back=texture2D(heightmap,vUv+vec2(0,texel)).r;
        vec2 slope=vec2(right-left,front-back)*rippleGain*1.65/(2.0*texel*${WATER_SIZE.toFixed(1)});
        vec3 wind=windWaves(vWorld.xz);
        slope+=wind.yz;
        vec3 normal=normalize(vec3(-slope.x,1.,-slope.y));
        vec3 view=normalize(cameraPosition-vWorld);
        float facing=max(dot(normal,view),.001);
        float fresnel=.0204+.9796*pow(1.-facing,5.);
        // Planar reflections break into wave facets rather than a vertical sine smear.
        vec2 projected=vMirror.xy/vMirror.w;
        float distanceToEye=length(cameraPosition-vWorld);
        vec2 distort=normal.xz*(.019+.07/max(distanceToEye,3.0));
        distort.y*=.58;
        vec2 reflectedUV=clamp(projected+distort,vec2(.002),vec2(.998));
        vec3 reflection=texture2D(tDiffuse,reflectedUV).rgb;
        vec2 screen=vScreen.xy/vScreen.w*.5+.5;
        vec3 floorSample=texture2D(refraction,clamp(screen+normal.xz*.013,vec2(.001),vec2(.999))).rgb;
        vec3 absorption=exp(-vec3(3.1,1.25,.77)*(.26/max(view.y,.14)));
        float h=texture2D(heightmap,vUv).r;
        float curvature=(left+right+front+back-4.*h)/(texel*${WATER_SIZE.toFixed(1)});
        float focusedLight=clamp(-curvature*2.2,0.,.24);
        vec3 transmitted=floorSample*absorption*.7+waterColor*(1.-absorption)*.19;
        transmitted+=lightColor*focusedLight*.14;
        // Theatrical broad sources produce bright broken highlights across the waves.
        float roughness=.075+clamp(length(fwidth(normal))*.18,0.,.09);
        float sun=waterSpecular(normal,view,lightDirection,roughness)*2.4;
        float rim=waterSpecular(normal,view,normalize(vec3(.55,.42,-.72)),roughness)*1.1;
        float reflectance=clamp(.18+fresnel*.82,0.,.985);
        vec3 result=mix(transmitted,reflection*1.12,reflectance);
        result+=lightColor*sun*intensity+rimColor*rim*intensity;
        // Entrained air is carried by the simulated flow and dissipates after a splash.
        vec4 flow=texture2D(heightmap,vUv);
        vec2 foamPoint=vWorld.xz-vec2(flow.g,-flow.b)*.07;
        float grain=foamNoise(foamPoint*18.)*.55+foamNoise(foamPoint*43.)*.45;
        float foam=smoothstep(.13,.76,flow.a)*smoothstep(.17,.72,grain+flow.a*.23);
        float crest=smoothstep(.18,.6,h)*smoothstep(.3,1.1,length(slope));
        vec3 bubbles=lightColor*(.65+grain*.32)+rimColor*.12;
        result=mix(result,bubbles,clamp(foam*.85+crest*.18,0.,.93));
        gl_FragColor=vec4(result,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  };
  const water = new Reflector(new THREE.PlaneGeometry(WATER_SIZE, WATER_SIZE, mobile ? 256 : 384, mobile ? 256 : 384), {
    textureWidth: mobile ? 768 : 1536, textureHeight: mobile ? 768 : 1024, clipBias: .003, shader, multisample: 0,
  });
  water.rotation.x = -Math.PI / 2; water.position.y = .035; scene.add(water);
  const material = water.material as THREE.ShaderMaterial;
  material.uniforms.mask.value = waves.mask; material.uniforms.refraction.value = refraction.texture;
  function update(time: number) {
    material.uniforms.heightmap.value = waves.texture; material.uniforms.time.value = time;
    floorMaterial.color.copy(material.uniforms.floorColor.value);
  }
  function renderRefraction(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
    const previous = renderer.getRenderTarget(); water.visible = false;
    renderer.setRenderTarget(refraction); renderer.render(scene, camera); renderer.setRenderTarget(previous); water.visible = true;
  }
  function resize(width: number, height: number) {
    const scale = mobile ? .7 : 1;
    refraction.setSize(Math.round(width * scale), Math.round(height * scale));
    water.getRenderTarget().setSize(Math.round(width * scale), Math.round(height * scale));
  }
  function dispose() { refraction.dispose(); floor.geometry.dispose(); floorMaterial.dispose(); }
  return { mesh: water, material, update, renderRefraction, resize, dispose };
}
