import {navigation} from './gpx.js'
import {flags} from './core.js'

// QGIS unpacks these relative attachments into its own project directory.
// All XML names and paths are fixed. User text only enters JSON attributes.
const crs=(code,proj)=>`<spatialrefsys><proj4>${proj} +datum=WGS84 +no_defs</proj4><authid>EPSG:${code}</authid><srid>${code}</srid><geographicflag>${code===4326}</geographicflag></spatialrefsys>`
const wgs=crs(4326,'+proj=longlat')
function symbol(type,options){
 const props=Object.entries(options).map(([name,value])=>`<Option name="${name}" type="QString" value="${value}"/>`).join('')
 return `<renderer-v2 type="singleSymbol"><symbols><symbol name="0" type="${type}" alpha="1"><layer class="${type==='line'?'SimpleLine':'SimpleMarker'}" enabled="1"><Option type="Map">${props}</Option></layer></symbol></symbols></renderer-v2>`
}
const labels=`<labeling type="simple"><settings>
 <text-style fieldName="name" isExpression="0" textColor="22,38,49,255" fontSize="10" fontSizeUnit="Point" fontWeight="600">
 <text-buffer bufferDraw="1" bufferSize="0.6" bufferSizeUnits="MM" bufferColor="255,255,255,255"/></text-style>
 <placement placement="0" dist="2.4" distUnits="MM"/>
 </settings></labeling>`
function raster(colors){
 const items=colors.map((c,i)=>`<item color="#${c}" value="${i*51}" alpha="255" label="${i*51}"/>`).join('')
 return `<pipe><rasterrenderer type="singlebandpseudocolor" band="1" opacity="1" alphaBand="-1" classificationMin="0" classificationMax="255">
 <rastershader><colorrampshader colorRampType="INTERPOLATED" minimumValue="0" maximumValue="255" clip="0">${items}</colorrampshader></rastershader>
 </rasterrenderer></pipe>`
}
function line(parts,properties){
 const coordinates=parts.filter(a=>a.length>1).map(a=>a.map(m=>m.xy))
 if(coordinates.length)return {type:'Feature',properties,geometry:{type:'MultiLineString',coordinates}}
}
function soundings(tracks){
 // Encode in batches to avoid retaining a second object for every ping.
 const chunks=[],rows=[]
 const flush=()=>{if(rows.length){chunks.push(rows.join(','));rows.length=0}}
 for(const {t:{p,raw,name},lo,hi} of tracks){
  for(let i=lo;i<=hi;i++){
   if(!p.good[i]||!(p.bed[i]>0))continue
   rows.push(JSON.stringify({type:'Feature',geometry:{type:'Point',coordinates:[p.lon[i],p.lat[i]]},
    properties:{file:name,frame:raw.frame[i],elapsed_s:raw.time[i],depth_m:+p.bed[i].toFixed(3),source:flags[p.flag[i]],eligible:!!p.usable[i]}}))
   if(rows.length===2000)flush()
  }
 }
 flush()
 return chunks.join(',')
}
export function qgisFiles({bbox,bytes,colors,tracks,contacts,lines,showTrack=true,showWaypoints=true}){
 const files={},tree=[],layers=[],encode=s=>new TextEncoder().encode(s)
 function layer(key,name,geometry,style,visible,data){
  const vector=!!geometry
  if(vector&&!data)return
  const id='sidescan_'+key+'_survey_layer',file='survey_'+key+(vector?'.geojson':'.tif')
  const provider=vector?'ogr':'gdal',src='attachment:'+file
  files[file]=vector?encode('{"type":"FeatureCollection","features":['+data+']}'):bytes
  tree.push(`<layer-tree-layer id="${id}" name="${name}" providerKey="${provider}" source="${src}" checked="Qt::${visible?'Checked':'Unchecked'}" expanded="0"/>`)
  layers.push(`<maplayer type="${vector?'vector':'raster'}" geometry="${geometry}" labelsEnabled="${key==='contacts'?1:0}">
   <id>${id}</id><datasource>${src}</datasource><layername>${name}</layername><srs>${wgs}</srs><provider encoding="UTF-8">${provider}</provider>
   ${style}</maplayer>`)
 }
 const features=a=>a.filter(Boolean).map(f=>JSON.stringify(f)).join(',')
 layer('contacts','Contacts','Point',symbol('marker',{name:'circle',size:3,color:'221,66,46,255',outline_color:'255,255,255,255',outline_width:0.45})+labels,showWaypoints,features(contacts))
 layer('gpx','GPX tracks and routes','Line',symbol('line',{line_color:'44,113,226,255',line_width:0.55,line_style:'dash'}),!tracks.length,
  features(lines.map(l=>line(l.parts,{name:l.name,file:l.file,kind:l.kind}))))
 layer('tracks','Survey tracks','Line',symbol('line',{line_color:'15,179,181,210',line_width:0.33}),showTrack,
  features(tracks.map(({t,lo,hi})=>line(navigation(t,[lo,hi]),{file:t.name,first_ping:lo,last_ping:hi,start_s:t.raw.time[lo],end_s:t.raw.time[hi]}))))
 layer('depth','Bottom picks (m)','Point',symbol('marker',{name:'circle',size:1.1,color:'35,142,212,210',outline_style:'no'}),false,soundings(tracks))
 layer('mosaic','Corrected sidescan','',raster(colors),true)
 const [xmin,ymin,xmax,ymax]=bbox,lat=(ymin+ymax)/2,dx=(xmax-xmin)*.035,dy=(ymax-ymin)*.035
 const zone=Math.max(1,Math.min(60,Math.floor(((xmin+xmax)/2+180)/6)+1))
 const epsg=lat>84?32661:lat< -80?32761:(lat<0?32700:32600)+zone
 const proj=epsg%100===61?'+proj=ups':'+proj=utm +zone='+zone
 const projectCrs=crs(epsg,proj+(lat<0?' +south':'')+' +units=m')
 files['Survey.qgs']=encode(`<?xml version="1.0" encoding="UTF-8"?>
<qgis version="3.40.0" projectname="Sidescan survey">
 <title>Sidescan survey</title><projectCrs>${projectCrs}</projectCrs>
 <ProjectViewSettings><DefaultViewExtent xmin="${xmin-dx}" ymin="${ymin-dy}" xmax="${xmax+dx}" ymax="${ymax+dy}">${wgs}</DefaultViewExtent></ProjectViewSettings>
 <layer-tree-group checked="Qt::Checked" expanded="1">${tree.join('\n')}</layer-tree-group>
 <projectlayers>${layers.join('\n')}</projectlayers>
 <properties><SpatialRefSys><ProjectionsEnabled type="int">1</ProjectionsEnabled><ProjectCrs type="QString">EPSG:${epsg}</ProjectCrs></SpatialRefSys><Paths><Absolute type="bool">false</Absolute></Paths><Measurement><DistanceUnits type="QString">meters</DistanceUnits></Measurement></properties>
</qgis>`)
 return files
}
