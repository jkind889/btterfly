import * as THREE from 'three';

export const lightPresets = {
  lilac: { skyTop: '#52b3d3', skyBottom: '#a8dce7', key: '#e0f6ff', fill: '#c0c0e6', rim: '#c4b3ff', floor: '#c6d3da', water: '#174e65', sun: 5.4, ambient: 1.0, exposure: .93, intensity: 1.2, position: [-22, 18, 24] },
  ember: { skyTop: '#924c72', skyBottom: '#ffb27a', key: '#ff9b51', fill: '#8367ae', rim: '#f99fb3', floor: '#d1afbf', water: '#493851', sun: 7.1, ambient: .53, exposure: .91, intensity: 2.0, position: [-19, 12, -5] },
  moon: { skyTop: '#101b3b', skyBottom: '#487b9d', key: '#b8daff', fill: '#7773b8', rim: '#74baff', floor: '#7a9ab1', water: '#0b2e4b', sun: 3.7, ambient: .4, exposure: .79, intensity: 1.0, position: [-8, 22, -10] },
} as const;
export type LightPreset = keyof typeof lightPresets;

export function createAtmosphere(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
  const skyMaterial = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, toneMapped: false,
    uniforms: { top: { value: new THREE.Color(lightPresets.lilac.skyTop) }, bottom: { value: new THREE.Color(lightPresets.lilac.skyBottom) } },
    vertexShader: 'varying vec3 vWorld;void main(){vWorld=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `
      uniform vec3 top,bottom;varying vec3 vWorld;
      void main(){
        vec3 dir=normalize(vWorld);float h=dir.y;
        vec3 color=mix(bottom,top,smoothstep(-.1,.68,h));
        float lightHaze=pow(max(dot(dir,normalize(vec3(-.7,.27,-.42))),0.),12.);
        color+=vec3(.24,.33,.36)*lightHaze;
        gl_FragColor=vec4(color,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 24), skyMaterial));
  const hemi = new THREE.HemisphereLight('#c2e9fa', '#8588a9', 1.0); scene.add(hemi);
  const bounce = new THREE.DirectionalLight('#acb9dc', 1.55); bounce.position.set(-3, -6, 13); scene.add(bounce);
  const poolBounce = new THREE.PointLight('#bfdeef', 95, 48, 2); poolBounce.position.set(-4, 1.2, 10); scene.add(poolBounce);
  const key = new THREE.DirectionalLight(lightPresets.lilac.key, 5.4); key.position.set(-22, 18, 24); key.castShadow = true;
  key.shadow.mapSize.set(4096, 4096);
  Object.assign(key.shadow.camera, { left: -24, right: 24, top: 24, bottom: -24, near: .1, far: 85 });
  key.shadow.bias = -.00018; key.shadow.normalBias = .025; key.shadow.radius = 1.5;
  key.target.position.set(0, 1, -3); scene.add(key, key.target);
  const fill = new THREE.DirectionalLight(lightPresets.lilac.fill, .68); fill.position.set(12, 8, 18); scene.add(fill);
  const rim = new THREE.DirectionalLight(lightPresets.lilac.rim, 1.35); rim.position.set(1, 18, -22); scene.add(rim);
  scene.fog = new THREE.FogExp2('#8fbecf', .0025);
  let target: LightPreset = 'lilac';
  const color = new THREE.Color(), sunPosition = new THREE.Vector3();
  function setPreset(value: LightPreset) { target = value; }
  function update(delta: number, water: THREE.ShaderMaterial) {
    const preset = lightPresets[target], blend = 1 - Math.exp(-delta * 2.2);
    const lerpColor = (current: THREE.Color, hex: string) => current.lerp(color.set(hex), blend);
    lerpColor(skyMaterial.uniforms.top.value, preset.skyTop); lerpColor(skyMaterial.uniforms.bottom.value, preset.skyBottom);
    lerpColor(key.color, preset.key); lerpColor(fill.color, preset.fill); lerpColor(rim.color, preset.rim);
    lerpColor(bounce.color, preset.fill); bounce.intensity = THREE.MathUtils.lerp(bounce.intensity, target === 'lilac' ? 1.55 : .75, blend);
    lerpColor(poolBounce.color, preset.key); poolBounce.intensity = THREE.MathUtils.lerp(poolBounce.intensity, target === 'lilac' ? 95 : target === 'ember' ? 75 : 38, blend);
    key.intensity = THREE.MathUtils.lerp(key.intensity, preset.sun, blend);
    hemi.intensity = THREE.MathUtils.lerp(hemi.intensity, preset.ambient, blend);
    key.position.lerp(sunPosition.fromArray([...preset.position]), blend);
    renderer.toneMappingExposure = THREE.MathUtils.lerp(renderer.toneMappingExposure, preset.exposure, blend);
    lerpColor(water.uniforms.floorColor.value, preset.floor); lerpColor(water.uniforms.waterColor.value, preset.water);
    lerpColor(water.uniforms.lightColor.value, preset.key); lerpColor(water.uniforms.rimColor.value, preset.rim);
    water.uniforms.intensity.value = THREE.MathUtils.lerp(water.uniforms.intensity.value, preset.intensity, blend);
    // A broad reflected stage source, slightly below the key, spreads glints across the pool.
    water.uniforms.lightDirection.value.set(target === 'ember' ? -.37 : -.24, .51, -.82).normalize();
    (scene.fog as THREE.FogExp2).color.copy(skyMaterial.uniforms.bottom.value);
  }
  return { setPreset, update };
}
