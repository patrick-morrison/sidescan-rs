import {zip} from 'fflate'
import {qgisFiles} from './qgis.js'
import {rulerLabel} from './ruler.js'
import {contactSheet} from './sheet.js'
import {beamHit,matches,passes,choosePass,waterfallOffset} from './waypoints.js'
import {state,extent,composite,limits,trackPanel,dropped} from './survey.js'
import {readGPX,writeGPX,navigation,restoreLine} from './gpx.js'
import {contacts} from './contacts.js'
import {panels} from './panels.js'
import {contactFeatures,settings,restore,restoreTrack,saveProject,normalise,matchProject} from './projects.js'
import {newHandle,request,connect} from './native.js'
import {viewRange,clamp,lower,rad,point,span,bounds,grid,csv,defaults,flags,units} from './core.js'
import {theme,$,text,active,show,on,toast,modal,save,clock,icon,context,palette,palettes,paint} from './ui.js'
import {chart} from './chart.js'
import {quickSearch} from './search.js'
const s=state()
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
function surveyJob(op,g){
 if(op==='map'||op==='tif'&&!g.single)return composite(s,g,job,op==='tif')
 return job(op,g)
}
const layout=panels()
let selectedPing=null
function passControls(step=0){
 const m=s.selected
 const views=m&&s.current&&!s.tool&&['flat','raw'].includes($('mode').value)?passes(s,m):[]
 const index=views.findIndex(v=>v.t===s.current&&v.hit.i===selectedPing)
 if(index<0){show('passes',false);return}
 for(const id of ['prevPass','nextPass'])show(id,views.length>1)
 if(step)return jumpContact(m,views[(index+step+views.length)%views.length])
 const {t,hit}=views[index]
 const heading=(Math.round(t.p.heading[hit.i]/rad)+360)%360
 text('passCount','Pass '+(index+1)+' / '+views.length)
 text('passHeading',String(heading).padStart(3,'0')+'°')
 $('passes').title=t.name+' · '+clock(t.raw.time[hit.i])+' · Heading '+heading+'° · '+(hit.g<0?'Port':'Starboard')
 show('passes',true)
}
on('sheet',()=>{
 const m=s.selected
 if(!m)return
 pause()
 contactSheet(m,passes(s,m),job,v=>jumpContact(m,v))
})
function waypointVisibility(){
 const visible=$('showWaypoints').checked
 $('waypointEye').setAttribute('aria-pressed',String(visible))
 $('waypointEye').innerHTML=icon(visible?'eye':'eyeOff')
 hud();timeline();map.draw()
}
$('showWaypoints').onchange=waypointVisibility
on('waypointEye',()=>{$('showWaypoints').checked=!$('showWaypoints').checked;waypointVisibility()})
on('prevPass',()=>passControls(-1))
on('nextPass',()=>passControls(1))
function jumpContact(m,match=choosePass(s,m),minZoom){
 pause();hideMenu()
 if(s.tool)tool('')
 const mode=$('mode'),raw=mode.value==='raw'
 const reveal=match&&!match.t.visible,changed=s.selected!==m
 if(match){
  const {t,hit}=match
  t.visible=true;map.hold()
  if(t!==s.current)selectTrack(t,{defer:true})
  else token++
  if(Number.isFinite(hit.g)){
   mode.value=raw||!Number.isFinite(waterfallOffset(t,hit,'flat'))?'raw':'flat'
   for(const id of ['in','out','scale'])$(id).disabled=false
   const across=Math.abs(waterfallOffset(t,hit,mode.value))
   s.zoom=Math.min(s.zoom,viewRange(t.raw,hit.i)*.91/Math.max(.01,across))
   displaySpan=0
  }
  s.i=hit.i;hover=null
 }
 s.selected=m;selectedPing=match?.hit.i
 if(changed)contactList.render()
 passControls()
 if(match)update()
 map.focus(m.xy,minZoom)
 if(reveal){trackList.render();redraw()}
 else map.draw()
 if(!match)hud()
}
const contactList=contacts(s,jumpContact,redrawMarks,geojson,(...args)=>download(...args))
const trackList=trackPanel(s,t=>selectTrack(t,{focus:true}),redraw,removeTrack)
const map=chart(s,surveyJob,seek,{locate,navigate,jumpContact,menu,click:pickAction,preview,distance,ruler,reticle})
quickSearch(s,$('mapSearch'),$('searchResults'),item=>{
 if(item.xy){
  const match=choosePass(s,item)
  jumpContact(item,match,18.5)
  if(!match&&s.tracks.length)toast('No visible sidescan pass here')
 }else{
  item.visible=true
  if(item.parts){s.selected=null;redrawMarks()}
  selectTrack(item,{focus:true});trackList.render();redraw()
 }
})
on('saveProject',()=>{if(!batchActive){pause();remember();saveProject(s,map,layout,job)}})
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
let nextKey=0,batchActive=false
function remember(){
 if(!s.current)return
 s.current.mode=$('mode').value
 s.onlyView=$('onlyView').checked
}
function selectTrack(t,{focus=false,keepTool=false,defer=false}={}){
 if(t?.parts){map.focus(t.parts[0][0].xy);redraw();return}
 pause()
 remember()
 if(!defer){s.selected=null;passControls()}
 s.current=t;worker=t?.worker
 token++;displaySpan=0;hover=null;scan=null
 document.body.classList.toggle('gpxOnly',!t)
 if(!keepTool)tool('')
 if(t){
  for(const [key,ch] of [['primary',0],['secondary',1],['down',2]])$('mode').querySelector('[value='+key+']').disabled=!t.raw.channels[ch]
  $('mode').value=t.mode
  if($('mode').selectedOptions[0].disabled)$('mode').value='flat'
  for(const id of ['in','out','scale'])$(id).disabled=['down','primary','secondary'].includes($('mode').value)
  $('onlyView').checked=t.onlyView
  text('badge',t.demo?'EXCERPT':t.name.slice(-3).toUpperCase());text('name',t.demo?'Sample':t.name)
  $('name').title=t.name
  if(DESKTOP)document.title=t.name
  controls();summary();if(!defer)update()
  if(focus){t.visible=true;if(t.p.good[t.i])map.focus(point(t.p,t.i))}
 }else{
  show('processing',false)
  text('badge','GPX');text('name','Waypoints & tracks');text('summary','')
  for(const id of ['coords','speed','hdg','temperature'])text(id,'')
 }
 $('onlyTrack').disabled=!t
 $('tune').disabled=!!t?.partial
 trackList.render();contactList.render();map.draw()
}
function redraw(fit=false){
 passControls()
 if(fit)map.fit()
 map.invalidate()
}
function removeTrack(t){
 if(t.parts)s.lines.splice(s.lines.indexOf(t),1)
 else{
  s.tracks.splice(s.tracks.indexOf(t),1);end(t.worker)
  for(const m of s.contacts)if(m.track===t.key)Object.assign(m,{track:null,g:null,i:null,file:t.name})
  if(s.current===t)selectTrack(s.tracks.find(t=>t.visible)||s.tracks[0]||null)
 }
 if(!s.tracks.length&&!s.lines.length&&!s.contacts.length){
  show('welcome',true);document.body.classList.add('starting');trackList.toggle(false)
 }
 redraw();contactList.render()
}
function showSurvey(){
 document.body.classList.remove('starting');show('welcome',false)
 show('saveProject',!s.demo)
}
function makeTrack(file,w,data,v,demo){
 const {raw:r,p}=data
 while(s.tracks.some(t=>t.key==='recording-'+(nextKey+1)))nextKey++
 const t={raw:r,p,worker:w,file,key:v?.key||'recording-'+(++nextKey),name:file.name,demo,
  visible:true,o:settings(v),mode:'flat',onlyView:false,selection:null,zoom:1,slice:[0,r.n-1],
  i:demo?589:Math.max(0,p.usable.findIndex((val,i)=>val&&i>=Math.min(120,r.n*.2)))}
 restoreTrack(t,v)
 t.box=bounds(t)
 return t
}
async function loadBatch(files,project=null,demo=false){
 if(batchActive){toast('Finish the current import first.');return}
 batchActive=true
 pause();hideMenu();trackList.toggle(false)
 if($('modal').open)$('modal').close()
 let cancelled=false,preview=null,committed=false
 const staged=[],lines=[],marks=[],warnings=[]
 const clear=()=>{
  for(const t of s.tracks)end(t.worker)
  s.tracks=[];s.contacts=[];s.lines=[];s.selected=null;s.current=null;worker=null;scan=null;s.pin=null
 }
 $('saveProject').disabled=true
 try{
  const docs=files.filter(f=>/\.geojson$/i.test(f.name))
  if(!DESKTOP&&docs.length){
   if(docs.length!==1)throw Error('Select one project at a time')
   const found=await matchProject(docs[0],[...s.tracks.filter(t=>!t.demo).map(t=>t.file),...files.filter(f=>/\.sl[23]$/i.test(f.name))])
   files=found.files;project=found.project
  }
  if(project)project=normalise(project)
  if(project&&(s.tracks.some(t=>!t.demo)||s.contacts.length||s.lines.length)&&!confirm('Replace the open survey with this project? Save any edits first.'))return
  const logs=files.filter(f=>/\.sl[23]$/i.test(f.name))
  if(!project)logs.sort((a,b)=>Number(!!a.streaming)-Number(!!b.streaming)||a.name.localeCompare(b.name,undefined,{numeric:true}))
  for(const file of files.filter(f=>/\.gpx$/i.test(f.name))){
   try{
    if(file.size>64*1024*1024)throw Error('GPX exceeds 64 MB')
    const data=readGPX(file.xml??await file.text(),file.name)
    for(const m of data.contacts)marks.push(m)
    lines.push(...data.lines)
   }catch(e){warnings.push(file.name+' · '+e.message)}
  }
  if(project&&logs.length!==project.tracks.length)throw Error('Missing recording')
  if(project)for(const f of project.contacts)if(f.properties?.kind==='gpx')restoreLine(f)
  const replace=!!project||s.demo&&!demo&&!!(logs.length||lines.length||marks.length)
  const initial=!s.current&&!s.contacts.length&&!s.lines.length
  for(const [index,file] of logs.entries()){
   if(cancelled)break
   const v=project?.tracks[index]
   if(!project&&[...s.tracks,...staged].some(t=>t.name===file.name&&t.file.size===file.size&&t.file.sourceId===file.sourceId&&t.file.webkitRelativePath===file.webkitRelativePath&&t.file.lastModified===file.lastModified)){
    warnings.push('Already open · '+file.name);continue
   }
   const w=loading=createWorker()
   const status=logs.length>1?(index+1)+' / '+logs.length+' · ':''
   const canPreview=initial&&!project&&index===0&&DESKTOP
   $('loading').classList.toggle('stream',!initial||!!preview)
   busy(status+(file.streaming?'Fetching ':'Reading ')+file.name,()=>{
    cancelled=true
    if(preview?.worker===w)window.__TAURI__.core.invoke('cancel_read',{id:w.id})
    else end(w)
    busy()
   })
   if(DESKTOP)window.sonarPreview=async id=>{
    if(!canPreview||id!==w.id||loading!==w||cancelled)return
    try{
     const data=await job('preview',{},w)
     if(loading!==w||cancelled||preview&&data.raw.n<=preview.raw.n)return
     if(!preview){
      preview=makeTrack(file,w,data,null,false);preview.partial=true
      s.tracks.push(preview);showSurvey();selectTrack(preview);map.open()
     }else{
      Object.assign(preview,data);preview.box=bounds(preview);w.lines=null;token++
      summary();update();map.refresh()
     }
     $('loading').classList.add('stream');text('message',status+fmt(data.raw.n)+' pings · reading from disk')
    }catch(e){if(loading===w&&!cancelled)toast(e.message)}
   }
   try{
    const data=await job('load',{file,o:settings(v)},w)
    loading=null
    if(cancelled)break
    if(w===preview?.worker){
     Object.assign(preview,data,{partial:false});preview.box=bounds(preview);w.lines=null;token++
     if(s.current===preview){summary();update();$('tune').disabled=false}map.refresh()
    }else{
     const t=makeTrack(file,w,data,v,demo)
     if(initial&&index===0&&!project&&logs.length>1){
      preview=t;s.tracks.push(t);showSurvey();selectTrack(t);map.open()
     }else if(preview&&!project){
      s.tracks.push(t);trackList.render();map.fit(true);redraw()
     }else staged.push(t)
    }
    if(data.raw.warn)warnings.push(file.name+' · '+data.raw.warn)
   }catch(e){
    if(preview?.worker!==w)end(w)
    if(cancelled)break
    if(project)throw e
    warnings.push(file.name+' · '+e.message)
   }
  }
  if(cancelled)return
  if(!staged.length&&!marks.length&&!lines.length&&!preview&&!project)throw Error(warnings.join(' · ')||'Choose SL2, SL3 or GPX files, or a project.')
  if(replace)clear()
  s.tracks.push(...staged)
  committed=true
  for(const m of marks)s.contacts.push(m)
  s.lines.push(...lines)
  if(project)restore(s,project,layout)
  const chosen=s.tracks.find(t=>t.key===project?.current)||s.current||s.tracks[0]||null
  $('find').value='';$('mapSearch').value='';$('mapSearch').blur();selectTrack(chosen);showSurvey()
  if(project){contactList.toggle(!!project.list);waypointVisibility()}
  if(initial||replace)map.open(project?.map)
  if(!project?.map&&(s.tracks.length>1||lines.length||marks.length||!s.current))map.fit(!!logs.length)
  redraw()
  if(!project&&s.tracks.length+s.lines.length>1)trackList.toggle(true)
  if(warnings.length)toast(warnings.join(' · '))
 }catch(e){
  if(e.missing){
   modal(e.message,'<p id="missing"></p><input type="file" multiple hidden accept=".sl2,.sl3" id="originals"><button class="primary" id="relink">Choose recordings</button>')
   text('missing',e.missing.join(' · '))
   on('relink',()=>$('originals').click())
   $('originals').onchange=e=>loadBatch([...files,...e.target.files])
  }else toast(e.message||String(e))
 }
 finally{
  if(preview?.partial&&s.tracks.includes(preview))removeTrack(preview)
  if(!committed)for(const t of staged)end(t.worker)
  loading=null;batchActive=false;busy()
  $('saveProject').disabled=s.tracks.some(t=>t.partial)
 }
}
function demo(){
 if(!SAMPLE||s.current||s.lines.length||s.contacts.length)return
 const data=atob(SAMPLE),buf=new Uint8Array(data.length)
 for(let i=0;i<data.length;i++)buf[i]=data.charCodeAt(i)
 loadBatch([new File([buf],'Sample.sl2')],null,true)
}
on('open',()=>$('file').click());on('browseLog',()=>$('open').click())
on('addFiles',()=>$('open').click())
for(const id of ['browseFolder','addFolder'])on(id,()=>$('folder').click())
on('importGPX',()=>$('gpxInput').click())
for(const id of ['file','folder','gpxInput'])$(id).onchange=e=>{
 let files=Array.from(e.target.files);e.target.value=''
 if(id==='folder')files=files.filter(f=>/\.(sl[23]|gpx)$/i.test(f.name)&&!f.name.startsWith('.'))
 if(files.length)loadBatch(files)
 else toast('No recordings or GPX files found')
}
window.ondragover=e=>{e.preventDefault();show('drop',true)}
window.ondragleave=e=>{if(!e.relatedTarget)show('drop',false)}
window.ondrop=async e=>{
 e.preventDefault();show('drop',false)
 if(!DESKTOP)try{await loadBatch(await dropped(e.dataTransfer))}catch(err){toast(err.message)}
}
function seek(i,quiet=false){
 if(!s.raw)return
 if(s.selected&&selectedPing!==i){s.selected=null;passControls();contactList.render()}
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
 const temp=r.temperature[i]
 text('temperature',Number.isFinite(temp)&&temp>=-3&&temp<=50?temp.toFixed(1)+' °C':'')
 text('speed',r.speed[i].toFixed(1)+' kn')
 text('hdg',((p.heading[i]/rad+360)%360).toFixed(0).padStart(3,'0')+'°')
 text('coords',p.good[i]?p.lat[i].toFixed(6)+'°, '+p.lon[i].toFixed(6)+'°':'No position')
 text('scale',+s.zoom.toFixed(2)+'×')
 render();timeline();map.update()
}
let displaySpan=0,spanTime=0,spanFrame=0,spanMode=''
function rowsFor(w,h){
 const {raw:r,p,i}=s,mode=$('mode').value,aux=['primary','secondary','down'].includes(mode)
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
let visibleMarks=[]
function hud(){
 visibleMarks=[]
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
 if(!aux&&$('showWaypoints').checked)for(const m of s.contacts)for(const hit of matches(s.current,m)){
  const v=yy(hit.i)
  if(v<32||v>h)continue
  const u=xx(waterfallOffset(s.current,hit,mode))
  if(!Number.isFinite(u)||u<0||u>w)continue
  const selected=m===s.selected&&hit.i===selectedPing
  x.fillStyle=gold;x.strokeStyle='#231603';x.beginPath();x.arc(u,v,selected?7:5,0,7);x.fill();x.stroke()
  x.font='600 11px system-ui';x.fillStyle='white';x.shadowColor='black';x.shadowBlur=5
  const width=x.measureText(m.name).width,left=u+width+18>w
  const labelX=u+(left?-1:1)*(selected?18:9),labelY=Math.max(44,v)
  visibleMarks.push({u,v,m,hit,x:left?labelX-width:labelX,y:labelY,width})
  x.textAlign=left?'right':'left';x.fillText(m.name,labelX,labelY)
  x.shadowBlur=0
  if(selected&&!s.pin)reticle(x,u,v)
 }
 x.shadowBlur=0
 if(s.a&&!aux){
  const pos=m=>m?.track===s.current.key&&Number.isFinite(m.g)?
   [xx(mode==='flat'?m.g:(m.g<0?-1:1)*Math.hypot(m.g,p.bed[m.i])),yy(m.i)]:null
  const a=pos(s.a),b=pos(s.target)
  if(a||b)ruler(x,a||b,a&&b,w,h)
  else show('readout',false)
 }else if(s.a)show('readout',false)
 if(!s.pin&&!aux&&s.selected?.temporary&&selectedPing!=null){
  const hit=matches(s.current,s.selected).find(h=>h.i===selectedPing)
  const u=hit&&xx(waterfallOffset(s.current,hit,mode))
  if(Number.isFinite(u))reticle(x,u,yy(hit.i))
 }
 const pin=s.pin
 if(pin&&!aux&&pin.track===s.current.key&&Number.isFinite(pin.g)){
  const g=pin.g
  reticle(x,xx(mode==='flat'?g:Math.sign(g)*Math.hypot(g,p.bed[pin.i])),yy(pin.i))
 }
 if(hover&&!s.pin&&!s.a){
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
function ruler(ctx,a,b,w,h){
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
 const isMap=ctx.canvas.id==='overlay',label=$(isMap?'mapReadout':'readout')
 // Don't label a lone ping when both clicks were on the map.
 if(!s.target||!b&&s.a.u==null&&s.target.u==null){label.hidden=true;return}
 const value=distance(s.a.xy,s.target.xy).toFixed(2)+' m'
 if(label.textContent!==value)label.textContent=value
 label.classList.toggle('fixed',s.done)
 if(label.disabled===s.done)label.disabled=!s.done
 if(label.hidden)label.hidden=false
 const pos=rulerLabel(a,b||a,w,h,label.offsetWidth,label.offsetHeight,isMap)
 if(!pos){label.hidden=true;return}
 label.style.left=pos[0]+'px';label.style.top=pos[1]+'px'
}
function distance(a,b){const [mx,my]=units((a[1]+b[1])/2);return Math.hypot((a[0]-b[0])*mx,(a[1]-b[1])*my)}
function locationAt(e){
 if(!scan)return
 const {rows,range,mode,aux}=scan,{offsetX:u,offsetY:v}=e,el=$('hud')
 const i=rows[Math.floor(v/el.clientHeight*rows.length)]
 if(!(i>=0))return
 const raw=aux?range*u/el.clientWidth:(u/el.clientWidth*2-1)*range
 const d=s.p.bed[i],g=mode==='flat'?raw:Math.sign(raw)*Math.sqrt(raw*raw-d*d)
 const xy=!aux&&s.p.good[i]&&d&&Math.abs(g)<=span(s.raw,s.p,i)?point(s.p,i,g):null
 return {u,v,i,raw,g,xy,track:s.current.key}
}
function tool(name){
 cropStart=null;show('box',false);active('figure',name==='figure')
 s.tool=name;s.a=null;s.target=null;s.done=false;map.draw();passControls()
 show('readout',false);show('mapReadout',false);show('mapCrop',name==='figure');show('mapBox',false)
 document.body.classList.toggle('measuring',name==='measure')
 for(const id of ['edit','mark','measure'])active(id,name===id)
 text('hint',({figure:'Drag to select · Esc to cancel',edit:'Click the first bottom return to anchor · Esc to finish',mark:'Click a point in either view · Esc to cancel',measure:'Choose points in either view · Esc to cancel'})[name]||'')
 hud()
}
for(const id of ['edit','mark','measure'])on(id,()=>{
 if(!s.raw&&id==='edit')return
 pause()
 if(id==='edit'){$('mode').value='raw';s.zoom=1;show('processing',false)}
 else if(['down','primary','secondary'].includes($('mode').value))$('mode').value='flat'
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
 let nearest=Infinity,match=Infinity,contact=null,near=null
 for(const t of s.tracks){
  if(!t.visible)continue
  const {p,raw:r}=t,[lo,hi]=limits(t)
  for(let j=lo;j<=hi;j++){
   if(!p.good[j])continue
   const x=(xy[0]-p.lon[j])*p.mx,y=(xy[1]-p.lat[j])*p.my,d=x*x+y*y
   if(d<nearest){nearest=d;near={i:j,track:t.key}}
   if(d>r.range[j]**2)continue
   const hit=beamHit(t,xy,j)
   if(!hit)continue
   const {g:across,error:along}=hit
   const cost=along+(p.usable[j]?0:2)+(t===s.current?0:.35)+((j<t.slice[0]||j>t.slice[1])?.25:0)+Math.abs(j-t.i)*1e-8
   if(cost<match){match=cost;contact={xy,i:j,track:t.key,g:across}}
  }
 }
 return contact||{xy,i:null,track:null,g:null,near}
}
function navigate(m){
 const hit=m.near||m,t=s.tracks.find(t=>t.key===hit.track)
 if(!t)return
 map.hold()
 if(t!==s.current)selectTrack(t,{keepTool:true})
 seek(hit.i)
}
function preview(m,done=false){
 if(s.done||!s.a)return
 s.target=m?.xy?m:null;s.done=done
 text('hint',s.target?'':'Choose end point · Esc to cancel')
 map.draw();hud()
}
for(const id of ['readout','mapReadout'])on(id,()=>tool(''))
function pickAction(e,m){
 pause()
 if(!m?.xy)return toast('Choose a seabed return with a valid depth and position.')
 if(s.tool!=='measure')return menu(e,m)
 if(!s.a||s.done){s.done=false;s.a=m;if(m.u==null&&m.g!=null){navigate(m)}else if(m.u!=null)map.reveal(m.xy);preview(null);return}
 preview(m,true)
}
const quick=$('quick')
let resumeMenu
function hideMenu(resume=false){
 const start=resumeMenu
 resumeMenu=null
 quick.hidden=true
 if(s.pin){s.pin=null;hud();map.draw()}
 if(resume===true&&start&&!playback)start()
}
document.addEventListener('pointerdown',e=>{
 if(!quick.hidden&&!quick.contains(e.target))hideMenu(!e.target.closest('button,input,select'))
},true)
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!quick.hidden){e.preventDefault();hideMenu(true)}})
window.addEventListener('blur',hideMenu)
window.addEventListener('resize',hideMenu)
function menu(e,m){
 if(!m?.xy)return toast('Choose a georeferenced bottom return in raw or corrected sidescan.')
 const playing=!!playback
 pause();drag=null;tool('');hideMenu()
 let resume=playing?play:null
 const coords=m.xy[1].toFixed(7)+', '+m.xy[0].toFixed(7)
 s.pin=m;hover=null;map.hover(null)
 if(m.u==null&&Number.isFinite(m.g)){
  // Map annotation previews the return, sometimes on a different pass.
  if(playing){
   const original=s.current,follow=map.snapshot().follow
   const preview=s.tracks.find(t=>t.key===m.track)
   const {i,zoom}=preview,mode=preview===original?$('mode').value:preview.mode
   resume=()=>{
    preview.i=i;preview.zoom=zoom;$('mode').value=mode
    if(preview!==original)selectTrack(original,{defer:true})
    else for(const id of ['in','out','scale'])$(id).disabled=['down','primary','secondary'].includes(mode)
    map.following(follow);displaySpan=0;token++;update();play()
   }
  }
  if(s.current?.key!==m.track)navigate(m)
  if(['primary','secondary','down'].includes($('mode').value)){$('mode').value='flat';$('mode').onchange()}
  const across=$('mode').value==='raw'?Math.hypot(m.g,s.p.bed[m.i]):Math.abs(m.g)
  s.zoom=Math.min(s.zoom,viewRange(s.raw,m.i)*.91/Math.max(.01,across))
  displaySpan=0
  map.hold();seek(m.i)
 }else if(m.u!=null)map.reveal(m.xy)
 resumeMenu=resume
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
  s.contacts.push({xy:m.xy,track:m.track,i:m.i,g:m.g,name:label.value.trim()||'Contact '+(s.contacts.length+1),bed:m.track?s.p.bed[m.i]:null,bearing:m.track?s.p.heading[m.i]/rad:null})
  s.selected=s.contacts.at(-1);selectedPing=m.i;$('find').value='';hideMenu(true);redrawMarks()
 }
 on('measureHere',()=>{hideMenu();tool('measure');s.a=m;preview(null)})
 on('copyHere',async()=>{
  try{await navigator.clipboard.writeText(coords)}
  catch{
   label.value=coords;label.focus();label.select()
   if(!document.execCommand('copy'))return toast('Press ⌘C or Ctrl+C to copy')
  }
  hideMenu(true);toast('Coordinates copied')
 })
}
$('hud').onpointerup=e=>{
 if(e.button!==0||e.ctrlKey)return
 if(cropStart){
  const rect=cropRect(e);cropStart=null;show('box',false)
  if(rect.w<10||rect.h<10)return
  tool('');figure(rect);return
 }
 const tap=drag&&Math.abs(e.clientY-drag.y)<3?drag:null
 drag=null
 if(tap){
  const {offsetX:x,offsetY:y}=e
  const mark=visibleMarks.find(a=>Math.hypot(a.u-x,a.v-y)<9)||
   visibleMarks.find(a=>x>=a.x&&x<=a.x+a.width&&Math.abs(a.y-y)<8)
  if(mark)return jumpContact(mark.m,{t:s.current,hit:mark.hit})
  seek(tap.i)
 }else render()
}
$('hud').onpointercancel=()=>{drag=null;cropStart=null;show('box',false)}
function scrollRecording(e){
 if(e.target.closest('select'))return
 e.preventDefault()
 if(cropStart||selectionStart!=null||!e.deltaY)return
 if(e.ctrlKey||e.metaKey)zoom(Math.sign(-e.deltaY))
 else if(s.raw)seek(s.i+Math.sign(e.deltaY)*Math.ceil(Math.abs(e.deltaY)*.26))
}
for(const id of ['hud','timeline'])$(id).addEventListener('wheel',scrollRecording,{passive:false})
function zoom(k){
 if(['primary','secondary','down'].includes($('mode').value))return
 s.zoom=k?clamp(s.zoom*2**(k/2),.5,8):1;update()
}
on('in',()=>zoom(1));on('out',()=>zoom(-1));on('scale',()=>zoom(0))
$('mode').onchange=()=>{
 tool('');s.zoom=1
 for(const id of ['in','out','scale'])$(id).disabled=['down','primary','secondary'].includes($('mode').value)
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
 if($('showWaypoints').checked)for(const m of s.contacts)for(const hit of matches(s.current,m)){x.fillStyle=gold;x.fillRect(X(hit.i)-2,1,4,9)}
 const u=X(i)
 x.fillStyle='#103a42';x.fillRect(u-.7,2,1.4,h-22)
 x.beginPath();x.arc(u,Y(i),4.5,0,7);x.fill();x.strokeStyle='#143d39';x.stroke()
 x.beginPath();x.moveTo(u-5,0);x.lineTo(u+5,0);x.lineTo(u,7);x.fill()
}
const timeIndex=e=>lower(s.raw.time,clamp(e.offsetX/$('line').clientWidth,0,1)*s.raw.time.at(-1))
$('line').onpointerdown=e=>{
 if(!s.p)return
 $('line').setPointerCapture(e.pointerId)
 if(e.shiftKey){s.onlyView=false;$('onlyView').checked=false;selectionStart=timeIndex(e);pause()}
 else{seek(timeIndex(e))}
}
$('line').onpointermove=e=>{
 if(!$('line').hasPointerCapture(e.pointerId))return
 if(selectionStart!=null){s.selection=[selectionStart,timeIndex(e)].sort((a,b)=>a-b);timeline()}
 else seek(timeIndex(e))
}
$('line').onpointerup=()=>{if(selectionStart!=null){selectionStart=null;summary();map.refresh()}}
function pause(){resumeMenu=null;cancelAnimationFrame(playback);playback=0;$('play').innerHTML=icon('play')}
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
 if($('modal').open||e.target.matches('input,select')||!quick.hidden||!$('welcome').hidden)return
 if(e.key==='/'||(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){
  e.preventDefault()
  document.body.classList.remove('scanOnly');active('fullScan',false)
  $('mapSearch').focus();$('mapSearch').select();return
 }
 if(e.key==='Escape'&&s.selected?.temporary){s.selected=null;redrawMarks()}
 if(e.code==='Space'&&e.target.closest('#passes'))return
 if(e.code==='Space'){e.preventDefault();play()}
 if(e.key==='Escape'){tool('');show('processing',false);show('layerList',false);show('timePanel',false);trackList.toggle(false);if(s.p){summary();timeline();map.refresh()}}
 if(e.key==='ArrowRight')seek(s.i+1)
 if(e.key==='ArrowLeft')seek(s.i-1)
}
for(const [id,cls] of [['fullScan','scanOnly'],['fullMap','mapOnly']])on(id,()=>{
 document.body.classList.toggle(cls);active(id,document.body.classList.contains(cls))
})
new ResizeObserver(()=>{if(s.p){render();timeline()}}).observe($('scanView'))
function redrawMarks(){passControls();contactList.render();hud();map.draw();timeline()}
async function adjust(){
 if(!s.raw)return
 const t=s.current,v=t.revision=(t.revision||0)+1
 const {p}=await job('adjust')
 if(v!==t.revision)return
 t.p=p;t.box=bounds(t);passControls()
 if(t===s.current){token++;summary();update()}
 map.invalidate()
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
if(DESKTOP)connect(loadBatch,(id,value)=>{if(loading?.id===id)$('progress').value=value},busy)
else if(SAMPLE)demo()
else window.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s'&&$('welcome').hidden){e.preventDefault();$('saveProject').click()}})
const stem=()=>s.tracks.length===1?s.name.replace(/\.sl[23]$/i,''):'Survey'
const download=(bytes,type,suffix)=>save(new Blob([bytes],{type}),stem()+suffix)
function geojson(){
 const features=contactFeatures(s)
 download(JSON.stringify({type:'FeatureCollection',features},null,2),'application/geo+json','-contacts.geojson')
}
function exportGPX(points,lines){
 try{download(writeGPX(points,lines),'application/gpx+xml',lines.length?(s.tracks.length===1?'-survey.gpx':'.gpx'):'-contacts.gpx')}
 catch(e){if($('modal').open)$('modal').close();toast(e.message)}
}
on('pointGPX',()=>exportGPX(s.contacts,[]))
function exportDialog(){
 pause()
 modal('Export','<div id="sonarExports"><h3>Corrected mosaic</h3><label>Extent<select id="area"><option value="map">Map view</option><option value="all">All visible tracks</option><option value="scan">Active waterfall</option></select></label><label>Pixel size<select id="resolution">'+[.05,.1,.2,.25,.5,1,2,5,10].map(r=>'<option value="'+r+'">'+r+' m</option>').join('')+'</select></label><p id="details"></p><div class="row"><button class="primary" id="qgz" title="Mosaic, survey tracks, bottom picks, contacts and GPX lines in one .qgz">Export to QGIS</button><button id="tif">Save GeoTIFF</button></div><h3>Survey data</h3><button id="saveCsv">Active pings · CSV</button><button id="recipe">Active processing · JSON</button><p id="scope"></p></div><h3>Plotter</h3><div id="gpxOptions"><label><input type="checkbox" id="gpxPoints"> Contacts as waypoints</label><label><input type="checkbox" id="gpxSurvey"> Visible sonar tracks</label><label><input type="checkbox" id="gpxLines"> Visible GPX tracks and routes</label></div><div class="row"><button class="primary" id="exportGPX">Save GPX</button><button id="marks">Contacts · GeoJSON</button></div>')
 const survey=s.tracks.filter(t=>t.visible),lines=s.lines.filter(t=>t.visible)
 $('gpxPoints').checked=!!s.contacts.length
 $('gpxPoints').disabled=!s.contacts.length
 $('gpxSurvey').checked=!s.contacts.length&&!!survey.length
 $('gpxSurvey').disabled=!survey.length
 $('gpxLines').checked=!!lines.length
 $('gpxLines').disabled=!lines.length
 $('marks').disabled=!s.contacts.length;on('marks',geojson)
 on('exportGPX',()=>{
  const output=$('gpxLines').checked?[...lines]:[]
  if($('gpxSurvey').checked)for(const t of survey)output.push({name:t.name.replace(/\.sl[23]$/i,''),kind:'trk',parts:navigation(t,limits(t))})
  exportGPX($('gpxPoints').checked?s.contacts:[],output)
 })
 show('sonarExports',!!s.p)
 if(!s.p)return
 const [a,b]=limits(s.current)
 text('scope',survey.length+' visible · Active log · '+(s.selection?'Time selection · ':'')+fmt(b-a+1)+' pings · WGS84 · 8-bit intensity · 0 is no data')
 $('area').value='all';$('resolution').value='0.1'
 let opts
 function recalc(){
  try{
   const area=$('area').value,[lo,hi]=area==='scan'||(area==='map'&&$('onlyView').checked)?s.slice:[a,b]
   const box=area==='map'?map.getBox():area==='all'?extent(s):bounds(s,lo,hi)
   if(!box||(area==='scan'?!s.p.good.some(Boolean):!survey.length))throw Error('No position available.')
   opts={...grid(s,box,+$('resolution').value),lo,hi,single:area==='scan'}
   text('details',fmt(opts.w)+' × '+fmt(opts.h)+' px · '+(opts.w*opts.h/1e6).toFixed(1)+' MB')
   $('details').className='';$('qgz').disabled=$('tif').disabled=false
  }catch(e){opts=null;text('details',e.message);$('details').className='problem';$('qgz').disabled=$('tif').disabled=true}
 }
 function fitResolution(){
  const select=$('resolution')
  recalc()
  while(!opts&&select.selectedIndex<select.options.length-1){select.selectedIndex++;recalc()}
 }
 $('area').onchange=fitResolution;$('resolution').onchange=recalc;fitResolution()
 on('saveCsv',()=>download(csv(s,a,b),'text/csv','-pings.csv'))
 on('recipe',()=>download(JSON.stringify({file:s.name,bytes:s.raw.bytes,settings:s.o,extent:opts,selection:s.selection,warning:s.raw.warn,channels:s.raw.channels,format:'WGS84 · display intensity · NoData 0',palette:$('palette').value},null,2),'application/json','-processing.json'))
 for(const id of ['qgz','tif'])on(id,async()=>{
  const g=opts,button=$(id),label=button.textContent,details=$('details')
  const controls=[$('tif'),$('qgz'),$('area'),$('resolution')]
  for(const el of controls)el.disabled=true
  button.textContent='Building mosaic…'
  try{
   const result=await surveyJob('tif',g)
   if(!button.isConnected)return
   if(id==='qgz'){
    button.textContent='Packaging…'
    const tracks=(g.single?[s.current]:survey).map(t=>{
     const [lo,hi]=g.single?[g.lo,g.hi]:limits(t)
     return {t,lo,hi}
    })
    const files=qgisFiles({bbox:g.bbox,bytes:result.bytes,colors:palettes[$('palette').value],
     tracks,contacts:contactFeatures(s),lines,showTrack:$('showTrack').checked,showWaypoints:$('showWaypoints').checked})
    const data=await new Promise((resolve,reject)=>zip(files,{level:1},(err,out)=>err?reject(err):resolve(out)))
    if(button.isConnected)await download(data,'application/octet-stream','.qgz')
   }else await download(result.bytes,'image/tiff',!g.single&&s.tracks.length>1?'-mosaic.tif':'-'+s.raw.frame[g.lo]+'-'+s.raw.frame[g.hi]+'.tif')
   details.textContent=fmt(result.cells)+' cells with data'
  }catch(e){details.textContent=e.message}
  finally{for(const el of controls)el.disabled=false;button.textContent=label}
 })
}
on('export',exportDialog)
on('help',()=>{
 pause()
 modal('SL2 viewer','<h3>Inspect</h3><p>Drop a folder or add SL2, SL3 and GPX files. Select a name in Tracks to inspect it. Checkboxes control map visibility. Scroll or drag the waterfall or timeline, or click the track. Space plays. Arrow keys step one ping. Time runs up the waterfall.</p><h3>Correct</h3><p>Raw shows slant range and the picked bottom. Corrected uses horizontal range assuming a flat bed. Process lets you place bottom anchors, joined by straight lines. Esc finishes. Shift-drag the timeline to isolate a pass. Use Time → Reset to clear it.</p><h3>Map</h3><p>Positions use smoothed GPS and course over ground. Select a contact in either view or in Contacts. Use the arrows on the waterfall to compare passes from visible tracks. The angle is boat heading. Sheet compares corrected crops at one scale. North up rotates each crop by its heading at the contact. Beam arrows point from the boat towards the contact. Distinct angles keeps views at least 15° apart by beam direction. Layers → Waypoints hides markers in both views. Check turns and transducer offsets before relying on a contact. The mosaic masks the centre and slow or tight turns. 3D shows depth picks along survey lines. Colour indicates depth and the vertical slider exaggerates relief. 3D interpolates smoothed bottom picks between tracks. Sidescan drape adds imagery to that surface. Soundings shows individual picks. Online basemaps request tiles for the visible area. Choose Offline grid in Layers to disable imagery.</p><h3>Save</h3><p>Choose Screenshot and drag a box on the waterfall or map. Pan or zoom in the preview, then save a PNG. Export saves GIS files and settings. Right-click either view to mark, measure or copy coordinates. '+(DESKTOP?'Save project keeps your settings and contacts in GeoJSON. Keep the original recordings.':'Open the project with its recordings to resume in the browser.')+'</p>'+(SAMPLE&&!s.current&&!s.lines.length&&!s.contacts.length?'<button id="sample">Open Sample</button>':''))
 if($('sample'))on('sample',()=>{$('modal').close();demo()})
})
function timeFilter(a,b,follow=false){
 if(!s.p)return
 s.onlyView=follow;$('onlyView').checked=follow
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
  const [lo,hi]=limits(s.current)
  const left=x-width/2,top=y+width*h/w/2
  const bbox=shot?[west+left/p.mx,south+(top-width*h/w)/p.my,west+(left+width)/p.mx,south+top/p.my]:null
  const {bytes}=kind==='map'?{}:shot?await surveyJob('map',{w,h,bbox,lo,hi,o}):await job('scan',{w,h,range:width/2,centre:x,mode,rows,o})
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
