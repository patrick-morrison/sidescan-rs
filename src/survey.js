import {bounds,tiff} from './core.js'
import {$,show,text,on,active} from './ui.js'

export const limits=t=>t.onlyView?t.slice:t.selection||[0,t.raw.n-1]
export function extent(s,includeGPX=false){
 let box
 function add(a,b,c,d){
  box=box?[Math.min(a,box[0]),Math.min(b,box[1]),Math.max(c,box[2]),Math.max(d,box[3])]:[a,b,c,d]
 }
 for(const t of s.tracks)if(t.visible){
  const b=bounds(t,...limits(t));if(b)add(...b)
 }
 if(includeGPX){
  for(const line of s.lines)if(line.visible)for(const part of line.parts)for(const {xy:[x,y]} of part)add(x,y,x,y)
  for(const m of s.contacts)if(!m.track)add(...m.xy,...m.xy)
 }
 return box
}
export function state(){
 const s={tracks:[],lines:[],contacts:[],tool:'',current:null}
 // The waterfall edits the selected record directly. Other passes keep their
 // own navigation, masks, clock, gain and worker while switching views.
 for(const field of ['raw','p','o','name','demo','selection','zoom','i','slice','onlyView']){
  Object.defineProperty(s,field,{get:()=>s.current?.[field],set:v=>{if(s.current)s.current[field]=v}})
 }
 return s
}
export function overlapping(a,b){
 return a&&b&&a[0]<=b[2]&&a[2]>=b[0]&&a[1]<=b[3]&&a[3]>=b[1]
}
// Request each independent grid in the same geographic extent. Zero is
// NoData. Average only actual observations and bound large export buffers.
export async function composite(s,g,request,exporting){
 const entries=s.tracks.filter(t=>t.visible&&overlapping(t.box,g.bbox)).map(t=>{
  const [lo,hi]=limits(t)
  const tone=g.o?{auto:g.o.auto,gain:g.o.gain,contrast:g.o.contrast}:{}
  return ()=>request('map',{...g,lo,hi,o:{...t.o,...tone}},t.worker)
 })
 const n=g.w*g.h
 let bytes,counts,sums
 const batch=n>2500000?1:3
 for(let i=0;i<entries.length;i+=batch){
  const results=await Promise.all(entries.slice(i,i+batch).map(fn=>fn()))
  for(const item of results){
   if(!item.cells)continue
   if(!bytes){bytes=item.bytes;continue}
   if(!counts){
    counts=new Uint16Array(n);sums=new Uint32Array(n)
    for(let j=0;j<n;j++)if(bytes[j]){counts[j]=1;sums[j]=bytes[j]}
   }
   const b=item.bytes
   for(let j=0;j<n;j++)if(b[j]){counts[j]++;sums[j]+=b[j]}
  }
 }
 if(counts)for(let j=0;j<n;j++)if(counts[j])bytes[j]=Math.round(sums[j]/counts[j])
 if(!exporting)return {bytes:bytes||new Uint8Array(n),cells:!!bytes}
 if(!bytes)throw Error('No mosaic in this area. Check visible tracks and time filters.')
 return {bytes:tiff(g,bytes),cells:bytes.reduce((n,v)=>n+(v!==0),0)}
}
export function trackPanel(s,select,redraw,remove){
 function toggle(b){
  show('trackPanel',b);active('tracks',b)
  if(b){show('timePanel',false);show('layerList',false);render()}
 }
 function render(){
  text('trackCount',s.tracks.length+s.lines.length)
  const rows=$('trackRows')
  rows.replaceChildren()
  for(const t of [...s.tracks,...s.lines]){
   const row=document.createElement('div'),check=document.createElement('input')
   row.className='surveyLine'
   check.type='checkbox';check.checked=t.visible;check.setAttribute('aria-label','Show '+t.name)
   check.onchange=()=>{t.visible=check.checked;redraw()}
   const btn=document.createElement('button')
   btn.textContent=t.name;btn.title=t.name
   btn.className=t===s.current?'active':'plain'
   btn.onclick=()=>{t.visible=true;select(t);render()}
   const del=document.createElement('button')
   del.className='square';del.textContent='×';del.title='Remove '+t.name
   del.onclick=()=>{if(confirm('Remove '+t.name+' from this project? Contact coordinates will be kept.')){remove(t);render()}}
   row.append(check,btn,del);rows.append(row)
  }
 }
 on('tracks',()=>toggle($('trackPanel').hidden))
 on('allTracks',()=>{for(const t of [...s.tracks,...s.lines])t.visible=true;render();redraw(true)})
 on('onlyTrack',()=>{for(const t of [...s.tracks,...s.lines])t.visible=t===s.current;render();redraw(true)})
 document.addEventListener('pointerdown',e=>{if(!$('trackPanel').contains(e.target)&&!$('tracks').contains(e.target))toggle(false)})
 return {render,toggle}
}
export async function dropped(dt){
 const items=Array.from(dt.items||[]),files=Array.from(dt.files||[])
 const entries=items.map(i=>i.webkitGetAsEntry?.()).filter(Boolean)
 if(!entries.some(e=>e.isDirectory))return files
 const out=[]
 async function walk(entry,folder){
  if(entry.name.startsWith('.'))return
  if(entry.isFile){
   if(/\.(sl[23]|gpx)$/i.test(entry.name)||!folder&&/\.geojson$/i.test(entry.name))out.push(await new Promise((r,j)=>entry.file(r,j)))
   return
  }
  const reader=entry.createReader()
  while(true){
   const chunk=await new Promise((r,j)=>reader.readEntries(r,j))
   if(!chunk.length)return
   for(const e of chunk)await walk(e,true)
  }
 }
 for(const e of entries)await walk(e,false)
 return out
}
