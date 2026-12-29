import {limits,extent as surveyBounds} from './survey.js'
import {imagery} from './imagery.js'
import {theme,$,active,show,text,on,toast,context,paint} from './ui.js'
import {units,point,span,clamp} from './core.js'
import {relief,loadTerrain,depthSurface,draw3D,drawSoundings,moveMarker} from './terrain.js'
const dem=DEM?loadTerrain(DEM):Promise.resolve()
const gold='#ffba56'
export function chart(s,job,seek,actions){
 let background
 show('three',false)
 showDemLayer()
 function showDemLayer(){$('showDem').parentElement.hidden=!DEM}
 let drawFrame,baseLayer,baseKey,map,follow=true,three=false,extent,patch,revision=0,timer,hover,reset=true,rendering=false,pending=false
 const chart=$('map'),view=$('mapView')
 const size=()=>[view.clientWidth,view.clientHeight]
 function following(b){active('follow',b);follow=b}
 function fit(sonarOnly=false){
  if(!map)return
  const box=sonarOnly&&surveyBounds(s)||surveyBounds(s,true)
  if(!box)return
  following(false)
  map.fitBounds(box,{padding:38,duration:0,maxZoom:18})
  refresh()
 }
 function centre(force=false){
  if(!map||!s.p||!s.p.good[s.i])return
  const loc=point(s.p,s.i),{x,y}=map.project(loc),[w,h]=size()
  if(force||x<w*.18||x>w*.82||y<h*.18||y>h*.82){
   map.jumpTo({center:loc,...(force?{zoom:Math.log2(40075017*Math.cos(loc[1]*Math.PI/180)*Math.max(260,w)/512/180)}:{})})
  }
 }
 function init(){
  if(map)return
  try{
   map=new maplibregl.Map({container:chart,canvasContextAttributes:{preserveDrawingBuffer:true},style:{version:8,sources:{},layers:[{id:'base',type:'background',paint:{'background-color':'#132633'}}]},center:[115.804,-32.006],zoom:16,minZoom:1,maxZoom:22,attributionControl:false,dragRotate:false,pitchWithRotate:false,touchPitch:false,keyboard:false,renderWorldCopies:false})
   map.touchZoomRotate.disableRotation()
   background=imagery(map,refresh)
   const pick=e=>{
    const pos=chart.getBoundingClientRect()
    const xy=map.unproject([e.clientX-pos.left,e.clientY-pos.top])
    return actions.locate([xy.lng,xy.lat])
   }
   chart.addEventListener('contextmenu',e=>{
    e.preventDefault();actions.menu(e,pick(e))
   },true)
   chart.addEventListener('pointermove',e=>{
    if(s.a&&!s.done)actions.preview(pick(e))
   })
   chart.addEventListener('pointerleave',()=>{if(s.a)actions.preview(null)})
   map.on('move',()=>{draw();clearTimeout(timer);timer=setTimeout(refresh,160)})
   map.on('dragstart',()=>following(false))
   map.on('click',e=>{
    if(!s.tool&&$('showWaypoints').checked){
     const [X,Y]=transform()
     let selected=null,nearest=9
     for(const m of s.contacts){
      const distance=Math.hypot(X(m.xy[0])-e.point.x,Y(m.xy[1])-e.point.y)
      if(distance<nearest){selected=m;nearest=distance}
     }
     if(selected){actions.jumpContact(selected);return}
    }
    const m=actions.locate([e.lngLat.lng,e.lngLat.lat])
    if(s.tool==='measure'||s.tool==='mark')actions.click(e.originalEvent,m)
    else actions.navigate(m)
   })
  }catch(e){text('notice','MapLibre needs WebGL 2. Try a hardware-accelerated browser.');return}
 }
 function open(v){
  init();if(!map)return
  $('surface').value=['points','depth','drape'].includes(v?.surface)?v.surface:'depth'
  if(three)set3d(false)
  revision++;patch=null;hover=null;reset=true
  if(v?.base)background.set(['wa','offline'].includes(v.base)?v.base:'esri',true)
  map.resize();following(true)
  if(Number.isFinite(v?.zoom)&&Array.isArray(v.center)&&v.center.length===2&&v.center.every(Number.isFinite)&&Math.abs(v.center[0])<=180&&Math.abs(v.center[1])<=85){
   following(!!v.follow);map.jumpTo({center:v.center,zoom:clamp(v.zoom,1,22)})
   if(v.three&&s.p)set3d(true)
  }else if(!s.p){fit();return
  }else if(!s.p.good[s.i]){
   const i=s.p.good.findIndex(Boolean)
   if(i<0){fit();draw();return}
   map.jumpTo({center:point(s.p,i),zoom:17})
  }else centre(true)
  refresh()
 }
 const getBox=()=>{
  if(!map)return null
  const b=map.getBounds()
  return [b.getWest(),b.getSouth(),b.getEast(),b.getNorth()]
 }
 function transform(){
  const [a,b,c,d]=getBox(),[w,h]=size()
  return [(x)=>(x-a)*w/(c-a),(y)=>(d-y)*h/(d-b)]
 }
 async function refresh(){
  clearTimeout(timer);timer=null
  show('three',!!s.p)
  if(!map||!view.clientWidth||!view.clientHeight)return
  if(rendering){pending=true;return}
  rendering=true
  const v=++revision
  const bbox=getBox(),[cw,ch]=size(),q=Math.min(1.7,1450/Math.max(cw,ch))
  const w=Math.round(cw*q),h=Math.round(ch*q)
  const options={bbox,w,h}
  try{
   const style=$('surface').value
   const enabled=(three&&style==='drape'||(!three||!!DEM)&&$('showMosaic').checked)&&s.tracks.some(t=>t.visible)
   const r=enabled?await job('map',options):{}
   await dem
   if(v!==revision)return
   const offline=$('basemap').value==='offline'||three,shade=DEM&&(three||$('showDem').checked)
   const key=[bbox,w,h,!!shade,offline].join()
   if(key!==baseKey){
    baseLayer=shade?relief(options,true,!offline):{n:0};baseKey=key
   }
   const {z,n}=baseLayer,canvas=document.createElement('canvas')
   canvas.width=w;canvas.height=h;if(baseLayer.canvas)canvas.getContext('2d').drawImage(baseLayer.canvas,0,0)
   if(enabled){
    const c=document.createElement('canvas');paint(c,r.bytes,w,h)
    const ctx=canvas.getContext('2d')
    ctx.globalAlpha=Number($('alpha').value)/100;ctx.drawImage(c,0,0)
   }
   const surface=three&&!n&&style!=='points'?depthSurface(s,limits,bbox,canvas,style==='drape'):null
   patch={canvas,z,n,bbox,surface,style}
   text('notice',enabled&&!r.cells?'No mosaic here · check track or filters':'')
   show('credit',!offline);text('source',!offline?'':(n?'Swan River · 2010 multibeam':'Local grid')+(three?' · 3D':'  /  MapLibre'))
   draw()
   if(three)renderTerrain()
  }catch(e){if(e.message!=='Closed')toast(e.message)}
  finally{rendering=false;if(pending){pending=false;refresh()}}
 }
 function renderTerrain(){
  if(!patch)return
  const [a,b,c,d]=patch.bbox
  if(!s.p){set3d(false);return}
  show('surface',!patch.n)
  $('source').classList.toggle('soundings',!patch.n&&(!patch.surface||patch.style!=='drape'))
  if(patch.n){
   draw3D($('terrain'),patch.canvas,patch.z,(c-a)*s.p.mx,(d-b)*s.p.my,+$('height').value,reset)
  }else if(patch.surface){
   const {canvas,z,low,high}=patch.surface
   draw3D($('terrain'),canvas,z,(c-a)*s.p.mx,(d-b)*s.p.my,+$('height').value,reset,s,patch.bbox)
   text('source','Interpolated · '+low.toFixed(1)+'–'+high.toFixed(1)+' m')
   text('notice','')
  }else{
   const result=drawSoundings($('terrain'),s,limits,patch.bbox,+$('height').value,reset)
   if(!result){set3d(false);toast('No depth soundings in view. Fit the survey or check track visibility.');return}
   text('source',(patch.style==='points'?'Along-track depth':'Sparse coverage · soundings only')+' · '+result)
   text('notice','')
  }
  reset=false
 }
 function set3d(b){
  show('surface',false);three=b;reset=true;if(!b)$('source').classList.remove('soundings')
  active('three',b);active('two',!b);show('terrain',b);show('nav',!b);show('exag',b)
  $('overlay').style.visibility=b?'hidden':'visible'
  $('terrain').style.background='#0e1820'
  refresh()
 }
 function draw(){if(!drawFrame)drawFrame=requestAnimationFrame(()=>{drawFrame=null;redraw()})}
 function redraw(capture=false){
  if(!map||three)return
  const c=context('overlay');if(!c)return
  const {ctx,w,h}=c,{raw:r,i}=s,[X,Y]=transform()
  const [mx,my]=units(map.getCenter().lat)
  const p=s.p||{mx,my,good:[]}
  if(patch){
   const [a,b,c,d]=patch.bbox
   ctx.drawImage(patch.canvas,X(a),Y(d),X(c)-X(a),Y(b)-Y(d))
  }
  const [a,b,e,f]=getBox(),mpp=(e-a)*p.mx/w
  const choices=[.1,.2,.5,1,2,5,10,20,50,100,200,500,1000,2000,5000,10000,20000,50000,1e5,1e6,1e7]
  const step=choices.find(x=>x>=mpp*89)||1e7
  ctx.lineWidth=1;ctx.strokeStyle='#b4d9ef1c';ctx.beginPath()
  for(let x=Math.ceil(a*p.mx/step);x<e*p.mx/step;x++){const u=X(x*step/p.mx);ctx.moveTo(u,0);ctx.lineTo(u,h)}
  for(let y=Math.ceil(b*p.my/step);y<f*p.my/step;y++){const v=Y(y*step/p.my);ctx.moveTo(0,v);ctx.lineTo(w,v)}
  ctx.stroke()
  function route({p,raw:r},start,end,color,width){
   ctx.beginPath();let prev=false
   const skip=Math.max(1,Math.min(26,Math.floor(mpp*3)))
   for(let j=start;j<=end;j+=skip){
    const x=X(p.lon[j]),y=Y(p.lat[j])
    if(!p.good[j]||x< -100||y< -100||x>w+100||y>h+100){prev=false;continue}
    if(!prev||r.time[j]-r.time[j-skip]>skip*.9)ctx.moveTo(x,y)
    else ctx.lineTo(x,y)
    prev=true
   }
   ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke()
  }
  if($('showTrack').checked)for(const t of s.tracks){
   if(!t.visible)continue
   const [lo,hi]=limits(t)
   route(t,lo,hi,'#042027bb',3.9);route(t,lo,hi,t===s.current?theme.light:'#effaff',1.5)
   if(t===s.current)route(t,Math.max(lo,t.slice[0]),Math.min(hi,t.slice[1]),theme.light,2.8)
  }
  for(const line of s.lines)if(line.visible){
   ctx.beginPath()
   for(const part of line.parts){
    for(let j=0;j<part.length;j++){
     const [x,y]=part[j].xy
     if(j===0)ctx.moveTo(X(x),Y(y));else ctx.lineTo(X(x),Y(y))
    }
   }
   if(line.kind==='rte')ctx.setLineDash([7,4])
   ctx.strokeStyle='#062136b5';ctx.lineWidth=4;ctx.stroke()
   ctx.strokeStyle='#78dafa';ctx.lineWidth=2;ctx.stroke();ctx.setLineDash([])
  }
  const dot=(xy,color,radius)=>{
   const x=X(xy[0]),y=Y(xy[1])
   ctx.beginPath();ctx.arc(x,y,radius,0,7);ctx.fillStyle=color;ctx.fill();ctx.strokeStyle='#0b1a20';ctx.lineWidth=2;ctx.stroke()
  }
  if($('showWaypoints').checked)for(const m of s.contacts)dot(m.xy,gold,m===s.selected?8:5)
  if(s.current?.visible&&p.good[i]){
   const limit=span(r,p,i),a=point(p,i,-limit),b=point(p,i,limit)
   ctx.strokeStyle='#fffffff0';ctx.lineWidth=1.2;ctx.setLineDash([4,4]);ctx.beginPath();ctx.moveTo(X(a[0]),Y(a[1]));ctx.lineTo(X(b[0]),Y(b[1]));ctx.stroke();ctx.setLineDash([])
   dot(a,'#ff8278',4);dot(b,'#65e2cb',4)
   ctx.save();ctx.translate(X(p.lon[i]),Y(p.lat[i]));ctx.rotate(p.heading[i])
   ctx.beginPath();ctx.moveTo(0,-13);ctx.lineTo(9,10);ctx.lineTo(0,6);ctx.lineTo(-9,10);ctx.closePath();ctx.fillStyle='white';ctx.fill();ctx.strokeStyle='#092028';ctx.lineWidth=2;ctx.stroke();ctx.restore()
  }
  if(hover&&!s.pin&&s.current?.visible)dot(hover,'white',5)
  const pin=s.pin||((s.selected?.temporary||$('showWaypoints').checked)&&s.selected)
  if(pin)actions.reticle(ctx,X(pin.xy[0]),Y(pin.xy[1]))
  if(s.a){
   const pos=m=>[X(m.xy[0]),Y(m.xy[1])]
   actions.ruler(ctx,pos(s.a),s.target?pos(s.target):null,w,h)
  }
  if(capture)return
  ctx.fillStyle='#edf8ff';ctx.shadowColor='#071119';ctx.shadowBlur=4;ctx.textAlign='center';ctx.font='bold 12px system-ui'
  ctx.fillText('N',26,21);ctx.beginPath();ctx.moveTo(26,30);ctx.lineTo(32,49);ctx.lineTo(26,45);ctx.lineTo(20,49);ctx.fill()
  const scale=choices.filter(x=>x<100*mpp).at(-1)||.1
  ctx.textAlign='left';ctx.fillText(scale>=1000?scale/1000+' km':scale+' m',15,h-28)
  ctx.strokeStyle='white';ctx.lineWidth=1.6;ctx.beginPath();ctx.moveTo(16,h-19);ctx.lineTo(16,h-14);ctx.lineTo(16+scale/mpp,h-14);ctx.lineTo(16+scale/mpp,h-19);ctx.stroke()
 }
 on('fit',()=>{if(three)set3d(false);fit(true)});on('two',()=>set3d(false));on('three',()=>set3d(true))
 on('follow',()=>{following(!follow);if(follow)centre(true)})
 on('closer',()=>map.zoomIn());on('farther',()=>map.zoomOut())
 on('layers',()=>{show('timePanel',false);show('layerList',$('layerList').hidden)})
 $('surface').onchange=()=>{refresh()}
 $('height').oninput=()=>{text('factor',$('height').value+'×');renderTerrain()}
 for(const id of ['showMosaic','showTrack','showDem','alpha'])$(id).onchange=refresh
 new ResizeObserver(()=>{if(map&&view.clientWidth){map.resize();refresh()}}).observe(view)
 function capture(){
  if(!map||three)return null
  const result=document.createElement('canvas'),overlay=$('overlay')
  redraw(true)
  result.width=overlay.width;result.height=overlay.height
  const ctx=result.getContext('2d')
  ctx.drawImage(map.getCanvas(),0,0,result.width,result.height);ctx.drawImage(overlay,0,0)
  draw()
  const [a,b,c,d]=getBox()
  return {canvas:result,box:[a,b,c,d],credit:$('credit').hidden?$('source').textContent:$('credit').textContent}
 }
 return {open,refresh,draw,getBox,capture,fit,following,invalidate(){
   revision++;patch=null;draw();refresh()
  },hold(){following(false)},reveal(xy){
   if(!map)return
   const {x,y}=map.project(xy),[w,h]=size()
   if(x<22||x>w-22||y<22||y>h-22)map.jumpTo({center:xy})
  },focus(xy,minZoom=16){
   if(!map)return
   following(false);if(three)set3d(false)
   const centre=map.getCenter()
   if(map.getZoom()<minZoom||Math.abs(centre.lng-xy[0])>1e-9||Math.abs(centre.lat-xy[1])>1e-9)
    map.jumpTo({center:xy,zoom:Math.max(minZoom,map.getZoom())})
  },snapshot:()=>map?{base:$('basemap').value,center:map.getCenter().toArray(),zoom:map.getZoom(),follow,three,surface:$('surface').value}:null,hover(xy){hover=xy;draw()},update(){
  if(three)moveMarker(s.current)
  if(follow&&!three)centre();draw()
  if($('onlyView').checked){if(!timer)timer=setTimeout(refresh,120)}
 }}
}
