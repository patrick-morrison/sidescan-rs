import {contacts} from './contacts.js'
import {panels} from './panels.js'
import {contactFeatures,settings,restore,saveProject} from './projects.js'
import {newHandle,request,connect} from './native.js'
import {viewRange,clamp,lower,rad,point,span,bounds,grid,csv,defaults,flags} from './core.js'
import {theme,$,text,active,show,on,toast,modal,save,clock,icon,context,palette,paint} from './ui.js'
import {chart} from './chart.js'
const s={o:structuredClone(defaults),slice:[0,0],contacts:[],i:0,zoom:1,tool:''}
const red='#ff8980',gold='#ffc06c',fmt=n=>n.toLocaleString('en-US')
const url=URL.createObjectURL(new Blob([WORKER],{type:'text/javascript'}))
let seq=0,worker,loading,token=0,pending=false,rendering=false,playback,drag,hover,scan,selectionStart
const calls=new Map()
function createWorker(){
 if(DESKTOP)return newHandle()
 const w=new Worker(url)
 w.onmessage=({data:m})=>{
  if(m.value!==undefined){$('progress').value=m.value;return}
  const c=calls.get(m.id);calls.delete(m.id)
  if(c)m.error?c.reject(Error(m.error)):c.resolve(m)
 }
 w.onerror=e=>{for(const c of calls.values())if(c.w===w)c.reject(Error(e.message||'Processing worker unavailable'))}
 return w
}
function end(w){
 w?.terminate()
 for(const [id,c] of calls)if(c.w===w){c.reject(Error('Closed'));calls.delete(id)}
}
function job(op,params={},w=worker){
 const id=++seq
 if(DESKTOP)return request(w,op,params.o||s.o,params,id)
 return new Promise((resolve,reject)=>{
  calls.set(id,{w,resolve,reject})
  w.postMessage({id,op,o:s.o,...params})
 })
}
const layout=panels()
const contactList=contacts(s,m=>{
 tool('')
 if(Number.isFinite(m.g)){
  if(['primary','down'].includes($('mode').value)){$('mode').value='flat';$('mode').onchange()}
  if(Math.abs(m.g)*s.zoom>viewRange(s.raw,m.i)*.95)s.zoom=1
 }
 seek(m.i);map.focus(m.xy)
},redrawMarks,geojson,(...args)=>download(...args))
const map=chart(s,job,seek,{locate,menu,click:pickAction,preview,distance,ruler,reticle})
on('saveProject',()=>{if(s.p&&!loading){pause();saveProject(s,worker.id,map,layout)}})
function busy(msg,cancel){
 show('loading',!!msg);text('message',msg||'');$('progress').removeAttribute('value')
 show('cancel',!!cancel);on('cancel',cancel)
}
function summary(){
 const {raw:r,p}=s
 active('period',!!s.selection||$('onlyView').checked)
 text('period',s.selection?'Filtered':$('onlyView').checked?'Following':'Time')
 let n=0,est=0,missing=0
 for(let i=0;i<r.n;i++){n+=p.usable[i];est+=p.flag[i]===3;missing+=!p.flag[i]}
 text('summary',fmt(r.n)+' pings  ·  '+(p.dist.at(-1)/1000).toFixed(2)+' km  ·  '+fmt(n)+' eligible'+(r.warn?' · Partial log':''))
 text('quality',fmt(est)+' echo picks · '+fmt(missing)+' without bottom · '+s.o.picks.length+' manual anchors. '+fmt(r.n-n)+' pings withheld from mosaic.')
 text('selection',(s.selection?'Selected '+clock(r.time[s.selection[0]])+' – '+clock(r.time[s.selection[1]])+'. ':'Shift-drag the depth profile to select a time interval. ')+s.o.exclude.length+' masked intervals.')
 $('exclude').disabled=!s.selection;$('undo').disabled=!s.o.picks.length
}
async function load(file,demo=false){
 if(!file)return
 pause()
 hideMenu()
 const options=settings(file.project)
 if(loading)end(loading)
 const w=loading=createWorker()
 let previewing=false
 function receive({raw:r,p},partial){
  if(w!==loading)return
  if(previewing&&partial&&r.n<=s.raw.n)return
  if(previewing){
   token++;w.lines=null
   s.raw=r;s.p=p
   summary();update();map.refresh()
  }else{
  for(const id of ['in','out','scale'])$(id).disabled=false
  end(worker);worker=w;token++;displaySpan=0
  if($('welcome'))show('welcome',false)
  if(DESKTOP)document.title=file.name
  Object.assign(s,{raw:r,p,o:structuredClone(options),name:file.name,demo,contacts:[],selection:null,zoom:1,slice:[0,r.n-1]})
  s.i=demo?589:Math.max(0,p.usable.findIndex((v,i)=>v&&i>=Math.min(120,r.n*.2)))
  $('mode').value='flat'
  for(const [key,ch] of [['primary',0],['down',2]])$('mode').querySelector('[value='+key+']').disabled=!r.channels[ch]
  $('onlyView').checked=false;show('timePanel',false);show('layerList',false)
  text('badge',demo?'EXCERPT':'SL2');text('name',demo?'Sample':file.name)
  $('name').title=demo?'Embedded sample · drop the full recording anywhere':file.name
  restore(s,file.project,layout)
  s.selected=null;$('find').value='';contactList.render()
  if(file.project)contactList.toggle(!!file.project.list)
  hover=null;scan=null;tool('');controls();summary();update();map.open(file.project?.map)
  }
  previewing=partial
  if(partial){
   $('loading').classList.add('stream')
   text('message',fmt(r.n)+' pings · reading from disk')
  }else if(r.warn)toast(r.warn)
  $('saveProject').disabled=partial
  $('tune').disabled=partial
  if(partial)show('processing',false)
 }
 $('loading').classList.remove('stream')
 busy((file.streaming?'Fetching cloud file · ':'Reading ')+(file.size/1e6).toFixed(0)+' MB',()=>{
  loading=null
  if(previewing){window.__TAURI__.core.invoke('cancel_read',{id:w.id});$('tune').disabled=false}
  else end(w)
  busy()
 })
 if(DESKTOP)window.sonarPreview=async id=>{
  if(id!==w.id||loading!==w)return
  try{receive(await job('preview',{},w),true)}catch(e){if(loading===w)toast(e.message)}
 }
 try{receive(await job('load',{file,o:options},w),false)}
 catch(e){
  if(e.message!=='Closed'){if(!previewing)end(w);toast(e.message)}
 }
 finally{if(loading===w){busy();loading=null;$('tune').disabled=false}}

}
function demo(){
 if(!SAMPLE)return
 const data=atob(SAMPLE),buf=new Uint8Array(data.length)
 for(let i=0;i<data.length;i++)buf[i]=data.charCodeAt(i)
 load(new File([buf],'Sample.sl2'),true)
}
on('open',()=>$('file').click())
$('file').onchange=e=>{load(e.target.files[0]);e.target.value=''}
window.ondragover=e=>{e.preventDefault();show('drop',true)}
window.ondragleave=e=>{if(!e.relatedTarget)show('drop',false)}
window.ondrop=e=>{
 e.preventDefault();show('drop',false)
 const file=Array.from(e.dataTransfer.files).find(f=>/\.sl2$/i.test(f.name))
 if(!file)return toast('Drop the original .sl2 recording, not the .idx file.')
 if($('modal').open)$('modal').close()
 load(file)
}
function seek(i,quiet=false){
 if(!s.raw)return
 if(s.selected&&s.selected.i!==i)s.selected=null
 if(!quiet)pause()
 s.i=clamp(Math.round(i),0,s.raw.n-1);hover=null
 update()
}
function jump(dt){if(s.raw)seek(lower(s.raw.time,s.raw.time[s.i]+dt))}
function update(){
 if(!s.p)return
 const {i,p,raw:r}=s
 text('time',clock(r.time[i]));text('total','/ '+clock(r.time.at(-1)))
 text('ping',fmt(r.frame[i]));text('depth',p.bed[i]?(p.flag[i]===1?'':'~')+p.bed[i].toFixed(2)+' m':'—')
 $('depth').title='Bottom source · '+flags[p.flag[i]]
 text('range','±'+r.range[i].toFixed(1)+' m')
 text('speed',r.speed[i].toFixed(1)+' kn')
 text('hdg',((p.heading[i]/rad+360)%360).toFixed(0).padStart(3,'0')+'°')
 text('coords',p.good[i]?p.lat[i].toFixed(6)+'°, '+p.lon[i].toFixed(6)+'°':'No position')
 text('scale',+s.zoom.toFixed(2)+'×')
 render();timeline();map.update()
}
let displaySpan=0,spanTime=0,spanFrame=0,spanMode=''
function rowsFor(w,h){
 const {raw:r,p,i}=s,mode=$('mode').value,aux=['primary','down'].includes(mode)
 const target=aux?Math.max(10,Math.ceil((p.bed[i]||r.range[i])*1.5/5)*5):viewRange(r,i)/s.zoom
 const now=performance.now(),dt=clamp(now-spanTime,5,35)
 if(!displaySpan||spanMode!==mode)displaySpan=target
 spanTime=now;spanMode=mode
 if(spanFrame){cancelAnimationFrame(spanFrame);spanFrame=0}
 if(!cropStart){
  if(Math.abs(target-displaySpan)>target*.0007&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
   displaySpan+=(target-displaySpan)*(1-Math.exp(-dt/78))
   spanFrame=requestAnimationFrame(()=>{spanFrame=0;render()})
  }else displaySpan=target
 }
 const range=displaySpan
 const mpp=aux?75/h:range*2/w
 const rows=new Int32Array(h)
 let lo=i,hi=i
 for(let j=0;j<h;j++){
  const t=p.along[i]+(h/2-j)*mpp
  const k=rows[j]=t<0||t>p.along.at(-1)?-1:lower(p.along,t)
  if(k!==-1){lo=Math.min(lo,k);hi=Math.max(hi,k)}
 }
 s.slice=[lo,hi]
 return {w,h,range,mode,aux,rows,mpp,i}
}
async function render(){
 const el=$('scan'),w=el.clientWidth,h=el.clientHeight
 if(!s.p||!w||!h)return
 if(rendering){pending=true;return}
 rendering=true
 const t=token,f=drag||playback||spanFrame?1:Math.min(2,Math.max(1.25,devicePixelRatio)),m=rowsFor(Math.round(w*f),Math.round(h*f))
 try{
  const result=await job('scan',m)
  if(t===token){scan=m;paint(el,result.bytes,m.w,m.h);hud()}
 }catch(e){if(e.message!=='Closed')toast(e.message)}
 finally{rendering=false;if(pending){pending=false;render()}}
}
function hud(){
 if(!scan)return
 const c=context('hud');if(!c)return
 const {ctx:x,w,h}=c,{p,raw:r}=s,{rows,range,aux,mode}=scan
 const xx=g=>aux?w*g/range:w*(.5+g/(2*range)),yy=i=>h*(.5+(p.along[scan.i]-p.along[i])/(scan.mpp*scan.h))
 const line=(a,b,c,d,color)=>{x.strokeStyle=color;x.beginPath();x.moveTo(a,b);x.lineTo(c,d);x.stroke()}
 x.fillStyle='#060b10c4';x.fillRect(0,0,w,32)
 x.textAlign='center';x.fillStyle='#eff5f6';x.font='11px Menlo,monospace'
 const step=[.1,.25,.5,1,2,5,10,20,50,100,200,500].find(k=>k*w/(range*(aux?1:2))>57)||500
 const max=Math.floor(range/step)
 for(let j=aux?0:-max;j<=max;j++){
  const u=xx(j*step)
  if(u<18||u>w-18)continue
  x.fillText(Math.abs(j*step)+' m',u,14);line(u,24,u,32,'#eeeeeed0')
  for(let k=1;k<5;k++)line(xx((j+k/5)*step),28,xx((j+k/5)*step),32,'#ffffff70')
 }
 if(!aux){
  x.font='600 10px system-ui'
  for(const [u,name,color,l] of [[13,'PORT',red,61],[w-115,'STARBOARD','#65e2cb',102]]){
   x.fillStyle='#0b111ad9';x.beginPath();x.roundRect(u,45,l,23,5);x.fill()
   x.fillStyle=color;x.beginPath();x.arc(u+11,56.5,3,0,7);x.fill()
   x.fillStyle='#f4f6f8';x.textAlign='left';x.fillText(name,u+20,56.5)
  }
  line(w/2,32,w/2,h,'#070e1788')
 }
 if(mode!=='flat'){
  x.lineWidth=1.3
  for(const sign of aux?[1]:[-1,1]){
   x.beginPath();let start=true
   for(let j=0;j<h;j++){
    const i=rows[Math.floor(j*rows.length/h)]
    if(i<0||!p.bed[i]){start=true;continue}
    const u=xx(sign*p.bed[i]);if(start)x.moveTo(u,j);else x.lineTo(u,j);start=false
   }
   x.strokeStyle=theme.light;x.stroke()
   for(const a of s.o.picks){x.beginPath();x.arc(xx(a.d*sign),yy(a.i),4,0,7);x.fillStyle=gold;x.fill()}
  }
 }
 x.lineWidth=1;x.setLineDash([6,5]);line(0,h/2,w,h/2,'#dffeff95');x.setLineDash([])
 for(const u of [0,w]){x.beginPath();x.moveTo(u,h/2-6);x.lineTo(u?u-9:9,h/2);x.lineTo(u,h/2+6);x.fillStyle=theme.light;x.fill()}
 if(!aux)for(const m of s.contacts){
  if(!Number.isFinite(m.g))continue
  const u=xx(mode==='flat'?m.g:Math.sign(m.g)*Math.hypot(m.g,p.bed[m.i])),v=yy(m.i)
  x.fillStyle=gold;x.strokeStyle='#231603';x.beginPath();x.arc(u,v,m===s.selected?7:5,0,7);x.fill();x.stroke()
  x.fillStyle='white';x.textAlign='left';x.shadowColor='black';x.shadowBlur=5;x.fillText(m.name,u+8,v)
 }
 x.shadowBlur=0
 if(s.a&&!aux&&Number.isFinite(s.a.g)){
  const pos=m=>[xx(mode==='flat'?m.g:Math.sign(m.g)*Math.hypot(m.g,p.bed[m.i])),yy(m.i)]
  const a=pos(s.a),b=Number.isFinite(s.target?.g)?pos(s.target):null
  ruler(x,a,b)
 }
 const pin=s.pin||s.selected
 if(pin&&!aux&&Number.isFinite(pin.g)){
  const g=pin.g
  reticle(x,xx(mode==='flat'?g:Math.sign(g)*Math.hypot(g,p.bed[pin.i])),yy(pin.i))
 }
 if(hover&&!s.pin&&(!s.a||s.done)){
  const {u,v,i,g,raw}=hover
  line(0,v,w,v,'#ffffff90');line(u,32,u,h,'#ffffff90')
  const label=clock(r.time[i])+'  '+(aux?'':raw<0?'P ':'S ')+Math.abs(raw).toFixed(2)+' m'
  x.font='12px Menlo,monospace';x.textAlign='left'
  const l=x.measureText(label).width+17,left=clamp(u+12,3,w-l-4),top=clamp(v-35,33,h-28)
  x.fillStyle='#09111bee';x.fillRect(left,top,l,25);x.fillStyle='white';x.fillText(label,left+8,top+13)
 }
}
function reticle(ctx,x,y){
 ctx.save();ctx.translate(x,y)
 ctx.beginPath();ctx.arc(0,0,10,0,Math.PI*2)
 for(let i=0;i<4;i++){ctx.rotate(Math.PI/2);ctx.moveTo(0,5);ctx.lineTo(0,17)}
 ctx.lineWidth=4;ctx.strokeStyle='#09111bd9';ctx.stroke()
 ctx.lineWidth=2;ctx.strokeStyle='white';ctx.stroke()
 ctx.beginPath();ctx.arc(0,0,3,0,Math.PI*2);ctx.fillStyle=theme.light;ctx.fill()
 ctx.restore()
}
function ruler(ctx,a,b){
 ctx.save()
 if(b){
  ctx.beginPath();ctx.moveTo(...a);ctx.lineTo(...b)
  ctx.lineWidth=4;ctx.strokeStyle='#171b20';ctx.stroke()
  ctx.lineWidth=2;ctx.strokeStyle='white';ctx.stroke()
 }
 for(const v of b?[a,b]:[a]){
  ctx.beginPath();ctx.arc(...v,5,0,Math.PI*2)
  ctx.fillStyle=theme.light;ctx.fill();ctx.strokeStyle='#111';ctx.lineWidth=2;ctx.stroke()
 }
 ctx.restore()
}
function distance(a,b){return Math.hypot((a[0]-b[0])*s.p.mx,(a[1]-b[1])*s.p.my)}
function locationAt(e){
 if(!scan)return
 const {rows,range,mode,aux}=scan,{offsetX:u,offsetY:v}=e,el=$('hud')
 const i=rows[Math.floor(v/el.clientHeight*rows.length)]
 if(!(i>=0))return
 const raw=aux?range*u/el.clientWidth:(u/el.clientWidth*2-1)*range
 const d=s.p.bed[i],g=mode==='flat'?raw:Math.sign(raw)*Math.sqrt(raw*raw-d*d)
 const xy=!aux&&s.p.good[i]&&d&&Math.abs(g)<=span(s.raw,s.p,i)?point(s.p,i,g):null
 return {u,v,i,raw,g,xy}
}
function tool(name){
 cropStart=null;show('box',false);active('figure',name==='figure')
 s.tool=name;s.a=null;s.target=null;s.done=false;map.draw()
 show('readout',false);show('mapCrop',name==='figure');show('mapBox',false)
 document.body.classList.toggle('measuring',name==='measure')
 for(const id of ['edit','mark','measure'])active(id,name===id)
 text('hint',({figure:'Drag to select · Esc to cancel',edit:'Click the first bottom return to anchor · Esc to finish',mark:'Click a point in either view · Esc to cancel',measure:'Choose points in either view · Esc to cancel'})[name]||'')
 hud()
}
for(const id of ['edit','mark','measure'])on(id,()=>{
 if(!s.raw)return
 pause()
 if(id==='edit'){$('mode').value='raw';s.zoom=1;show('processing',false)}
 else if(['down','primary'].includes($('mode').value))$('mode').value='flat'
 tool(s.tool===id?'':id);update()
})
$('hud').onpointermove=e=>{
 if(cropStart){cropRect(e);return}
 if(drag&&scan){
  const t=drag.t+(e.clientY-drag.y)*scan.mpp*scan.h/$('hud').clientHeight
  seek(lower(s.p.along,t));return
 }
 hover=locationAt(e);if(s.a&&!s.done)preview(hover);else hud();map.hover(hover?.xy)
}
$('hud').onpointerleave=()=>{hover=null;hud();map.hover(null);if(s.a)preview(null)}
$('hud').oncontextmenu=e=>{e.preventDefault();menu(e,locationAt(e))}
$('hud').onpointerdown=e=>{
 if(e.button!==0||e.ctrlKey)return
 if(s.tool==='figure'&&scan){
  if(spanFrame)cancelAnimationFrame(spanFrame);spanFrame=0;token++;displaySpan=scan.range;cropStart=[e.offsetX,e.offsetY];$('hud').setPointerCapture(e.pointerId);return
 }
 const m=locationAt(e);if(!m)return
 pause()
 if(!s.tool){
  drag={y:e.clientY,t:s.p.along[s.i],i:m.i};$('hud').setPointerCapture(e.pointerId);return
 }
 if(s.tool==='edit'){
  if(Math.abs(m.raw)>=s.raw.range[m.i]||Math.abs(m.raw)<.15)return
  s.o.picks=s.o.picks.filter(a=>a.i!==m.i);s.o.picks.push({i:m.i,d:Math.abs(m.raw)});adjust();return
 }
 e.preventDefault();pickAction(e,m)
}
// Invert the same perpendicular projection used by the mosaic. Prefer
// the visible pass at crossings and keep the exact map click as the point.
function locate(xy){
 const {p,raw:r}=s
 const [lo,hi]=$('onlyView').checked?s.slice:s.selection||[0,r.n-1]
 let nearest=Infinity,match=Infinity,i=null,near=null,g=null
 for(let j=lo;j<=hi;j++){
  if(!p.good[j])continue
  const x=(xy[0]-p.lon[j])*p.mx,y=(xy[1]-p.lat[j])*p.my,d=x*x+y*y
  if(d<nearest){nearest=d;near=j}
  if(!p.bed[j]||d>r.range[j]**2)continue
  const a=Math.cos(p.heading[j]),b=Math.sin(p.heading[j]),across=x*a-y*b,along=Math.abs(x*b+y*a)
  if(along>1.4||Math.abs(across)>span(r,p,j))continue
  const cost=along+(p.usable[j]?0:2)+((j<s.slice[0]||j>s.slice[1])?0.25:0)+Math.abs(j-s.i)*1e-8
  if(cost<match){match=cost;i=j;g=across}
 }
 return {xy,i:i??near??s.i,g}
}
function preview(m){
 if(s.done||!s.a)return
 s.target=m?.xy?m:null
 text('readout',s.target?distance(s.a.xy,s.target.xy).toFixed(2)+' m  ×':'Choose end point  ×')
 show('readout',true);text('hint','');map.draw();hud()
}
on('readout',()=>tool(''))
function pickAction(e,m){
 pause()
 if(!m?.xy)return toast('Choose a seabed return with a valid depth and position.')
 if(s.tool!=='measure')return menu(e,m)
 if(!s.a||s.done){s.done=false;s.a=m;if(m.u==null&&m.g!=null){map.hold();seek(m.i)}else if(m.u!=null)map.reveal(m.xy);preview(null);return}
 preview(m);s.done=true
}
const quick=$('quick')
function hideMenu(){
 quick.hidden=true
 if(s.pin){s.pin=null;hud();map.draw()}
}
document.addEventListener('pointerdown',e=>{if(!quick.contains(e.target))hideMenu()},true)
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!quick.hidden){e.preventDefault();hideMenu()}})
window.addEventListener('blur',hideMenu)
window.addEventListener('resize',hideMenu)
function menu(e,m){
 pause();drag=null;tool('');hideMenu()
 if(!m?.xy)return toast('Choose a georeferenced bottom return in raw or corrected sidescan.')
 const coords=m.xy[1].toFixed(7)+', '+m.xy[0].toFixed(7)
 s.pin=m;hover=null;map.hover(null)
 if(m.u==null&&Number.isFinite(m.g)){
  if(['primary','down'].includes($('mode').value)){$('mode').value='flat';$('mode').onchange()}
  const across=$('mode').value==='raw'?Math.hypot(m.g,s.p.bed[m.i]):Math.abs(m.g)
  s.zoom=Math.min(s.zoom,viewRange(s.raw,m.i)*.91/Math.max(.01,across))
  displaySpan=0
  map.hold();seek(m.i)
 }else if(m.u!=null)map.reveal(m.xy)
 hud();map.draw()
 text('location',coords+(m.g==null?' · Map only':''))
 const label=$('label')
 label.value='Contact '+(s.contacts.length+1)
 quick.hidden=false
 const area=$(m.u==null?'mapView':'scanView').getBoundingClientRect()
 const left=e.clientX>area.left+area.width/2?e.clientX-quick.offsetWidth-21:e.clientX+21
 quick.style.left=clamp(left,6,innerWidth-quick.offsetWidth-6)+'px'
 quick.style.top=clamp(e.clientY-18,6,innerHeight-quick.offsetHeight-6)+'px'
 label.focus({preventScroll:true});label.select()
 quick.onsubmit=event=>{
  event.preventDefault()
  s.contacts.push({xy:m.xy,i:m.i,g:m.g,name:label.value.trim()||'Contact '+(s.contacts.length+1),bed:s.p.bed[m.i],bearing:s.p.heading[m.i]/rad})
  s.selected=s.contacts.at(-1);$('find').value='';hideMenu();redrawMarks()
 }
 on('measureHere',()=>{hideMenu();tool('measure');s.a=m;preview(null)})
 on('copyHere',async()=>{
  try{await navigator.clipboard.writeText(coords)}
  catch{
   label.value=coords;label.focus();label.select()
   if(!document.execCommand('copy'))return toast('Press ⌘C or Ctrl+C to copy')
  }
  hideMenu();toast('Coordinates copied')
 })
}
$('hud').onpointerup=e=>{
 if(e.button!==0||e.ctrlKey)return
 if(cropStart){
  const rect=cropRect(e);cropStart=null;show('box',false)
  if(rect.w<10||rect.h<10)return
  tool('');figure(rect);return
 }
 if(drag&&Math.abs(e.clientY-drag.y)<3)seek(drag.i);drag=null;render()}
$('hud').onpointercancel=()=>{drag=null;cropStart=null;show('box',false)}
$('hud').onwheel=e=>{
 e.preventDefault()
 if(cropStart)return
 if(e.ctrlKey||e.metaKey)zoom(Math.sign(-e.deltaY))
 else if(s.raw)seek(s.i+Math.sign(e.deltaY)*Math.ceil(Math.abs(e.deltaY)*.26))
}
function zoom(k){
 if(['primary','down'].includes($('mode').value))return
 s.zoom=k?clamp(s.zoom*2**(k/2),.5,8):1;update()
}
on('in',()=>zoom(1));on('out',()=>zoom(-1));on('scale',()=>zoom(0))
$('mode').onchange=()=>{
 tool('');s.zoom=1
 for(const id of ['in','out','scale'])$(id).disabled=['down','primary'].includes($('mode').value)
 update()
}
$('palette').onchange=()=>{palette();render();timeline();map.draw();map.refresh()}
function timeline(){
 if(!s.p)return
 const c=context('line');if(!c)return
 const {w,h,ctx:x}=c,{p,i,raw:r}=s,dur=r.time.at(-1)||1
 const X=j=>r.time[j]/dur*w
 let max=5
 if(!p.maxDepth){for(let j=0;j<r.n;j++)max=Math.max(max,p.bed[j]);p.maxDepth=max}else max=p.maxDepth
 const D=Math.ceil(max/5)*5,Y=j=>6+(h-32)*p.bed[j]/D
 x.strokeStyle='#34414b1a';x.fillStyle='#677a84'
 const ticks=w<600?4:8
 for(let j=0;j<=ticks;j++){
  const u=j*w/ticks;x.beginPath();x.moveTo(u,3);x.lineTo(u,h-22);x.stroke()
  x.textAlign=j===0?'left':j===ticks?'right':'center';x.fillText(clock(dur*j/ticks),u,h-10)
 }
 x.beginPath()
 const stride=Math.max(1,Math.floor(r.n/(w*2)))
 for(let j=0;j<r.n;j+=stride)if(p.bed[j])x.lineTo(X(j),Y(j))
 x.strokeStyle=theme.accent;x.lineWidth=1.35;x.stroke()
 x.lineTo(w,h-22);x.lineTo(0,h-22);x.closePath()
 const grad=x.createLinearGradient(0,0,0,h-20);grad.addColorStop(0,theme.light+'6b');grad.addColorStop(1,theme.light+'10');x.fillStyle=grad;x.fill()
 for(const [a,b] of s.o.exclude){x.fillStyle='#ff796344';x.fillRect(X(a),0,X(b)-X(a),h-22)}
 if(s.selection){x.fillStyle=theme.light+'5a';x.fillRect(X(s.selection[0]),0,X(s.selection[1])-X(s.selection[0]),h-22)}
 for(const m of s.contacts){x.fillStyle=gold;x.fillRect(X(m.i)-2,1,4,9)}
 const u=X(i)
 x.fillStyle='#103a42';x.fillRect(u-.7,2,1.4,h-22)
 x.beginPath();x.arc(u,Y(i),4.5,0,7);x.fill();x.strokeStyle='#143d39';x.stroke()
 x.beginPath();x.moveTo(u-5,0);x.lineTo(u+5,0);x.lineTo(u,7);x.fill()
}
const timeIndex=e=>lower(s.raw.time,clamp(e.offsetX/$('line').clientWidth,0,1)*s.raw.time.at(-1))
$('line').onpointerdown=e=>{
 if(!s.p)return
 $('line').setPointerCapture(e.pointerId)
 if(e.shiftKey){$('onlyView').checked=false;selectionStart=timeIndex(e);pause()}
 else{seek(timeIndex(e))}
}
$('line').onpointermove=e=>{
 if(!$('line').hasPointerCapture(e.pointerId))return
 if(selectionStart!=null){s.selection=[selectionStart,timeIndex(e)].sort((a,b)=>a-b);timeline()}
 else seek(timeIndex(e))
}
$('line').onpointerup=()=>{if(selectionStart!=null){selectionStart=null;summary();map.refresh()}}
function pause(){cancelAnimationFrame(playback);playback=0;$('play').innerHTML=icon('play')}
function play(){
 if(!s.p)return
 if(playback)return pause()
 if(s.i===s.raw.n-1)seek(0)
 let t=s.raw.time[s.i],last=performance.now()
 $('play').innerHTML=icon('pause')
 function step(now){
  t+=(now-last)/1000*parseInt($('rate').value);last=now
  const i=lower(s.raw.time,t)
  if(i!==s.i)seek(i,true)
  if(i>=s.raw.n-1)pause()
  else playback=requestAnimationFrame(step)
 }
 playback=requestAnimationFrame(step)
}
on('play',play);on('back',()=>jump(-10));on('next',()=>jump(10))
window.onkeydown=e=>{
 if($('modal').open||e.target.matches('input,select')||!quick.hidden)return
 if(e.code==='Space'){e.preventDefault();play()}
 if(e.key==='Escape'){tool('');show('processing',false);show('layerList',false);show('timePanel',false);if(s.p){summary();timeline();map.refresh()}}
 if(e.key==='ArrowRight')seek(s.i+1)
 if(e.key==='ArrowLeft')seek(s.i-1)
}
for(const [id,cls] of [['fullScan','scanOnly'],['fullMap','mapOnly']])on(id,()=>{
 document.body.classList.toggle(cls);active(id,document.body.classList.contains(cls))
})
new ResizeObserver(()=>{if(s.p){render();timeline()}}).observe($('scanView'))
function redrawMarks(){contactList.render();hud();map.draw();timeline()}
async function adjust(){
 if(!s.raw)return
 const v=++token
 const {p}=await job('adjust')
 if(v!==token)return
 s.p=p;summary();update();map.refresh()
}
function controls(){
 for(const k of Object.keys(defaults))if($(k)){$(k).value=s.o[k];if($(k+'Value'))text(k+'Value',s.o[k])}
}
for(const [k,name,min,max,step] of [['auto','Auto gain %',0,100,1],['contrast','Contrast %',20,200,1],['denoise','Smoothing',0,6,1],['offset','Depth offset · m',-3,3,.05],['heading','Heading · °',-30,30,.5],['layback','Layback · m',-10,20,.1],['smooth','GPS span · s',0,4,.1],['mask','Nadir mask · m',0,10,.25],['outer','Outer limit %',30,100,1],['minSpeed','Min speed · kn',0,6,.1],['maxTurn','Max turn · °/s',1,90,1]]){
 const box=['auto','contrast','denoise'].includes(k)?'tone':'geometry'
 $(box).insertAdjacentHTML('beforeend','<label>'+name+'<input type="range" id="'+k+'" min="'+min+'" max="'+max+'" step="'+step+'"><output id="'+k+'Value"></output></label>')
}
for(const k of Object.keys(defaults))if($(k)){
 const el=$(k)
 el.oninput=()=>{if(el.type==='range'){s.o[k]=+el.value;text(k+'Value',el.value);if(['auto','contrast','denoise','gain'].includes(k))render()}}
 el.onchange=()=>{
  if(el.tagName==='SELECT')s.o[k]=el.value
  if(['auto','contrast','denoise','gain','mask','side','method','outer'].includes(k)){render();map.refresh()}else adjust()
 }
}
on('tune',()=>show('processing',$('processing').hidden));on('hide',()=>show('processing',false))
on('reset',()=>{s.o=structuredClone(defaults);controls();adjust()})
on('undo',()=>{s.o.picks.pop();adjust()})
on('exclude',()=>{if(s.selection){s.o.exclude.push(s.selection);s.selection=null;adjust()}})
on('unmask',()=>{s.o.exclude=[];adjust()})
palette()
if(DESKTOP)connect(load,(id,value)=>{if(loading?.id===id)$('progress').value=value})
else if(SAMPLE)demo()
else{
 const screen=document.createElement('div')
 screen.id='welcome'
 screen.innerHTML='<div><h2>Drop an SL2 recording</h2><button id="browseLog" class="primary">Open file…</button><small>Processed on this device</small></div>'
 document.body.append(screen);on('browseLog',()=>$('file').click())
}
const stem=()=>s.name.replace(/\.sl2$/i,'')
const download=(bytes,type,suffix)=>save(new Blob([bytes],{type}),stem()+suffix)
function geojson(){
 const features=contactFeatures(s)
 download(JSON.stringify({type:'FeatureCollection',features},null,2),'application/geo+json','-contacts.geojson')
}
function exportDialog(){
 if(!s.p)return
 pause()
 modal('Export','<h3>Corrected mosaic</h3><label>Extent<select id="area"><option value="map">Map view</option><option value="all">Whole survey</option><option value="scan">Visible pings</option></select></label><label>Pixel size<select id="resolution">'+[.05,.1,.2,.25,.5,1,2,5,10].map(r=>'<option value="'+r+'">'+r+' m</option>').join('')+'</select></label><p id="details"></p><button class="primary" id="tif">Save GeoTIFF</button><h3>Survey data</h3><button id="saveCsv">Pings · CSV</button><button id="recipe">Processing record · JSON</button><button id="marks">Contacts · GeoJSON</button><p id="scope"></p>')
 const [a,b]=$('onlyView').checked?s.slice:s.selection||[0,s.raw.n-1]
 text('scope',(s.selection?'Time selection · ':'')+fmt(b-a+1)+' pings · WGS84 · 8-bit intensity · 0 is no data')
 $('marks').disabled=!s.contacts.length;on('marks',geojson)
 $('resolution').value='0.1'
 let opts
 function recalc(){
  try{
   const area=$('area').value,[lo,hi]=area==='scan'||(area==='map'&&$('onlyView').checked)?s.slice:[a,b]
   const box=area==='map'?map.getBox():bounds(s,lo,hi)
   if(!box||!s.p.good.some(Boolean))throw Error('No position available.')
   opts={...grid(s,box,+$('resolution').value),lo,hi}
   text('details',fmt(opts.w)+' × '+fmt(opts.h)+' px · '+(opts.w*opts.h/1e6).toFixed(1)+' MB')
   $('details').className='';$('tif').disabled=false
  }catch(e){opts=null;text('details',e.message);$('details').className='problem';$('tif').disabled=true}
 }
 $('area').onchange=$('resolution').onchange=recalc;recalc()
 on('saveCsv',()=>download(csv(s,a,b),'text/csv','-pings.csv'))
 on('recipe',()=>download(JSON.stringify({file:s.name,bytes:s.raw.bytes,settings:s.o,extent:opts,selection:s.selection,warning:s.raw.warn,channels:s.raw.channels,format:'WGS84 · display intensity · NoData 0',palette:$('palette').value},null,2),'application/json','-processing.json'))
 on('tif',async()=>{
  $('tif').disabled=true;text('tif','Building mosaic…')
  const g=opts
  try{
   const result=await job('tif',g)
   download(result.bytes,'image/tiff','-'+s.raw.frame[g.lo]+'-'+s.raw.frame[g.hi]+'.tif')
   text('details',fmt(result.cells)+' cells with data')
  }catch(e){if($('details'))text('details',e.message)}
  finally{if($('tif')){$('tif').disabled=false;text('tif','Save GeoTIFF')}}
 })
}
on('export',exportDialog)
on('help',()=>{
 pause()
 modal('SL2 viewer','<h3>Inspect</h3><p>Drop one SL2 file anywhere. Scroll or drag the waterfall, click the track, or scrub the depth profile. Space plays. Arrow keys step one ping. Time runs up the waterfall.</p><h3>Correct</h3><p>Raw shows slant range and the picked bottom. Corrected uses horizontal range assuming a flat bed. Process lets you place bottom anchors, joined by straight lines. Esc finishes. Shift-drag the timeline to isolate a pass. Use Time → Reset to clear it.</p><h3>Map</h3><p>Positions use smoothed GPS and course over ground. Check turns and transducer offsets before relying on a contact. The mosaic masks the centre and slow or tight turns. Online basemaps request tiles for the visible area. Choose Offline grid in Layers to disable imagery.</p><h3>Save</h3><p>Choose Screenshot and drag a box on the waterfall or map. Pan or zoom in the preview, then save a PNG. Export saves GIS files and settings. Right-click either view to mark, measure or copy coordinates. '+(DESKTOP?'Save project keeps your settings and contacts in GeoJSON. Keep the original SL2.':'Export contacts before opening another file.')+'</p>'+(SAMPLE?'<button id="sample">Open Sample</button>':''))
 if(SAMPLE)on('sample',()=>{$('modal').close();demo()})
})
function timeFilter(a,b,follow=false){
 if(!s.p)return
 $('onlyView').checked=follow
 s.selection=a==null?null:[a,b]
 show('timePanel',false);summary();timeline();map.refresh();map.draw()
}
on('period',()=>{
 if(!s.raw)return
 const [a,b]=s.selection||[0,s.raw.n-1]
 $('from').value=clock(s.raw.time[a]);$('to').value=clock(s.raw.time[b])
 show('layerList',false);show('timePanel',$('timePanel').hidden)
})
on('allTime',()=>timeFilter())
on('window',()=>timeFilter(...s.slice))
$('onlyView').onchange=()=>timeFilter(null,null,$('onlyView').checked)
on('startAt',()=>$('from').value=clock(s.raw.time[s.i]))
on('endAt',()=>$('to').value=clock(s.raw.time[s.i]))
for(const [id,sec] of [['minute',30],['twoMin',120]])on(id,()=>{
 const t=s.raw.time
 timeFilter(lower(t,t[s.i]-sec),lower(t,t[s.i]+sec))
})
on('apply',()=>{
 const read=id=>{const val=$(id).value.trim();return /^(?:\d+:){0,2}\d{1,5}$/.test(val)?val.split(':').reduce((n,v)=>60*n+Number(v),0):NaN}
 const a=read('from'),b=read('to'),t=s.raw.time
 if(!(a<=b&&b<=t.at(-1)))return toast('Use elapsed hh:mm:ss within this log.')
 timeFilter(lower(t,a),b+1>t.at(-1)?t.length-1:lower(t,b+1)-1)
})
let cropStart
function cropRect(e){
 const [a,b]=cropStart,u=clamp(e.offsetX,0,$('hud').clientWidth),v=clamp(e.offsetY,0,$('hud').clientHeight)
 const x=Math.min(a,u),y=Math.min(b,v),w=Math.abs(a-u),h=Math.abs(b-v)
 Object.assign($('box').style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px'})
 show('box',true);return {x,y,w,h}
}
on('figure',()=>{
 if(!s.p)return
 pause()
 if(!$('terrain').hidden)$('two').click()
 if(scan?.aux){$('mode').value='flat';update()}
 tool(s.tool==='figure'?'':'figure')
})
const pickMap=$('mapCrop')
pickMap.onpointerdown=e=>{
 if(e.button!==0)return
 cropStart=[e.offsetX,e.offsetY];pickMap.setPointerCapture(e.pointerId)
}
function mapRect(e){
 const [a,b]=cropStart,u=clamp(e.offsetX,0,pickMap.clientWidth),v=clamp(e.offsetY,0,pickMap.clientHeight)
 const x=Math.min(a,u),y=Math.min(b,v),w=Math.abs(a-u),h=Math.abs(b-v)
 Object.assign($('mapBox').style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px'})
 show('mapBox',true);return {x,y,w,h}
}
pickMap.onpointermove=e=>{if(cropStart)mapRect(e)}
pickMap.onpointercancel=()=>tool('')
pickMap.onpointerup=e=>{
 if(!cropStart)return
 const rect=mapRect(e);cropStart=null;show('mapBox',false)
 if(rect.w<10||rect.h<10)return
 tool('')
 const shot=map.capture()
 if(shot)figure(rect,shot)
}
function figure(rect,shot){
 const {raw:r,p}=s
 const [west,south,east,north]=shot?.box||[]
 const mw=(east-west)*p.mx,mh=(north-south)*p.my
 const units=shot?mw/$('mapView').clientWidth:scan.range*2/$('hud').clientWidth
 const cx=(rect.x+rect.w/2)*units-(shot?0:scan.range)
 const cy=shot?mh*(1-(rect.y+rect.h/2)/$('mapView').clientHeight):p.along[scan.i]+($('hud').clientHeight/2-rect.y-rect.h/2)*units
 const i=shot?s.i:lower(p.along,cy)
 const original=shot?'map':scan.mode,initial=rect.w*units
 let x=cx,y=cy,width=initial,mode=original,move
 modal('Screenshot','<div id="layout"><div id="paper"><canvas id="proof" title="Drag to pan · Scroll to zoom"></canvas></div><div id="figureOptions"><label>Image<select id="kind"><option value="flat">Corrected</option><option value="raw">Raw waterfall</option></select></label><label>Colour<select id="colour">'+$('palette').innerHTML+'</select></label><div id="sliders"></div><label>Shape<select id="ratio"><option value="'+rect.w/rect.h+'">Selection</option><option value="1.5">3 : 2</option><option value="1">Square</option><option value="2">2 : 1</option><option value="0.75">3 : 4</option></select></label><label>Long edge<select id="pixels"><option>1200</option><option selected>2400</option><option>3600</option></select></label><label><input type="checkbox" id="bar" checked> Scale bar</label><div class="row"><button id="less">−</button><button id="original">Reset crop</button><button id="more">+</button></div><p id="dimensions"></p><button class="primary" id="png">Save PNG</button></div></div>')
 for(const [id,label,min,hi,val] of [['brightness','Gain',-40,40,s.o.gain],['contrastF','Contrast',20,200,s.o.contrast],['balanceF','Balance',0,100,s.o.auto]]){
  $('sliders').insertAdjacentHTML('beforeend','<label>'+label+'<input type="range" id="'+id+'" min="'+min+'" max="'+hi+'" value="'+val+'"><output id="'+id+'N"></output></label>')
 }
 if(shot)$('kind').innerHTML='<option value="map">Map view</option><option value="mosaic">Mosaic only</option>'
 $('colour').value=$('palette').value;$('kind').value=mode
 const el=$('proof')
 let generation=0,frame
 const dims=size=>{const k=+$('ratio').value;return [Math.max(1,Math.round(size*Math.min(k,1))),Math.max(1,Math.round(size/Math.max(k,1)))]}
 function redraw(){
  if(frame)return
  frame=requestAnimationFrame(()=>{frame=0;if(el.isConnected)draw(false)})
 }
 function changeZoom(f){width=clamp(width*f,.25,shot?mw:Math.max(initial,r.range[i]*2.5));redraw()}
 on('less',()=>changeZoom(1.24));on('more',()=>changeZoom(1/1.24))
 on('original',()=>{x=cx;y=cy;width=initial;mode=original;$('kind').value=mode;$('ratio').selectedIndex=0;redraw()})
 el.onwheel=e=>{e.preventDefault();changeZoom(Math.exp(clamp(e.deltaY,-80,80)*.003))}
 el.onpointerdown=e=>{move=[x,y,e.clientX,e.clientY];el.setPointerCapture(e.pointerId)}
 el.onpointermove=e=>{
  if(!move)return
  x=clamp(move[0]-(e.clientX-move[2])*width/el.clientWidth,shot?0:-r.range[i],shot?mw:r.range[i])
  y=clamp(move[1]+(e.clientY-move[3])*width/el.clientWidth,0,shot?mh:p.along.at(-1));redraw()
 }
 el.onpointerup=el.onpointercancel=()=>move=null
 async function draw(saveFile){
  const v=++generation
  if(shot){
   mode=$('kind').value
   $('sliders').hidden=$('colour').parentElement.hidden=mode==='map'
   if(mode==='map'){
    const aspect=+$('ratio').value
    width=Math.min(width,mw,mh*aspect)
    x=clamp(x,width/2,mw-width/2);y=clamp(y,width/(2*aspect),mh-width/(2*aspect))
   }
  }else if(mode!==$('kind').value){
   const d=p.bed[lower(p.along,y)]
   x=Math.sign(x)*(mode==='flat'?Math.hypot(x,d):Math.sqrt(Math.max(0,x*x-d*d)))
   mode=$('kind').value
  }
  $('balanceF').disabled=mode==='raw'
  for(const id of ['brightness','contrastF','balanceF'])text(id+'N',$(id).value)
  const [W,H]=dims(+$('pixels').value),[w,h]=saveFile?[W,H]:dims(860)
  const rows=new Int32Array(h)
  for(let j=0;j<h;j++){
   const t=y+(h/2-j-.5)*width/w
   rows[j]=t<0||t>p.along.at(-1)?-1:lower(p.along,t)
  }
  const table=new Uint32Array(256);palette($('colour').value,table)
  const bar=$('bar').checked,extent=width,kind=mode,ping=r.frame[shot?i:lower(p.along,y)]
  const o={...s.o,auto:+$('balanceF').value,gain:+$('brightness').value,contrast:+$('contrastF').value,side:shot?s.o.side:'both',outer:shot?s.o.outer:100}
  text('dimensions',W+' × '+H+' px · '+(shot?extent.toFixed(2)+' m wide':(mode==='flat'?'ground':'slant')+' range'))
  const [lo,hi]=$('onlyView').checked?s.slice:s.selection||[0,r.n-1]
  const left=x-width/2,top=y+width*h/w/2
  const bbox=shot?[west+left/p.mx,south+(top-width*h/w)/p.my,west+(left+width)/p.mx,south+top/p.my]:null
  const {bytes}=kind==='map'?{}:shot?await job('map',{w,h,bbox,lo,hi,o}):await job('scan',{w,h,range:width/2,centre:x,mode,rows,o})
  if(!saveFile&&(generation!==v||!el.isConnected))return
  const c=saveFile?document.createElement('canvas'):el
  if(bytes)paint(c,bytes,w,h,table)
  else{c.width=w;c.height=h}
  const ctx=c.getContext('2d')
  if(kind==='map'){
   const img=shot.canvas
   ctx.drawImage(img,left/mw*img.width,(1-top/mh)*img.height,extent/mw*img.width,extent*h/w/mh*img.height,0,0,w,h)
   const size=Math.max(9,Math.round(Math.min(w,h)*.018))
   ctx.save();ctx.font=size+'px system-ui';ctx.textAlign='right'
   const len=Math.min(w*.68,ctx.measureText(shot.credit).width+12)
   ctx.fillStyle='#ffffffe6';ctx.fillRect(w-len,h-size*1.55,len,size*1.55)
   ctx.fillStyle='#17212a';ctx.fillText(shot.credit,w-5,h-size*.43,len-10);ctx.restore()
   if(shot.logo?.naturalWidth)ctx.drawImage(shot.logo,w-size*5,h-size*3.7,size*5,size*2)
  }
  ctx.globalCompositeOperation='destination-over';ctx.fillStyle='#080a0c';ctx.fillRect(0,0,w,h);ctx.globalCompositeOperation='source-over'
  if(bar){
   const metres=[.01,.02,.05,.1,.2,.5,1,2,5,10,20,50,100,200,500].filter(n=>n<=extent*.235).at(-1)||.01
   const len=metres*w/extent,u=Math.min(w,h*1.6),left=u*.04,top=h-u*.04
   ctx.fillStyle='#05080aba';ctx.fillRect(left-u*.014,top-u*.048,len+u*.028,u*.068)
   ctx.strokeStyle='white';ctx.lineWidth=u*.0033;ctx.beginPath();ctx.moveTo(left,top-u*.009);ctx.lineTo(left,top);ctx.lineTo(left+len,top);ctx.lineTo(left+len,top-u*.009);ctx.stroke()
   ctx.fillStyle='white';ctx.font='500 '+u*.021+'px Arial';ctx.textAlign='center';ctx.fillText(metres+' m',left+len/2,top-u*.014)
  }
  if(saveFile)c.toBlob(blob=>save(blob,stem()+'-'+ping+'-'+(kind==='flat'?'corrected':kind)+'.png'))
 }
 $('figureOptions').oninput=redraw
 on('png',async()=>{const btn=$('png');btn.disabled=true;try{await draw(true)}finally{btn.disabled=false}})
 draw(false)
}
