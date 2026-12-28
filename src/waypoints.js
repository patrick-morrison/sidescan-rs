import {span} from './core.js'

// Inverse of point(). Use the ping heading, including any heading and
// layback corrections, rather than snapping to the closest vessel position.
export function beamHit(t,xy,i){
 const {p,raw:r}=t
 if(!p.good[i]||!p.bed[i])return null
 const x=(xy[0]-p.lon[i])*p.mx,y=(xy[1]-p.lat[i])*p.my
 if(x*x+y*y>r.range[i]**2)return null
 const a=Math.cos(p.heading[i]),b=Math.sin(p.heading[i])
 const error=Math.abs(x*b+y*a),g=x*a-y*b
 if(error>1.4||Math.abs(g)>span(r,p,i))return null
 return {i,g,error}
}

// A new navigation solution replaces p. Cache by that object so scrolling
// and zooming cost no searches and geometry edits never reuse stale hits.
const cache=new WeakMap()
function index(t){
 const {raw:r,p}=t,blocks=[]
 for(let start=0;start<r.n;start+=128){
  const end=Math.min(start+128,r.n)
  let west=Infinity,east=-Infinity,south=Infinity,north=-Infinity
  for(let i=start;i<end;i++){
   if(!p.good[i]||!p.bed[i])continue
   const dx=r.range[i]/p.mx,dy=r.range[i]/p.my
   west=Math.min(west,p.lon[i]-dx);east=Math.max(east,p.lon[i]+dx)
   south=Math.min(south,p.lat[i]-dy);north=Math.max(north,p.lat[i]+dy)
  }
  if(west<=east)blocks.push({start,end,west,east,south,north})
 }
 const entry={blocks,hits:new WeakMap()}
 cache.set(p,entry)
 return entry
}

export function matches(t,m){
 // A marked contact owns one exact sample. Include it in the same
 // grouping as projected hits so it replaces, not duplicates, that pass.
 const anchor=m.track===t.key?m:null
 const {raw:r,p}=t,{blocks,hits}=cache.get(p)||index(t)
 const cached=hits.get(m)
 if(cached&&cached.anchor===anchor)return cached.out
 const [lon,lat]=m.xy,out=[]
 let last=-1,best
 for(const block of blocks){
  const original=anchor&&anchor.i>=block.start&&anchor.i<block.end
  if(!original&&(lon<block.west||lon>block.east||lat<block.south||lat>block.north))continue
  for(let i=block.start;i<block.end;i++){
   const hit=anchor?.i===i?anchor:beamHit(t,m.xy,i)
   if(!hit)continue
   // Coalesce adjacent pings seeing the same waypoint, keeping each
   // separate pass through it, even within a single recording.
   if(last<0||p.along[i]-p.along[last]>5||r.time[i]-r.time[last]>5){
    if(best)out.push(best)
    best=null
   }
   if(!best||hit===anchor||best!==anchor&&hit.error<best.error)best=hit
   last=i
  }
 }
 if(best)out.push(best)
 if(anchor&&!out.includes(anchor)){
  out.push(anchor);out.sort((a,b)=>a.i-b.i)
 }
 hits.set(m,{anchor,out})
 return out
}

export function waterfallOffset(t,hit,mode){
 const {i,g}=hit
 if(!Number.isFinite(g))return NaN
 if(mode==='raw')return (g<0?-1:1)*Math.hypot(g,t.p.bed[i])
 const {side,outer}=t.o
 if(side==='port'&&g>0||side==='starboard'&&g<0||Math.abs(g)>span(t.raw,t.p,i)*outer/100)return NaN
 return g
}

// Keep survey order stable while stepping, regardless of which track is active.
// Time selections filter the mosaic, not the available waterfall views.
export function passes(s,m){
 return s.tracks.filter(t=>t.visible).flatMap(t=>matches(t,m).map(hit=>({t,hit})))
}

export function choosePass(s,m){
 const original=s.tracks.find(t=>t.key===m.track)
 if(original)return {t:original,hit:m}
 let best=null,score=Infinity
 for(const t of s.tracks){
  if(!t.visible)continue
  const [lo,hi]=t.onlyView?t.slice:t.selection||[0,t.raw.n-1]
  for(const hit of matches(t,m)){
   const i=hit.i
   const cost=(i<lo||i>hi?16:0)+(t!==s.current?8:0)+
    (t.p.usable[i]?0:4)+(Number.isFinite(waterfallOffset(t,hit,'flat'))?0:2)+
    Math.abs(i-t.i)/t.raw.n+hit.error*.1
   if(cost<score){best={t,hit};score=cost}
  }
 }
 return best
}
