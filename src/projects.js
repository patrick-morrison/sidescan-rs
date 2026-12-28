import {limits} from './survey.js'
import {lineFeature,restoreLine,validXY} from './gpx.js'
import {defaults,clamp} from './core.js'
import {$,active,text,palette,toast,save} from './ui.js'
const checkboxes=['showMosaic','showTrack','showDem','showWaypoints']
const values=['palette','rate','alpha','height']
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
export async function identity(file){
 const n=file.size,k=Math.min(4096,n)
 let h=0xcbf29ce484222325n
 for(const pos of [0,Math.floor((n-k)/2),n-k]){
  for(const v of new Uint8Array(await file.slice(pos,pos+k).arrayBuffer()))h=BigInt.asUintN(64,(h^BigInt(v))*0x100000001b3n)
 }
 return n+'-'+h.toString(16).padStart(16,'0')
}
export function normalise(v){
 if(v.version===1)v={...v,version:2,tracks:[{...v,key:'legacy'}],current:'legacy'}
 if(v.version!==2||!Array.isArray(v.tracks)||!Array.isArray(v.contacts))throw Error('Unsupported project')
 const keys=new Set()
 for(const t of v.tracks){
  if(typeof t.key!=='string'||!t.key||keys.has(t.key)||typeof t.identity!=='string')throw Error('Invalid project source')
  keys.add(t.key);settings(t)
 }
 return v
}
export async function matchProject(file,logs){
 const doc=JSON.parse(await file.text())
 if(doc.type!=='FeatureCollection'||!doc.sidescan||!Array.isArray(doc.features))throw Error('Choose a sidescan project')
 const v=normalise({...doc.sidescan,contacts:doc.features.filter(f=>f.geometry?.type==='Point'||f.properties?.kind==='gpx')})
 const pool=new Map()
 for(const log of logs)pool.set(await identity(log),log)
 const files=v.tracks.map(t=>pool.get(t.identity))
 if(files.includes(undefined)){
  const missing=v.tracks.filter((t,i)=>!files[i]).map(t=>String(t.source).split(/[\\/]/).pop())
  throw Object.assign(Error('Choose the original recordings'),{missing})
 }
 return {files,project:v}
}
export function contactFeatures(s){
 return s.contacts.map(m=>{
  const t=s.tracks.find(t=>t.key===m.track)
  const {xy,track,i,g,bed,bearing,...meta}=m
  return {type:'Feature',geometry:{type:'Point',coordinates:xy},properties:{
   ...meta,kind:'contact',file:t?.name||m.file,track,ping:i,frame:t?.raw.frame[i],elapsed_s:t?.raw.time[i],ground_m:g,bottom_m:bed,bearing_deg:bearing
  }}
 })
}
export function restoreTrack(t,v){
 if(!v)return
 const n=t.raw.n
 if(v.n!==n)throw Error('Ping count differs for '+t.name)
 if(index(v.i,n))t.i=v.i
 if(Number.isFinite(v.zoom))t.zoom=clamp(v.zoom,.5,8)
 if(interval(v.selection,n))t.selection=v.selection
 if(interval(v.slice,n))t.slice=v.slice
 if(['raw','flat','primary','secondary','down'].includes(v.mode))t.mode=v.mode
 t.onlyView=!!v.onlyView;t.visible=v.visible!==false
}
export function restore(s,v,panels){
 if(!v)return
 for(const k of values)if(valid($(k),v[k]))$(k).value=v[k]
 for(const k of checkboxes)if(typeof v[k]==='boolean')$(k).checked=v[k]
 for(const [cls,btn] of [['mapOnly','fullMap'],['scanOnly','fullScan']]){
  document.body.classList.toggle(cls,v.layout===cls);active(btn,v.layout===cls)
 }
 for(const f of v.contacts){
  const a=f.properties
  if(a?.kind==='gpx'){s.lines.push(restoreLine(f));continue}
  const xy=f.geometry?.coordinates
  if(!validXY(xy)||!a)continue
  const t=s.tracks.find(t=>t.key===(a.track??(v.current==='legacy'?'legacy':null)))
  const attached=t&&index(a.ping,t.raw.n)
  const meta={}
  for(const k of ['file','cmt','desc','sym','type','src','ele','time','sog','watertemp','tempunits','sogunits'])if(typeof a[k]==='string')meta[k]=a[k]
  s.contacts.push({...meta,name:String(a.name||'Contact'),xy:xy.slice(0,2),track:attached?t.key:null,i:attached?a.ping:null,g:attached&&Number.isFinite(a.ground_m)?a.ground_m:null,bed:a.bottom_m,bearing:a.bearing_deg})
 }
 panels.restore(v.panels);text('factor',$('height').value+'×');palette()
}
export async function saveProject(s,map,panels,job){
 const btn=$('saveProject')
 btn.disabled=true
 try{
  const view={version:2,list:!$('contactPanel').hidden,current:s.current?.key,tracks:s.tracks.map(t=>({
    key:t.key,source:t.name,visible:t.visible,i:t.i,n:t.raw.n,o:structuredClone(t.o),zoom:t.zoom,selection:t.selection,onlyView:t.onlyView,slice:t.slice,mode:t.mode
   })),map:map.snapshot(),panels:panels.snapshot(),layout:['scanOnly','mapOnly'].find(cls=>document.body.classList.contains(cls))||'both'}
  for(const k of checkboxes)view[k]=$(k).checked
  for(const k of values)view[k]=$(k).type==='range'?+$(k).value:$(k).value
  const contacts=[...contactFeatures(s),...s.lines.map(lineFeature)]
  if(DESKTOP){
   const tracks=s.tracks.map(t=>({id:t.worker.id,o:t.o,limits:limits(t)}))
   const saved=await window.__TAURI__.core.invoke('save_project',{view,contacts,tracks})
   if(saved)toast('Project saved')
  }else{
   const requests=s.tracks.map(async(t,i)=>{
    const [lo,hi]=limits(t)
    const [{features},hash]=await Promise.all([job('footprints',{lo,hi,o:t.o,name:t.name,key:t.key},t.worker),identity(t.file)])
    view.tracks[i].identity=hash
    return features
   })
   const features=(await Promise.all(requests)).flat().concat(contacts)
   const blob=new Blob([JSON.stringify({type:'FeatureCollection',sidescan:view,features})],{type:'application/geo+json'})
   if(blob.size>128*1024*1024)throw Error('Project exceeds 128 MB')
   await save(blob,'Survey.geojson')
  }
 }catch(e){toast(String(e))}
 finally{btn.disabled=false}
}
