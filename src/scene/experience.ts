import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createArchitecture } from './architecture';
import { createAtmosphere, type LightPreset } from './atmosphere';
import { WaveField, WATER_SIZE } from './waves';
import { createWater } from './water';
import { SplashSystem } from './splashes';

type Gesture = { pointerId: number; start: number; previous: number; point: THREE.Vector3; direction: THREE.Vector2; distance: number; speed: number; lastEmission: number };

export class Experience {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(43, 1, .1, 180);
  readonly controls: OrbitControls;
  readonly waves: WaveField;
  readonly architecture: ReturnType<typeof createArchitecture>;
  readonly atmosphere: ReturnType<typeof createAtmosphere>;
  readonly water: ReturnType<typeof createWater>;
  readonly splashes: SplashSystem;
  paused = false;
  ready = false;
  time = 0;
  view = 0;
  private frame = 0;
  private previous = 0;
  private lastDrop = 0;
  private resizeObserver: ResizeObserver;
  private cleanup: (() => void)[] = [];
  private raycaster = new THREE.Raycaster();
  private plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -.035);
  private hit = new THREE.Vector3();
  private pointer = new THREE.Vector2();
  private pointers = new Set<number>();
  private gesture: Gesture | null = null;
  private transition: { position: THREE.Vector3; target: THREE.Vector3 } | null = null;
  private reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private running = true;

  constructor(private canvas: HTMLCanvasElement) {
    const mobile = innerWidth < 760;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    if (!this.renderer.extensions.has('EXT_color_buffer_float')) throw new Error('Floating-point rendering is unavailable.');
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, mobile ? 1.5 : 1.75));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping; this.renderer.toneMappingExposure = .88;
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.camera.position.set(1.4, 3.5, 30);
    this.controls = new OrbitControls(this.camera, canvas); this.controls.target.set(0, 4.8, -3);
    this.controls.enableDamping = true; this.controls.dampingFactor = .055; this.controls.enablePan = false;
    this.controls.minDistance = 25; this.controls.maxDistance = 33.1; this.controls.minAzimuthAngle = -.32; this.controls.maxAzimuthAngle = .32;
    this.controls.minPolarAngle = 1.36; this.controls.maxPolarAngle = 1.72; this.controls.rotateSpeed = .33; this.controls.zoomSpeed = .6;
    this.controls.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
    this.controls.update();
    this.architecture = createArchitecture(this.scene);
    this.waves = new WaveField(this.renderer, this.architecture.obstacles, mobile ? 384 : 512);
    this.water = createWater(this.scene, this.waves, mobile);
    this.atmosphere = createAtmosphere(this.scene, this.renderer);
    this.splashes = new SplashSystem(this.scene, this.waves, this.architecture.obstacles, this.water.material, mobile);
    this.paused = this.reducedMotion;
    this.resizeObserver = new ResizeObserver(() => this.resize()); this.resizeObserver.observe(canvas);
    this.resize(); this.bindPointer();
    this.on(document, 'visibilitychange', () => { this.previous = 0; this.cancelGesture(); });
    this.on(window, 'blur', () => this.cancelGesture());
    this.on(canvas, 'webglcontextlost', (event) => { event.preventDefault(); this.running = false; cancelAnimationFrame(this.frame); document.getElementById('fallback')!.hidden = false; });
    this.on(canvas, 'webglcontextrestored', () => location.reload());
    this.frame = requestAnimationFrame(this.animate);
  }
  private on(target: EventTarget, name: string, fn: EventListener, capture = false) {
    target.addEventListener(name, fn, capture); this.cleanup.push(() => target.removeEventListener(name, fn, capture));
  }
  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.renderer.setSize(rect.width, rect.height, false); this.camera.aspect = rect.width / rect.height;
    this.camera.fov = this.camera.aspect < .8 ? 58 : 43; this.camera.updateProjectionMatrix(); this.water.resize(rect.width, rect.height);
  }
  private waterHit(event: PointerEvent, occlusion = false) {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    if (!this.raycaster.ray.intersectPlane(this.plane, this.hit) || Math.abs(this.hit.x) > WATER_SIZE / 2 - 2 || Math.abs(this.hit.z) > WATER_SIZE / 2 - 2) return false;
    if (this.architecture.obstacles.some(o => (this.hit.x - o.x) ** 2 + (this.hit.z - o.z) ** 2 < (o.radius + .15) ** 2)) return false;
    if (occlusion) {
      const solid = this.raycaster.intersectObject(this.architecture.group, true)[0];
      if (solid && solid.distance < this.raycaster.ray.origin.distanceTo(this.hit) - .1) return false;
    }
    return true;
  }
  private bindPointer() {
    // Capture phase decides whether this is water play before OrbitControls handles it.
    this.on(this.canvas, 'pointerdown', ((event: PointerEvent) => {
      this.pointers.add(event.pointerId); this.transition = null;
      // OrbitControls swaps rotate/pan when Shift is held; swap its mapping back for this shortcut.
      this.controls.mouseButtons.LEFT = event.shiftKey ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
      if (this.pointers.size > 1) { this.gesture = null; this.controls.enableRotate = true; return; }
      if (this.paused || event.button !== 0 || event.shiftKey || !this.waterHit(event, true)) return;
      this.controls.enableRotate = false; this.canvas.setPointerCapture(event.pointerId); this.canvas.style.cursor = 'crosshair';
      const now = performance.now();
      this.gesture = { pointerId: event.pointerId, start: now, previous: now, point: this.hit.clone(), direction: new THREE.Vector2(0, -1), distance: 0, speed: 0, lastEmission: now };
      // Pressing displaces a palm-sized depression; releasing or sweeping throws its water.
      this.waves.disturb(this.hit.x, this.hit.z, -.17, .85, .18); this.lastDrop = now;
    }) as EventListener, true);
    this.on(this.canvas, 'pointermove', ((event: PointerEvent) => {
      const gesture = this.gesture;
      if (!gesture || event.pointerId !== gesture.pointerId || this.paused || !this.waterHit(event)) return;
      const now = performance.now(), elapsed = Math.max(.008, (now - gesture.previous) / 1000);
      const dx = this.hit.x - gesture.point.x, dz = this.hit.z - gesture.point.z, distance = Math.hypot(dx, dz);
      if (distance < .025) return;
      const speed = Math.min(24, distance / elapsed); gesture.speed = speed; gesture.direction.set(dx / distance, dz / distance);
      // Resample the swept path spatially so a quick mouse event cannot leave holes in the wake.
      const steps = Math.min(7, Math.max(1, Math.ceil(distance / .48)));
      const power = THREE.MathUtils.clamp(speed / 15, .12, 1);
      for (let i = 1; i <= steps; i++) {
        const ratio = i / steps, weight = Math.min(1.5, distance / steps / .48);
        this.waves.push(gesture.point.x + dx * ratio, gesture.point.z + dz * ratio, dx, dz,
          (.55 + power * 3.5) * weight, .48 + power * .48, (.09 + power * .42) * weight, (.25 + power * .5) * weight);
      }
      if (speed > 1.8 && now - gesture.lastEmission > 105) {
        this.splashes.emit(this.hit, gesture.direction, power, 'sweep'); gesture.lastEmission = now;
      }
      gesture.distance += distance; gesture.point.copy(this.hit); gesture.previous = now; this.lastDrop = now;
    }) as EventListener, true);
    this.on(window, 'pointerup', ((event: PointerEvent) => {
      const gesture = this.gesture;
      if (gesture?.pointerId === event.pointerId && !this.paused) {
        const held = (performance.now() - gesture.start) / 1000;
        if (gesture.distance < .4) this.splashes.emit(gesture.point, gesture.direction, Math.min(1, .56 + held * .42), 'impact');
        else if (performance.now() - gesture.lastEmission > 70) this.splashes.emit(gesture.point, gesture.direction, Math.max(.25, Math.min(1, gesture.speed / 15)), 'sweep');
        this.lastDrop = performance.now(); this.gesture = null;
      }
      this.pointers.delete(event.pointerId); this.controls.enableRotate = true; this.canvas.style.cursor = 'grab';
    }) as EventListener, true);
    this.on(window, 'pointercancel', () => this.cancelGesture(), true);
    this.on(this.canvas, 'lostpointercapture', ((event: PointerEvent) => { if (this.gesture?.pointerId === event.pointerId) this.cancelGesture(); }) as EventListener);
    this.on(this.canvas, 'wheel', () => { this.transition = null; });
  }
  private cancelGesture() { this.gesture = null; this.pointers.clear(); this.controls.enableRotate = true; this.canvas.style.cursor = 'grab'; }

  /** Keyboard/button equivalent of a forceful foot sweep, in the visible foreground. */
  kick() {
    if (this.paused) return;
    this.raycaster.setFromCamera(new THREE.Vector2(-.12, -.48), this.camera);
    if (!this.raycaster.ray.intersectPlane(this.plane, this.hit)) return;
    if (this.architecture.obstacles.some(o => (this.hit.x - o.x) ** 2 + (this.hit.z - o.z) ** 2 < (o.radius + 1) ** 2)) this.hit.set(0, .035, 12);
    this.splashes.emit(this.hit, new THREE.Vector2(.84, -.54).normalize(), 1, 'sweep'); this.lastDrop = performance.now();
  }
  setLight(preset: LightPreset) { this.atmosphere.setPreset(preset); }
  setPaused(value: boolean) { this.paused = value; if (value) this.cancelGesture(); }
  setView(index: number) {
    this.cancelGesture(); this.view = index % 3;
    const views = [{ p: [1.4, 3.5, 30], t: [0, 4.8, -3] }, { p: [-.7, 1.35, 26.5], t: [0, 4.2, -4] }, { p: [8, 4, 27.5], t: [0, 4.8, -4] }];
    const view = views[this.view]; this.transition = { position: new THREE.Vector3(...view.p), target: new THREE.Vector3(...view.t) };
    if (this.reducedMotion) { this.camera.position.copy(this.transition.position); this.controls.target.copy(this.transition.target); this.transition = null; this.controls.update(); }
  }
  private animate = (timestamp: number) => {
    if (!this.running) return;
    this.frame = requestAnimationFrame(this.animate);
    if (document.hidden) { this.previous = 0; return; }
    const delta = this.previous ? Math.min((timestamp - this.previous) / 1000, .05) : 1 / 60; this.previous = timestamp;
    if (this.transition) {
      const blend = 1 - Math.exp(-delta * 2.4); this.camera.position.lerp(this.transition.position, blend); this.controls.target.lerp(this.transition.target, blend);
      if (this.camera.position.distanceTo(this.transition.position) < .015) this.transition = null;
    }
    this.controls.update();
    if (!this.paused) {
      this.time += delta; this.splashes.update(delta); this.waves.update(delta); this.architecture.updateCloth(this.time);
    }
    this.water.update(this.time); this.atmosphere.update(delta, this.water.material);
    // Splash refraction samples this pass; hide it here to avoid framebuffer feedback.
    this.splashes.group.visible = false; this.water.renderRefraction(this.renderer, this.camera); this.splashes.group.visible = true;
    this.renderer.render(this.scene, this.camera);
    if (!this.ready) { this.ready = true; this.canvas.dispatchEvent(new Event('sceneready')); }
  };
  dispose() {
    this.running = false; cancelAnimationFrame(this.frame); this.resizeObserver.disconnect(); this.cleanup.forEach(fn => fn()); this.controls.dispose();
    this.splashes.dispose(); this.waves.dispose(); this.architecture.dispose(); this.water.dispose(); this.water.mesh.dispose();
    this.scene.traverse(o => { if (o instanceof THREE.Mesh || o instanceof THREE.Points) { o.geometry.dispose(); (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m.dispose()); } }); this.renderer.dispose();
  }
}
