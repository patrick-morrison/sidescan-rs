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
 if(m.track!=null)return m.track===t.key?[m]:[]
 const {raw:r,p}=t,{blocks,hits}=cache.get(p)||index(t)
 if(hits.has(m))return hits.get(m)
 const [lon,lat]=m.xy,out=[]
 let last=-1,best
 for(const block of blocks){
  if(lon<block.west||lon>block.east||lat<block.south||lat>block.north)continue
  for(let i=block.start;i<block.end;i++){
   const hit=beamHit(t,m.xy,i)
   if(!hit)continue
   // Coalesce adjacent pings seeing the same waypoint, keeping each
   // separate pass through it, even within a single recording.
   if(last<0||p.along[i]-p.along[last]>5||r.time[i]-r.time[last]>5){
    if(best)out.push(best)
    best=null
   }
   if(!best||hit.error<best.error)best=hit
   last=i
  }
 }
 if(best)out.push(best)
 hits.set(m,out)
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

export function choosePass(s,m){
 let best=null,score=Infinity
 for(const t of s.tracks){
  if(!t.visible&&m.track==null)continue
  const [lo,hi]=t.onlyView?t.slice:t.selection||[0,t.raw.n-1]
  for(const hit of matches(t,m)){
   const i=hit.i
   if(m.track!=null)return {t,hit}
   const cost=(i<lo||i>hi?16:0)+(t!==s.current?8:0)+
    (t.p.usable[i]?0:4)+(Number.isFinite(waterfallOffset(t,hit,'flat'))?0:2)+
    Math.abs(i-t.i)/t.raw.n+hit.error*.1
   if(cost<score){best={t,hit};score=cost}
  }
 }
 return best
}
