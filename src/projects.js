import {defaults,clamp} from './core.js'
import {$,active,text,palette,toast} from './ui.js'
const checkboxes=['onlyView','showMosaic','showTrack','showDem']
const values=['mode','palette','rate','alpha','height']
const index=(i,n)=>Number.isInteger(i)&&i>=0&&i<n
const interval=(a,n)=>Array.isArray(a)&&a.length===2&&a.every(i=>index(i,n))&&a[0]<=a[1]
function valid(el,val){
 if(el.tagName==='SELECT')return Array.from(el.options).some(opt=>opt.value===val&&!opt.disabled)
 return Number.isFinite(val)&&val>=+el.min&&val<=+el.max
}
export function settings(view){
 const o=structuredClone(defaults)
 if(!view)return o
 const n=view.n
 if(!Number.isInteger(n)||n<=0||!view.o)throw Error('Invalid project settings')
 for(const key of Object.keys(o)){
  const el=$(key),v=view.o[key]
  if(!el||!valid(el,v))continue
  o[key]=key==='denoise'?Math.round(v):v
 }
 o.picks=(Array.isArray(view.o.picks)?view.o.picks:[]).filter(a=>index(a?.i,n)&&Number.isFinite(a.d)&&a.d>0&&a.d<2000)
 o.exclude=(Array.isArray(view.o.exclude)?view.o.exclude:[]).filter(a=>interval(a,n))
 return o
}
export function contactFeatures(s){
 return s.contacts.map(m=>({type:'Feature',geometry:{type:'Point',coordinates:m.xy},properties:{
  kind:'contact',name:m.name,file:s.name,ping:m.i,frame:s.raw.frame[m.i],elapsed_s:s.raw.time[m.i],ground_m:m.g,bottom_m:m.bed,bearing_deg:m.bearing
 }}))
}
export function restore(s,v,panels){
 if(!v)return
 const n=s.raw.n
 if(index(v.i,n))s.i=v.i
 if(Number.isFinite(v.zoom))s.zoom=clamp(v.zoom,.5,8)
 if(interval(v.selection,n))s.selection=v.selection
 for(const k of values)if(valid($(k),v[k]))$(k).value=v[k]
 for(const k of checkboxes)if(typeof v[k]==='boolean')$(k).checked=v[k]
 for(const [cls,btn] of [['mapOnly','fullMap'],['scanOnly','fullScan']]){
  document.body.classList.toggle(cls,v.layout===cls);active(btn,v.layout===cls)
 }
 for(const f of v.contacts){
  const xy=f.geometry?.coordinates,a=f.properties
  if(!Array.isArray(xy)||xy.length!==2||!xy.every(Number.isFinite)||Math.abs(xy[0])>180||Math.abs(xy[1])>90||!index(a?.ping,n))continue
  s.contacts.push({name:String(a.name||'Contact').slice(0,70),xy,i:a.ping,g:Number.isFinite(a.ground_m)?a.ground_m:null,bed:a.bottom_m,bearing:a.bearing_deg})
 }
 panels.restore(v.panels)
 text('factor',$('height').value+'×')
 for(const k of ['in','out','scale'])$(k).disabled=['primary','down'].includes($('mode').value)
 palette()
}
export async function saveProject(s,id,map,panels){
 const btn=$('saveProject')
 btn.disabled=true
 try{
  const view={list:!$('contactPanel').hidden,i:s.i,n:s.raw.n,o:s.o,zoom:s.zoom,selection:s.selection,map:map.snapshot(),panels:panels.snapshot(),
   layout:['scanOnly','mapOnly'].find(cls=>document.body.classList.contains(cls))||'both'}
  for(const k of checkboxes)view[k]=$(k).checked
  for(const k of values)view[k]=$(k).type==='range'?+$(k).value:$(k).value
  const limits=view.onlyView?s.slice:s.selection||[0,s.raw.n-1]
  const saved=await window.__TAURI__.core.invoke('save_project',{id,view,contacts:contactFeatures(s),limits,o:s.o})
  if(saved)toast('Project saved')
 }catch(e){toast(String(e))}
 finally{btn.disabled=false}
}
