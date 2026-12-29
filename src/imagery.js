import {$,show,toast} from './ui.js'
const esri='https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
const landgate='https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Locate/MapServer/export?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&format=jpg&f=image'
const sources={
 esri:{url:esri,zoom:19,credit:'Powered by Esri · World Imagery'},
 wa:{url:landgate,zoom:20,size:512,credit:'© State of Western Australia · Landgate / SLIP',bounds:[96,-36,130,-10]}
}
export function imagery(map,refresh){
 const picker=$('basemap')
 let current='',ready=false,atlas,firstTile=false
 function credit(){
  const source=sources[current],el=$('credit')
  el.replaceChildren();show('credit',!!source)
  if(!source)return
  const b=map.getBounds(),z=Math.min(source.zoom,Math.round(map.getZoom())+(source.size?0:1))
  const names=(source.providers||[]).filter(p=>p.coverageAreas?.some(area=>{
   const [south,west,north,east]=area.bbox
   return z>=area.zoomMin&&z<=area.zoomMax&&east>b.getWest()&&west<b.getEast()&&north>b.getSouth()&&south<b.getNorth()
  })).map(p=>p.attribution)
  el.append([source.credit,...new Set(names)].join(' · '))
 }
 function set(name,manual=false){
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
