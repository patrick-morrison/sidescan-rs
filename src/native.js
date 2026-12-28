import {tiff} from './core.js'
import {$,show,toast} from './ui.js'
const invoke=(...args)=>window.__TAURI__.core.invoke(...args)
let serial=0
export function newHandle(){
 const id=++serial
 return {id,terminate(){this.closed=true;invoke('release_log',{id})}}
}
function unpack(buf,full){
 const len=new DataView(buf).getUint32(0,true)
 const info=JSON.parse(new TextDecoder().decode(new Uint8Array(buf,4,len)))
 const {n,mx,my}=info
 let off=(4+len+7)&~7
 const raw=full?info:null,p={mx,my}
 function read(obj,fields,ArrayType=Float64Array){
  for(const key of fields.split(' ')){
   obj[key]=new ArrayType(buf,off,n);off+=obj[key].byteLength
  }
 }
 if(full)read(raw,'time frame pos range depth course speed lon lat edge strength temperature')
 read(p,'bed turn dist along lon lat heading');read(p,'flag good usable',Uint8Array)
 if(off!==buf.byteLength)throw Error('Unexpected survey metadata length.')
 return {raw,p}
}
export async function request(handle,op,o,g,revision){
 if(!handle||handle.closed)throw Error('Closed')
 const id=handle.id,ask=async(name,args={})=>{
  let b
  try{b=await invoke(name,{id,o,...args})}catch(e){throw Error(String(e))}
  if(handle.closed)throw Error('Closed')
  return b
 }
 if(op==='preview')return unpack(await ask('preview_log'),true)
 if(op==='load')return unpack(await ask('read_log',{ticket:g.file.ticket}),true)
 if(op==='adjust'){
  handle.lines=null
  return unpack(await ask('recompute',{revision}),false)
 }
 if(op==='scan'){
  const {w,h,mode,range,centre=0,rows}=g
  // Cache only the visible pings and a short margin. Return each new line
  // once even if it spans several screen rows at this zoom level.
  const key=JSON.stringify([w,mode,range,centre,o.auto,o.gain,o.contrast,o.denoise,o.outer,o.side])
  const useCache=g.mpp!==undefined
  if(useCache&&handle.key!==key){handle.key=key;handle.lines=null}
  const lines=useCache?(handle.lines??=new Map()):new Map()
  const need=[...new Set(rows)].filter(i=>i>=0&&!lines.has(i))
  if(need.length){
   const b=await ask('waterfall',{g:{w,range,mode,centre,rows:need}})
   need.forEach((ping,i)=>lines.set(ping,new Uint8Array(b,i*w,w).slice()))
  }
  const bytes=new Uint8Array(w*h)
  for(let y=0;y<h;y++)if(rows[y]>=0)bytes.set(lines.get(rows[y]),y*w)
  if(useCache&&lines.size>Math.max(1024,h*2)){
   const keep=new Set(rows)
   for(const idx of lines.keys())if(!keep.has(idx))lines.delete(idx)
  }
  return {bytes}
 }
 const bytes=new Uint8Array(await ask('raster',{g}))
 if(op==='tif'){
  if(!bytes.some(Boolean))throw Error('No coverage here. Check the extent and processing filters.')
  return {bytes:tiff(g,bytes),cells:bytes.reduce((n,v)=>n+(v!==0),0)}
 }
 return {bytes,cells:bytes.some(Boolean)}
}
export function connect(load,progress,busy){
 const browse=(kind='files')=>invoke('pick_log',{kind}).catch(e=>toast(String(e)))
 $('browseLog').onclick=$('open').onclick=()=>browse()
 $('browseFolder').onclick=$('addFolder').onclick=()=>browse('folder')
 $('importGPX').onclick=()=>browse('gpx')
 window.dragHint=b=>show('drop',b)
 window.readProgress=progress
 let queue=Promise.resolve()
 window.receiveLog=()=>{
  queue=queue.then(async()=>{
   // A cloud provider can take minutes to supply a project or log header.
   // Only show a preflight indicator when the operation is perceptible.
   const timer=setTimeout(()=>busy('Checking files and linked recordings…'),220)
   let batch
   try{batch=await invoke('pending_log')}
   finally{clearTimeout(timer);busy()}
   if(batch)await load(batch.files,batch.project)
  }).catch(e=>toast(String(e)))
 }
 window.addEventListener('keydown',e=>{
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s'){e.preventDefault();if(!$('modal').open)$('saveProject').click()}
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='o'){e.preventDefault();browse()}
 })
 window.addEventListener('error',e=>toast(e.message))
 window.addEventListener('unhandledrejection',e=>{if(e.reason?.message!=='Closed')toast(String(e.reason))})
 window.receiveLog()
}
