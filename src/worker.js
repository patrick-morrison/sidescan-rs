import {bounds,grid,mosaic} from './core.js'
import {navigation} from './gpx.js'
import {contours} from 'd3-contour'
// The browser derives a compact polygon from the actual nonzero mosaic.
// Record the grid resolution as the footprint is a raster approximation.
function footprints(s,{o,key,name,lo,hi}){
 const feature=(kind,geometry,extra)=>({type:'Feature',properties:{kind,track:key,file:name,...extra},geometry})
 const parts=navigation(s).filter(a=>a.length>1).map(a=>a.map(m=>m.xy))
 const track=parts.length===1?{type:'LineString',coordinates:parts[0]}:parts.length?{type:'MultiLineString',coordinates:parts}:null
 const box=bounds(s,lo,hi)
 let geometry=null,res
 if(box){
  const w=(box[2]-box[0])*s.p.mx,h=(box[3]-box[1])*s.p.my
  res=Math.max(.5,Math.sqrt(w*h/3000000),w/12000,h/12000)
  const g=grid(s,box,res)
  const {bytes,cells}=mosaic(s,o,{...g,lo,hi})
  if(cells){
   const result=contours().size([g.w,g.h]).smooth(false).contour(bytes,.5)
   for(const poly of result.coordinates)for(const ring of poly)for(const pt of ring){
    pt[0]=g.bbox[0]+pt[0]*res/s.p.mx
    pt[1]=g.bbox[3]-pt[1]*res/s.p.my
   }
   geometry={type:'MultiPolygon',coordinates:result.coordinates}
  }
 }
 return [feature('track',track,{pings:s.raw.n}),feature('coverage',geometry,{first_ping:lo,last_ping:hi,resolution_m:res})]
}
import {decode,prepare,balance,waterfall,mosaicSteps,tiff} from './core.js'
let s
self.onmessage=async({data:m})=>{
 const {id,op,o}=m
 try{
  if(op==='load'||op==='adjust'){
   if(op==='load')s=await decode(m.file,value=>postMessage({id,value}))
   const p=prepare(s,o);balance(s)
   postMessage({id,p,raw:op==='load'?s.raw:null})
  }else if(op==='footprints'){postMessage({id,features:footprints(s,m)})
  }else if(op==='scan'){
   const bytes=waterfall(s,o,m)
   postMessage({id,bytes},[bytes.buffer])
  }else{
   const it=mosaicSteps({...s},o,m)
   let item,t=performance.now()
   do {
    item=it.next()
    if(!item.done&&performance.now()-t>12){
     await new Promise(resolve=>setTimeout(resolve,0))
     t=performance.now()
    }
   }while(!item.done)
   const {bytes,cells}=item.value
   if(op==='tif'&&!cells)throw Error('No usable coverage here. Check the extent and processing filters.')
   const result=op==='tif'?tiff(m,bytes):bytes
   postMessage({id,bytes:result,cells},[result.buffer])
  }
 }catch(e){postMessage({id,error:e.message})}
}
