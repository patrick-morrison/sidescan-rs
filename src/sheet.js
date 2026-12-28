import {$,modal,save,clock,paint,palette} from './ui.js'
import {rad} from './core.js'
import {cropPass,distinctLooks,sheetFrame,lookAngle} from './waypoints.js'

const canvas=()=>document.createElement('canvas')
let northUp=false
function arrow(ctx,x,y,angle){
 ctx.save();ctx.translate(x,y);ctx.rotate(angle)
 ctx.strokeStyle='#263742';ctx.lineWidth=4;ctx.lineCap='round';ctx.lineJoin='round'
 ctx.beginPath();ctx.moveTo(0,19);ctx.lineTo(0,-19)
 ctx.moveTo(-12,-6);ctx.lineTo(0,-19);ctx.lineTo(12,-6);ctx.stroke();ctx.restore()
}
function caption({t,hit},n){
 const heading=(Math.round(t.p.heading[hit.i]/rad)+360)%360
 return [String(n+1).padStart(2,'0')+'   ·   '+clock(t.raw.time[hit.i]),String(heading).padStart(3,'0')+'°   ·   '+Math.abs(hit.g).toFixed(1)+' m '+(hit.g<0?'port':'stbd')]
}
function panel(c,view,n,bytes,frame,w,h,opt){
 const image=canvas()
 paint(image,bytes,frame.w,frame.h,opt.table)
 c.width=w;c.height=h+(opt.labels?Math.round(w*.085):0)
 const ctx=c.getContext('2d')
 ctx.fillStyle='#0b1014';ctx.fillRect(0,0,w,h)
 ctx.save()
 ctx.beginPath();ctx.rect(0,0,w,h);ctx.clip()
 ctx.translate(w/2,h/2);ctx.rotate(frame.angle)
 ctx.drawImage(image,-frame.w/2,-frame.h/2)
 ctx.restore()
 ctx.scale(w/1000,w/1000)
 const H=1000*h/w
 if(opt.marker){
  ctx.beginPath()
  for(let j=0;j<4;j++){
   const dx=Math.cos(j*Math.PI/2),dy=Math.sin(j*Math.PI/2)
   ctx.moveTo(500+dx*12,H/2+dy*12);ctx.lineTo(500+dx*33,H/2+dy*33)
  }
  ctx.lineWidth=7;ctx.strokeStyle='#0009';ctx.stroke()
  ctx.lineWidth=3;ctx.strokeStyle='white';ctx.stroke()
 }
 if(opt.bar){
  const metres=[.5,1,2,5,10,20].filter(m=>m<=opt.width*.255).at(-1)
  const len=metres*1000/opt.width
  ctx.fillStyle='#060810b3';ctx.fillRect(24,H-99,len+36,76)
  ctx.strokeStyle='white';ctx.lineWidth=4;ctx.beginPath()
  ctx.moveTo(42,H-57);ctx.lineTo(42,H-41);ctx.lineTo(42+len,H-41);ctx.lineTo(42+len,H-57);ctx.stroke()
  ctx.font='500 33px system-ui';ctx.textAlign='center';ctx.fillStyle='white';ctx.fillText(metres+' m',42+len/2,H-62)
 }
 if(opt.labels){
  const [left,right]=caption(view,n)
  ctx.fillStyle='#fff';ctx.fillRect(0,H,1000,88)
  ctx.font='550 36px system-ui';ctx.textAlign='left';ctx.fillStyle='#263742';ctx.fillText(left,opt.north?104:4,H+55)
  if(opt.north){
   ctx.fillText('N',4,H+55);arrow(ctx,52,H+42,0)
   ctx.fillText('Beam',417,H+55);arrow(ctx,550,H+42,lookAngle(view.t,view.hit)*rad)
  }
  ctx.textAlign='right';ctx.fillText(right,996,H+55)
 }
}
export function contactSheet(m,all,job,jump){
 if(!all.length)return
 const distinct=distinctLooks(all)
 let views=all
 modal(m.name+' · Contact sheet',`<div id="sheetTools">
 <label>Width <input id="sheetWidth" type="range" min="4" max="100" step="1" value="24"><output id="sheetMetres">24 m</output></label>
 <select id="sheetColour" aria-label="Sheet colour">${$('palette').innerHTML}</select>
 <label title="Rotate each pass by the heading at the contact. Beam arrows point away from the boat."><input id="sheetNorth" type="checkbox">North up</label>
 <label title="Keep one view per 15° of beam direction, preferring nearer usable returns"><input id="sheetAngles" type="checkbox">Distinct angles</label>
 <label><input id="sheetMark" type="checkbox">Centre</label>
 <label><input id="sheetBar" type="checkbox" checked>Scale bar</label>
 <label><input id="sheetLabels" type="checkbox" checked>Labels</label>
 <button class="primary" id="saveSheet">Save PNG</button></div>
 <div id="sheetError" role="alert" hidden></div><div id="sheetGrid"></div>`)
 const dialog=$('modal'),grid=$('sheetGrid'),btn=$('saveSheet'),tools=$('sheetTools')
 $('sheetAngles').parentElement.hidden=distinct.length===all.length
 $('sheetNorth').checked=northUp
 $('sheetColour').value=$('palette').value
 $('sheetMark').checked=$('showWaypoints').checked
 const tiles=all.map((v,n)=>{
  const b=document.createElement('button'),c=canvas()
  b.title=v.t.name+' · '+caption(v,n).join(' · ')+' · Ping '+v.t.raw.frame[v.hit.i]
  b.setAttribute('aria-label',b.title)
  b.onclick=()=>{dialog.close();jump(v)}
  b.append(c);grid.append(b)
  return c
 })
 let revision=0,cache=[],cacheKey,timer
 const open=()=>dialog.open&&grid.isConnected
 function options(){
  const table=new Uint32Array(256);palette($('sheetColour').value,table)
  return {width:+$('sheetWidth').value,north:$('sheetNorth').checked,bar:$('sheetBar').checked,marker:$('sheetMark').checked,labels:$('sheetLabels').checked,table}
 }
 async function draw(exporting,id){
  if(!open())return
  const opt=options(),cols=Math.min(5,Math.ceil(Math.sqrt(views.length))),rows=Math.ceil(views.length/cols)
  grid.style.setProperty('--cols',cols)
  grid.style.maxWidth=cols===1?'640px':''
  grid.style.margin='auto'
  for(const [n,c] of tiles.entries())c.parentElement.hidden=!views.includes(all[n])
  // Bound the assembled bitmap on large surveys. Render export directly
  // from the samples, independent of window or preview dimensions.
  const w=exporting?Math.floor(Math.min(1600,5200/cols,5400/rows)/4)*4:Math.min(900,Math.ceil(1800/cols))
  const h=Math.round(w*.75),gap=Math.round(w*.028),height=h+(opt.labels?Math.round(w*.085):0)
  const page=exporting?canvas():null
  if(page){
   page.width=cols*(w+gap)+gap;page.height=rows*(height+gap)+gap
   const ctx=page.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,page.width,page.height)
  }
  const key=[opt.width,opt.north,w,h].join()
  if(!exporting&&key!==cacheKey){cache=[];cacheKey=key}
  for(const [n,v] of views.entries()){
   if(!open()||id!==revision)return
   const frame=sheetFrame(v,opt.width,w,h,opt.north)
   const bytes=(!exporting&&cache[n])||(await job('scan',cropPass(v,frame.width,frame.w,frame.h),v.t.worker)).bytes
   if(!open()||id!==revision)return
   if(!exporting)cache[n]=bytes
   const idx=all.indexOf(v),c=exporting?canvas():tiles[idx]
   panel(c,v,idx,bytes,frame,w,h,opt)
   if(page)page.getContext('2d').drawImage(c,gap+n%cols*(w+gap),gap+Math.floor(n/cols)*(height+gap))
  }
  if(page){
   const blob=await new Promise(resolve=>page.toBlob(resolve,'image/png'))
   if(!blob)throw Error('Unable to create PNG')
   if(open())await save(blob,m.name.replace(/[^a-zA-Z0-9 _.-]/g,'_').slice(0,80)+(opt.north?'-north-up':'')+'-passes.png')
  }
 }
 async function run(exporting,id){
  if(!open())return
  try{
   $('sheetError').hidden=true
   await draw(exporting,id)
  }catch(e){
   if(open()&&id===revision){$('sheetError').textContent=String(e);$('sheetError').hidden=false}
  }finally{
   if(open()&&id===revision){
    for(const el of tools.querySelectorAll('input,select,button'))el.disabled=false
    btn.textContent='Save PNG'
   }
  }
 }
 tools.oninput=e=>{
  northUp=$('sheetNorth').checked
  if(e.target.id==='sheetAngles'){
   views=e.target.checked?distinct:all
   cache=[]
  }
  $('sheetMetres').textContent=$('sheetWidth').value+' m'
  btn.disabled=true;clearTimeout(timer)
  const id=++revision
  timer=setTimeout(()=>run(false,id),55)
 }
 btn.onclick=()=>{
  for(const el of tools.querySelectorAll('input,select,button'))el.disabled=true
  btn.textContent='Saving…';run(true,++revision)
 }
 dialog.addEventListener('close',()=>{revision++;clearTimeout(timer);grid.remove();tools.remove();cache=[]},{once:true})
 btn.disabled=true;run(false,++revision)
}
