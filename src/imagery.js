import {$,show,modal,toast} from './ui.js'
const esri='https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
const landgate='https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Locate/MapServer/export?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&format=jpg&f=image'
const sources={
 esri:{url:esri,zoom:19,credit:'Powered by Esri · World Imagery'},
 wa:{url:landgate,zoom:20,size:512,credit:'© State of Western Australia · Landgate / SLIP',bounds:[96,-36,130,-10]}
}
function bingKey(){
 return new Promise(resolve=>{
  modal('Bing Satellite','<p>Microsoft requires an active Bing Maps Enterprise key. The key stays in this session.</p><form id="auth"><input id="key" type="password" required placeholder="Bing Maps key" autocomplete="off"><button class="primary">Connect</button></form>')
  $('key').focus()
  const close=()=>resolve(null)
  $('modal').addEventListener('close',close,{once:true})
  $('auth').onsubmit=e=>{
   e.preventDefault()
   const key=$('key').value.trim()
   $('key').value='';$('modal').removeEventListener('close',close);$('modal').close()
   resolve(key)
  }
 })
}
async function bing(key){
 const r=await fetch('https://dev.virtualearth.net/REST/v1/Imagery/Metadata/Aerial?include=ImageryProviders&uriScheme=https&output=json&key='+encodeURIComponent(key))
 const d=await r.json(),a=d.resourceSets?.[0]?.resources?.[0]
 if(!r.ok||!a?.imageUrl)throw Error()
 const url=a.imageUrl.replace('{subdomain}',a.imageUrlSubdomains?.[0]||'').replace('{culture}','en-AU').replace(/^http:/,'https:')
 if(!url.startsWith('https://')||!url.includes('{quadkey}'))throw Error()
 return {url,zoom:a.zoomMax||19,credit:d.copyright,providers:a.imageryProviders,logo:d.brandLogoUri?.replace(/^http:/,'https:')}
}
export function imagery(map,refresh){
 const picker=$('basemap')
 let current='',ready=false,attempt=0,atlas,firstTile=false
 function credit(){
  const source=sources[current],el=$('credit')
  el.replaceChildren();show('credit',!!source)
  if(!source)return
  const b=map.getBounds(),z=Math.min(source.zoom,Math.round(map.getZoom())+(source.size?0:1))
  const names=(source.providers||[]).filter(p=>p.coverageAreas?.some(area=>{
   const [south,west,north,east]=area.bbox
   return z>=area.zoomMin&&z<=area.zoomMax&&east>b.getWest()&&west<b.getEast()&&north>b.getSouth()&&south<b.getNorth()
  })).map(p=>p.attribution)
  if(source.logo){const img=new Image();img.src=source.logo;img.alt='Bing';el.append(img)}
  el.append([source.credit,...new Set(names)].join(' · '))
 }
 async function set(name,manual=false){
  const serial=++attempt
  if(name==='bing'&&!sources.bing){
   const key=await bingKey()
   if(!key){picker.value=current||'esri';return}
   try{sources.bing=await bing(key)}
   catch{picker.value=current||'esri';toast('Bing unavailable. Check the Enterprise key and connection.');return}
  }
  if(serial!==attempt)return
  if(name==='wa'&&manual&&!confirm('Landgate SLIP Locate is for personal, non-commercial use unless separately licensed. Continue?')){picker.value=current;return}
  picker.value=name
  if(!ready||current===name)return
  current=name;firstTile=false
  if(map.getLayer('aerial'))map.removeLayer('aerial')
  if(map.getSource('aerial'))map.removeSource('aerial')
  const src=sources[name]
  if(src){
   map.addSource('aerial',{type:'raster',tiles:[src.url],tileSize:src.size||256,maxzoom:src.zoom,...(src.bounds?{bounds:src.bounds}:{})})
   map.addLayer({id:'aerial',type:'raster',source:'aerial',paint:{'raster-fade-duration':120}})
   if(name==='esri'){
    atlas??=fetch('https://static.arcgis.com/attribution/World_Imagery').then(r=>r.json()).then(d=>src.providers=d.contributors).catch(()=>{})
    atlas.then(credit)
   }
  }
  credit();refresh()
 }
 map.on('moveend',credit)
 map.on('sourcedata',e=>{if(e.sourceId==='aerial'&&e.tile&&e.tile.state==='loaded')firstTile=true})
 map.on('error',e=>{
  if(e.sourceId==='aerial'&&!firstTile&&current!=='offline'){
   const prev=current
   set(prev==='esri'?'offline':'esri')
   toast(prev==='esri'?'Imagery unavailable · offline grid':'Imagery unavailable · trying Esri')
  }
 })
 picker.onchange=()=>set(picker.value,true)
 map.once('style.load',()=>{ready=true;set(picker.value)})
 return {set}
}
