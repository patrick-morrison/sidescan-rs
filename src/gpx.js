const fields=['ele','time','name','cmt','desc','src','sym','type']
const children=(node,key)=>Array.from(node.children).filter(x=>x.localName===key)
export const validXY=xy=>Array.isArray(xy)&&xy.length>=2&&Number.isFinite(xy[0])&&Number.isFinite(xy[1])&&Math.abs(xy[0])<=180&&Math.abs(xy[1])<=90
function metadata(el){
 const values={}
 for(const child of el.children){
  if(fields.includes(child.localName))values[child.localName]=child.textContent.trim()
 }
 return values
}
function readPoint(el,units){
 const num=k=>el.getAttribute(k)?.trim()?Number(el.getAttribute(k)):NaN
 const xy=[num('lon'),num('lat')]
 if(!validXY(xy))throw Error('Invalid GPX position')
 const m={xy,...metadata(el)}
 // Lowrance also writes sensor observations directly under trkpt.
 // Retain those values and units in projects and GPX 1.1 extensions.
 for(const node of [el,...children(el,'extensions')])for(const item of node.children){
  const k=item.localName
  if(k!=='watertemp'&&k!=='sog')continue
  const value=item.textContent.trim()
  if(!value||!Number.isFinite(Number(value)))continue
  m[k]=value
  const unit=k==='watertemp'?'tempunits':'sogunits'
  m[unit]=item.getAttribute('unit')||units[unit]||''
 }
 return m
}
export function readGPX(xml,file){
 if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw Error('Unsupported GPX document type')
 const doc=new DOMParser().parseFromString(xml,'application/xml')
 const root=doc.documentElement
 if(root.localName!=='gpx'||doc.getElementsByTagName('parsererror').length)throw Error('Invalid GPX file')
 const contacts=[],lines=[],units={}
 for(const item of children(root,'metadata')[0]?.children||[])if(['tempunits','sogunits'].includes(item.localName))units[item.localName]=item.textContent.trim()
 for(const el of root.children){
  const kind=el.localName
  if(kind==='wpt'){
   const m=readPoint(el,units)
   contacts.push({...m,name:m.name||'Waypoint '+(contacts.length+1),file,g:null,i:null,track:null})
  }else if(kind==='trk'||kind==='rte'){
   const segs=kind==='trk'?children(el,'trkseg'):[el]
   const parts=segs.map(seg=>children(seg,kind+'pt').map(pt=>readPoint(pt,units))).filter(a=>a.length)
   const data=metadata(el)
   if(parts.length)lines.push({...data,kind,file,visible:true,name:data.name||file.replace(/\.gpx$/i,''),parts})
  }
 }
 if(!contacts.length&&!lines.length)throw Error('No waypoints, routes or tracks in GPX')
 return {contacts,lines}
}
export function navigation(t,limits){
 const [lo,hi]=limits||[0,t.raw.n-1],{p,raw:r}=t
 const parts=[]
 let part=[]
 for(let i=lo;i<=hi;i++){
  if(!p.good[i]||i>lo&&r.time[i]-r.time[i-1]>1){
   if(part.length)parts.push(part)
   part=[]
  }
  if(p.good[i])part.push({xy:[p.lon[i],p.lat[i]]})
 }
 if(part.length)parts.push(part)
 return parts
}
function escapeXML(s){
 return String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
}
function tags(m,keys){
 let out=''
 for(const k of keys){
  const v=m[k]
  if(typeof v!=='string'||!v)continue
  if(k==='ele'&&!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(v))continue
  if(k==='time'&&(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(v)||!Number.isFinite(Date.parse(v))))continue
  out+='<'+k+'>'+escapeXML(v)+'</'+k+'>'
 }
 return out
}
function writePoint(tag,m){
 if(!validXY(m.xy))throw Error('Invalid point in '+tag)
 const lat=m.xy[1].toFixed(9),lon=m.xy[0].toFixed(9)
 let sensors=''
 for(const [key,unit] of [['watertemp',m.tempunits],['sog',m.sogunits]]){
  if(!m[key]||!Number.isFinite(Number(m[key])))continue
  const attr=unit?' unit="'+escapeXML(unit).replaceAll('"','&quot;')+'"':''
  sensors+='<ss:'+key+attr+'>'+escapeXML(m[key])+'</ss:'+key+'>'
 }
 const extra=sensors?'<extensions xmlns:ss="https://patrick-morrison.github.io/sidescan-rs/gpx/1">'+sensors+'</extensions>':''
 return '<'+tag+' lat="'+lat+'" lon="'+(Number(lon)===180?'-180':lon)+'">'+tags(m,fields)+extra+'</'+tag+'>\n'
}
export function writeGPX(contacts,lines){
 const out=['<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="sidescan-rs" xmlns="http://www.topografix.com/GPX/1/1">\n']
 for(const m of contacts)out.push(writePoint('wpt',m))
 for(const kind of ['rte','trk'])for(const line of lines){
  if(line.kind!==kind||!line.parts.length)continue
  out.push('<'+kind+'>'+tags(line,['name','cmt','desc','src','type'])+'\n')
  for(const part of line.parts){
   if(kind==='trk')out.push('<trkseg>\n')
   for(const m of part)out.push(writePoint(kind+'pt',m))
   if(kind==='trk')out.push('</trkseg>\n')
  }
  out.push('</'+kind+'>\n')
 }
 if(out.length===1)throw Error('No positions selected')
 return out.join('')+'</gpx>\n'
}
export function lineFeature(line){
 const {parts,...props}=line
 const groups=parts.map(part=>part.map(m=>m.xy))
 const single=groups.some(a=>a.length<2)
 return {type:'Feature',properties:{...props,kind:'gpx',format:line.kind,
  attributes:parts.map(part=>part.map(({xy,...data})=>Object.keys(data).length?data:null)),lengths:groups.map(a=>a.length)},
  geometry:single?{type:'MultiPoint',coordinates:groups.flat()}:{type:'MultiLineString',coordinates:groups}}
}
export function restoreLine(f){
 const a=f.properties,coords=f.geometry.coordinates
 let start=0
 const groups=f.geometry.type==='MultiPoint'?a.lengths.map(n=>coords.slice(start,start+=n)):coords
 const parts=groups.map((g,i)=>g.map((xy,j)=>{
  if(!validXY(xy))throw Error('Invalid project position')
  return {...a.attributes?.[i]?.[j],xy}
 }))
 const {attributes,lengths,...props}=a
 return {...props,kind:a.format==='rte'?'rte':'trk',parts,visible:a.visible!==false}
}
