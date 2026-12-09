import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const output=process.env.QA_OUTPUT_DIR||join(tmpdir(),'stillwater-browser-checks');

const port=5188;
const base=`http://127.0.0.1:${port}`;
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port',String(port),'--strictPort','--bypass-lock'],{stdio:'pipe'});
let serverLog='';server.stdout.on('data',data=>{serverLog+=data;});server.stderr.on('data',data=>{serverLog+=data;});
let browser;
const errors=[];
const results=[];
const check=(name,details)=>{results.push({name,passed:true,details});console.log(`PASS ${name}`,details??'');};

try{
  let serving=false;
  for(let i=0;i<100;i++){
    if(server.exitCode!==null)throw new Error(serverLog);
    try{const response=await fetch(base);if(response.ok){serving=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  assert(serving,'Verification server did not start.');
  await mkdir(output,{recursive:true});
  const channel=process.env.PLAYWRIGHT_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined);
  browser=await chromium.launch({channel,headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1});
  function captureErrors(page){page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});}
  captureErrors(page);
  await page.goto(base);
  await page.waitForFunction(()=>window.__stillwater?.ready);
  await page.waitForFunction(()=>document.getElementById('loading').hidden);
  assert.equal(await page.locator('#fallback').isVisible(),false);
  assert.match(await page.title(), /Stillwater/);
  assert(await page.getByRole('heading', {name:'After the water.',exact:true}).isVisible());
  assert.equal(await page.locator('vite-error-overlay').count(),0);
  check('Correct page, meaningful content, no framework overlay, WebGL initialized');
  await page.screenshot({path:join(output,'desktop.png')});

  // Exercise an isolated GPU field. This checks the actual shader, not a CPU copy.
  const physics=await page.evaluate(async()=>{
    const {WaveField}=await import('/src/scene/waves.ts');
    const app=window.__stillwater;app.setPaused(true);
    const field=new WaveField(app.renderer,[],256);
    const before=field.sample(0,0).height;
    field.disturb(0,0,.20,1.1);field.update(1/60);
    const initial=field.sample(0,0).height;
    let propagated=0;
    for(let i=0;i<150;i++){field.update(1/60);if(i%5===0)propagated=Math.max(propagated,Math.abs(field.sample(1.4,0).height));}
    for(let i=0;i<1050;i++)field.update(1/60);
    const settled=field.sample(0,0);
    field.dispose();
    return {before,initial,propagated,settled};
  });
  assert.equal(physics.before,0);
  assert(physics.initial>.04,'The impulse must displace the surface.');
  assert(physics.propagated>.002,'The disturbance must propagate away from its origin.');
  assert(Number.isFinite(physics.settled.height)&&Number.isFinite(physics.settled.velocity));
  assert(Math.abs(physics.settled.height)<physics.initial*.15,'The wave must lose energy over time.');
  check('GPU depth displacement, propagation, stability and damping',physics);

  const stress=await page.evaluate(async()=>{
    const {WaveField}=await import('/src/scene/waves.ts');
    const app=window.__stillwater;
    const field=new WaveField(app.renderer,[{x:0,z:0,radius:1}],192);
    field.disturb(0,0,.42,.95);field.update(1/60);
    const solid=field.sample(0,0).height;
    let maximum=0,finite=true;
    for(let step=0;step<360;step++){
      if(step%8===0){field.push(2,0,1,.3,6.2,1.1,.95,1);field.push(3.1,1.4,-1,-.6,6.2,1.1,.95,1);}
      field.update(1/60);
      if(step%10===0)for(const [x,z] of [[0,0],[1.2,0],[2,0],[3,1],[5,0]]){
        const sample=field.sample(x,z);maximum=Math.max(maximum,Math.abs(sample.height));
        finite=finite&&Number.isFinite(sample.height)&&Number.isFinite(sample.velocity);
      }
    }
    field.dispose();return {solid,maximum,finite};
  });
  assert.equal(stress.solid,0,'Solid obstacles must exclude water displacement.');
  assert(stress.finite&&stress.maximum<=1.201,'Repeated exaggerated impulses must stay bounded and finite.');
  check('Stone boundaries and sustained high-amplitude input',stress);

  const directional=await page.evaluate(async()=>{
    const {WaveField}=await import('/src/scene/waves.ts');
    const app=window.__stillwater, fields=[new WaveField(app.renderer,[],256),new WaveField(app.renderer,[],256)];
    fields.forEach(field=>field.push(0,0,1,0,5.2,1.3,.65,.9));
    fields.forEach(field=>field.update(1/60));
    const front=fields[0].sample(.8,0),rear=fields[0].sample(-.8,0),initial=fields[0].sample(0,0);
    for(let i=0;i<30;i++)fields[0].update(1/30);
    for(let i=0;i<120;i++)fields[1].update(1/120);
    const thirty=fields[0].sample(1,0),oneTwenty=fields[1].sample(1,0);
    const advected=fields[0].sample(1.3,0);
    fields.forEach(field=>field.dispose());return {front,rear,initial,thirty,oneTwenty,advected};
  });
  assert(directional.initial.velocityX>2,'A sweep must inject substantial directional momentum.');
  assert(directional.front.height>directional.rear.height+.1,'A sweep needs a raised leading ridge and a trailing depression.');
  assert(directional.advected.foam>.005,'Splash foam must be carried away from the impact.');
  assert(Math.abs(directional.thirty.height-directional.oneTwenty.height)<.001);
  assert(Math.abs(directional.thirty.velocityX-directional.oneTwenty.velocityX)<.001);
  check('Directional momentum, moving foam, and fixed-step consistency',directional);

  const curtains=await page.evaluate(()=>{
    const app=window.__stillwater,cloths=[];app.scene.traverse(mesh=>{if(mesh.name==='Pinned drapery')cloths.push(mesh)});
    const row=(mesh,start)=>{const p=mesh.geometry.attributes.position;return Array.from({length:27},(_,i)=>[p.getX(start+i),p.getY(start+i),p.getZ(start+i)]);};
    app.architecture.updateCloth(0);const before=cloths.map(mesh=>row(mesh,0));
    const hems=[];let minimumClearance=Infinity;
    for(let frame=0;frame<=120;frame++){
      app.architecture.updateCloth(frame/10);
      for(const mesh of cloths){const p=mesh.geometry.attributes.position;for(let i=0;i<p.count;i++)minimumClearance=Math.min(minimumClearance,p.getZ(i)+mesh.position.z);}
      hems.push(cloths.map(mesh=>row(mesh,27*40)));
    }
    const after=cloths.map(mesh=>row(mesh,0));
    const movement=Math.max(...hems.map(frame=>Math.hypot(...frame[0][13].map((v,i)=>v-hems[0][0][13][i]))));
    return {before,after,movement,minimumClearance,parents:cloths.map(mesh=>mesh.parent.name),rails:cloths.map(mesh=>mesh.parent.children.length)};
  });
  assert.equal(curtains.before.length,2);assert.deepEqual(curtains.before,curtains.after,'Curtain top edges must remain pinned.');
  assert(curtains.parents.every(name=>name==='Wall-mounted curtain rail')&&curtains.rails.every(count=>count>=16));
  assert(curtains.movement>1,'The loose hem must visibly billow by more than a meter.');
  assert(curtains.minimumClearance>.20,'The fabric must stay in front of its wall.');
  check('Wind-driven cloth, pinned attachment, and wall clearance',{hemTravel:curtains.movement,wallClearance:curtains.minimumClearance});

  const pausedTime=await page.evaluate(()=>window.__stillwater.time);
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(()=>window.__stillwater.time),pausedTime);
  await page.evaluate(()=>window.__stillwater.setPaused(false));
  await page.getByRole('button',{name:'Pause motion',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'Resume motion',exact:true}).getAttribute('aria-pressed'),'true');
  await page.getByRole('button',{name:'Resume motion',exact:true}).click();
  check('Pause and resume');

  // Verify actual pointer input: speed/direction change the splash, without rotating the camera.
  const cameraBefore=await page.evaluate(()=>window.__stillwater.camera.position.toArray());
  await page.mouse.move(600,680);await page.mouse.down();
  for(let i=1;i<=12;i++){await page.waitForTimeout(65);await page.mouse.move(600+i*16,680);}
  await page.mouse.up();
  const slow=await page.evaluate(()=>({...window.__stillwater.splashes.stats}));
  await page.mouse.move(600,680);await page.mouse.down();
  for(let i=1;i<=6;i++){await page.waitForTimeout(12);await page.mouse.move(600+i*40,680);}
  await page.mouse.up();
  const fast=await page.evaluate(()=>({...window.__stillwater.splashes.stats}));
  const cameraAfter=await page.evaluate(()=>window.__stillwater.camera.position.toArray());
  assert(fast.lastPower>slow.lastPower+.1,'A faster swipe must throw a stronger splash.');
  assert(fast.lastDirection[0]>.8&&fast.emitted>slow.emitted,'A swipe must throw water along the gesture.');
  assert(cameraAfter.every((v,i)=>Math.abs(v-cameraBefore[i])<.001),'Playing with the water must not orbit the camera.');
  assert(fast.activeSheets>0&&fast.activeDrops>200,'A sweep must produce sheets and substantial spray.');
  check('Slow/fast sweeps change force, directional spray, camera remains still',{slowPower:slow.lastPower,fastPower:fast.lastPower,drops:fast.activeDrops});
  await page.evaluate(()=>window.__stillwater.setPaused(true));
  await page.screenshot({path:join(output,'directional-splash.png')});
  const frozen=await page.evaluate(()=>({time:window.__stillwater.time,stats:{...window.__stillwater.splashes.stats}}));
  await page.waitForTimeout(150);
  assert.deepEqual(await page.evaluate(()=>({time:window.__stillwater.time,stats:{...window.__stillwater.splashes.stats}})),frozen);
  await page.evaluate(()=>window.__stillwater.setPaused(false));
  await page.mouse.move(720,690);await page.mouse.down();await page.waitForTimeout(650);await page.mouse.up();
  const hold=await page.evaluate(()=>({...window.__stillwater.splashes.stats}));assert(hold.lastPower>.8,'Holding then releasing should charge a substantial impact.');
  await page.getByRole('button',{name:'Make a splash',exact:false}).click();
  const kick=await page.evaluate(()=>({...window.__stillwater.splashes.stats}));assert.equal(kick.lastPower,1);
  await page.waitForFunction(()=>window.__stillwater.splashes.stats.maxHeight>2.5);
  await page.waitForTimeout(2200);
  const landed=await page.evaluate(()=>({...window.__stillwater.splashes.stats}));
  assert(landed.landed>kick.landed+100,'Spray must fall back into the water, not just fade out.');
  assert(landed.emitted>kick.emitted,'Landing water must produce secondary spray.');
  check('Hold/release, accessible kick, airborne gravity, return impacts, secondary spray, pause',{peakHeight:landed.maxHeight,landed:landed.landed});
  await page.keyboard.press('k');assert((await page.evaluate(()=>window.__stillwater.splashes.stats.emitted))>landed.emitted);

  const orbitBefore=await page.evaluate(()=>window.__stillwater.camera.position.toArray());
  await page.keyboard.down('Shift');await page.mouse.move(700,670);await page.mouse.down();await page.mouse.move(880,670,{steps:8});await page.mouse.up();await page.keyboard.up('Shift');await page.waitForTimeout(300);
  const orbitAfter=await page.evaluate(()=>window.__stillwater.camera.position.toArray());
  assert(Math.hypot(...orbitBefore.map((v,i)=>v-orbitAfter[i]))>.1,'Shift-drag must orbit even when it starts over water.');
  check('Shift-drag camera override');
  const collisions=await page.evaluate(async()=>{
    const {WaveField}=await import('/src/scene/waves.ts');const {SplashSystem}=await import('/src/scene/splashes.ts');
    const a=window.__stillwater;a.setPaused(true);const field=new WaveField(a.renderer,[{x:0,z:0,radius:1}],128);
    const spray=new SplashSystem(a.scene,field,[{x:0,z:0,radius:1}],a.water.material,true);
    spray.emit(a.camera.position.clone().set(-2,.035,0),{x:1,y:0},1);
    for(let i=0;i<200;i++){spray.update(1/120);field.update(1/120);}
    const stats={...spray.stats};spray.dispose();field.dispose();a.setPaused(false);return stats;
  });
  assert(collisions.obstacleHits>0,'Airborne water must collide with stone.');
  check('Airborne water collides with solid footprints',{contacts:collisions.obstacleHits});

  await page.getByRole('button',{name:'Afterglow',exact:true}).click();
  await page.waitForTimeout(2200);
  assert.equal(await page.getByRole('button',{name:'Afterglow',exact:true}).getAttribute('aria-pressed'),'true');
  await page.screenshot({path:join(output,'afterglow.png')});
  await page.getByRole('button',{name:'Blue hush',exact:true}).click();
  await page.waitForTimeout(2200);await page.screenshot({path:join(output,'blue-hour.png')});
  await page.keyboard.press('1');
  assert.equal(await page.getByRole('button',{name:'Lilac hour',exact:true}).getAttribute('aria-pressed'),'true');
  check('All three lighting presets and keyboard selection');

  await page.getByRole('button',{name:'Change viewpoint',exact:true}).click();
  await page.waitForTimeout(1300);
  assert.match(await page.locator('#view-label').textContent(),/WATERLINE/);
  await page.keyboard.press('v');assert.match(await page.locator('#view-label').textContent(),/ARCADE/);
  await page.keyboard.press('v');assert.match(await page.locator('#view-label').textContent(),/COURTYARD/);
  check('Viewpoint controls');
  await page.waitForTimeout(1600);
  await page.mouse.move(720,500);await page.mouse.wheel(0,12000);await page.waitForTimeout(300);
  const widest=await page.evaluate(()=>({distance:window.__stillwater.controls.getDistance(),limit:window.__stillwater.controls.maxDistance}));
  assert(widest.limit<=33.1&&widest.distance<=widest.limit+.001,'Wheel zoom-out must stop at the courtyard framing.');
  await page.screenshot({path:join(output,'maximum-zoom-out.png')});
  await page.mouse.wheel(0,-450);await page.waitForTimeout(300);
  const closer=await page.evaluate(()=>window.__stillwater.controls.getDistance());
  assert(closer<widest.distance-.5,'Moving closer should remain available.');
  await page.mouse.wheel(0,12000);await page.waitForTimeout(200);
  check('Camera zoom-out cap retains the ruins as the focal point',widest);


  await page.getByRole('button',{name:'Hide interface',exact:true}).click();
  assert.equal(await page.locator('#interface').evaluate(el=>el.inert),true);
  await page.getByRole('button',{name:'Show interface',exact:true}).click();
  await page.getByRole('button',{name:'The study',exact:false}).click();
  assert.equal(await page.locator('dialog').evaluate(el=>el.open),true);
  await page.keyboard.press('Escape');assert.equal(await page.locator('dialog').evaluate(el=>el.open),false);
  check('Interface hiding, accessible dialog and Escape');

  const mobile=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true});captureErrors(mobile);
  await mobile.goto(base);await mobile.waitForFunction(()=>window.__stillwater?.ready&&document.getElementById('loading').hidden);
  const touch=await mobile.context().newCDPSession(mobile);
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:115,y:600}]});
  for(let i=1;i<=6;i++){await mobile.waitForTimeout(25);await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:115+i*22,y:600}]});}
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  assert((await mobile.evaluate(()=>window.__stillwater.splashes.stats.emitted))>0,'A real touch swipe must launch water.');
  await mobile.evaluate(()=>window.__stillwater.setPaused(true));
  await mobile.screenshot({path:join(output,'mobile.png')});
  assert.equal(await mobile.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  const pinchBefore=await mobile.evaluate(()=>window.__stillwater.camera.position.toArray());
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:1,x:130,y:590}]});
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:1,x:130,y:590},{id:2,x:250,y:590}]});
  for(let i=1;i<=7;i++){await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{id:1,x:130-i*4,y:590-i*3},{id:2,x:250+i*4,y:590-i*3}]});await mobile.waitForTimeout(20);}
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  const pinchAfter=await mobile.evaluate(()=>({camera:window.__stillwater.camera.position.toArray(),gesture:window.__stillwater.gesture,rotate:window.__stillwater.controls.enableRotate}));
  assert(Math.hypot(...pinchBefore.map((v,i)=>v-pinchAfter.camera[i]))>.1);
  assert.equal(pinchAfter.gesture,null);assert.equal(pinchAfter.rotate,true);
  check('Two-finger pinch/orbit and gesture cleanup');
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:1,x:65,y:580},{id:2,x:325,y:580}]});
  for(let i=1;i<=8;i++){await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{id:1,x:65+i*13,y:580},{id:2,x:325-i*13,y:580}]});await mobile.waitForTimeout(20);}
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await mobile.waitForTimeout(200);
  const mobileFraming=await mobile.evaluate(()=>({distance:window.__stillwater.controls.getDistance(),fov:window.__stillwater.camera.fov}));
  assert(mobileFraming.distance<=33.101&&mobileFraming.fov===58,'Pinching out on a phone must keep the closer ruins framing.');
  check('Phone pinch-out cap and tighter portrait framing',mobileFraming);

  await mobile.tap('#view-toggle');assert.match(await mobile.locator('#view-label').textContent(),/WATERLINE/);
  await mobile.setViewportSize({width:320,height:700});
  assert.equal(await mobile.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  const controlBounds=await mobile.locator('.controls').boundingBox();assert(controlBounds.x+controlBounds.width<=320);
  await mobile.screenshot({path:join(output,'small-phone.png')});
  check('390 px / 320 px responsive layout and touch controls');

  const reduced=await browser.newPage({viewport:{width:1000,height:800},reducedMotion:'reduce'});captureErrors(reduced);
  await reduced.goto(base);await reduced.waitForFunction(()=>window.__stillwater?.ready);
  assert.equal(await reduced.evaluate(()=>window.__stillwater.paused),true);
  assert.equal(await reduced.getByRole('button',{name:'Resume motion',exact:true}).count(),1);
  check('Reduced-motion preference starts the environment paused');
  await reduced.close();await mobile.close();
  assert.deepEqual(errors,[],'The browser must not emit JavaScript or shader errors.');
  check('No browser or shader errors');
  await writeFile(join(output,'checks.json'),JSON.stringify({results,errors},null,2));
}finally{
  await browser?.close();server.kill('SIGTERM');
}
