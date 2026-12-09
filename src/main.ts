import './style.css';
import { Experience } from './scene/experience';
import type { LightPreset } from './scene/atmosphere';

const $=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const canvas=$<HTMLCanvasElement>('scene');
const dialog=$<HTMLDialogElement>('about');
let experience:Experience;
let uiHidden=false;

function status(text:string){$('status').textContent=text;}
function toggleInterface(){uiHidden=!uiHidden;$('interface').classList.toggle('ui-hidden',uiHidden);$('interface').inert=uiHidden;$('restore-ui').hidden=!uiHidden;if(uiHidden)$('restore-ui').focus();else $('hide-ui').focus();}
function updatePause(){
  const paused=experience.paused;$('motion-toggle').setAttribute('aria-label',paused?'Resume motion':'Pause motion');
  $('motion-toggle').setAttribute('aria-pressed',String(paused));
  $('pause-icon').innerHTML=paused?'<path d="m7 4 8 6-8 6Z"/>':'<path d="M7 5v10M13 5v10"/>';
  $('interaction-hint').textContent=paused?'A moment of stillness.':'Swipe to throw water. Hold, then release.';
  $<HTMLButtonElement>('splash-trigger').disabled=paused;
}
function selectLight(light:LightPreset){
  experience.setLight(light);
  document.querySelectorAll<HTMLButtonElement>('[data-light]').forEach(button=>{const active=button.dataset.light===light;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));});
  status(`${{lilac:'Lilac hour',ember:'Afterglow',moon:'Blue hush'}[light]} lighting selected.`);
}
function togglePause(){experience.setPaused(!experience.paused);updatePause();status(experience.paused?'Motion paused.':'Motion resumed.');}
function changeView(){experience.setView(experience.view+1);$('view-label').textContent=['01 / THE COURTYARD','02 / THE WATERLINE','03 / THE ARCADE'][experience.view];status(['Courtyard viewpoint.','Waterline viewpoint.','Arcade viewpoint.'][experience.view]);}

$('about-open').addEventListener('click',()=>dialog.showModal());
$('about-close').addEventListener('click',()=>dialog.close());
dialog.addEventListener('click',event=>{if(event.target===dialog){const bounds=dialog.getBoundingClientRect();if(event.clientX<bounds.left||event.clientX>bounds.right||event.clientY<bounds.top||event.clientY>bounds.bottom)dialog.close();}});
$('retry').addEventListener('click',()=>location.reload());
canvas.addEventListener('sceneready',()=>{$('loading').classList.add('loaded');setTimeout(()=>$('loading').hidden=true,1200);status('The courtyard is ready. Swipe the water to throw a splash, or press K.');},{once:true});

try{
  experience=new Experience(canvas);updatePause();
  document.querySelectorAll<HTMLButtonElement>('[data-light]').forEach(button=>button.addEventListener('click',()=>selectLight(button.dataset.light as LightPreset)));
  $('splash-trigger').addEventListener('click',()=>{experience.kick();status('Water kicked into a splash.');});
  $('motion-toggle').addEventListener('click',togglePause);$('view-toggle').addEventListener('click',changeView);
  $('hide-ui').addEventListener('click',toggleInterface);$('restore-ui').addEventListener('click',toggleInterface);
  document.addEventListener('keydown',event=>{
    if(dialog.open||event.altKey||event.metaKey||event.ctrlKey)return;
    const target=event.target as HTMLElement;
    if(target.matches('input,textarea,select,[contenteditable="true"]'))return;
    if(event.code==='Space'&&target.tagName!=='BUTTON'&&target.tagName!=='A'){event.preventDefault();togglePause();}
    if(event.key.toLowerCase()==='h')toggleInterface();
    if(event.key.toLowerCase()==='v')changeView();
    if(event.key.toLowerCase()==='k'&&!event.repeat)experience.kick();
    if(['1','2','3'].includes(event.key))selectLight((['lilac','ember','moon'] as const)[Number(event.key)-1]);
  });
  // Read-only diagnostics and explicit physics controls for local verification.
  if(import.meta.env.DEV){Object.assign(window,{__stillwater:experience});}
  if(import.meta.hot)import.meta.hot.dispose(()=>experience.dispose());
}catch(error){
  console.error('Unable to initialize the courtyard:',error);$('loading').hidden=true;$('fallback').hidden=false;$('interface').hidden=true;
}
