// SL2 and SL3, little endian. Keep the combined returns byte-for-byte. Aux channels
// are only decimated for the echogram, never used for mosaic intensity.
export const rad=Math.PI/180, feet=.3048, R=6356752.3142
export const clamp=(x,a,b)=>Math.min(b,Math.max(a,x))
export function units(lat){
 const a=lat*rad
 return [111412.84*Math.cos(a)-93.5*Math.cos(3*a)+.118*Math.cos(5*a),111132.92-559.82*Math.cos(2*a)+1.175*Math.cos(4*a)]
}
export const defaults={auto:80,gain:0,contrast:100,denoise:1,heading:0,offset:0,layback:0,smooth:1,mask:1.5,outer:98,minSpeed:0.7,maxTurn:10,side:'both',method:'blend',bottom:'hybrid',picks:[],exclude:[]}
export function lower(a,x){
 let l=0,h=a.length-1
 while(l<h){let m=(l+h)>>1;if(a[m]<x)l=m+1;else h=m}
 return l
}
function echo(data,range,position){
 const a=new Uint8Array(Math.min(640,data.length))
 for(let i=0;i<a.length;i++)a[i]=data[Math.floor(i*data.length/a.length)]
 return {a,range,position}
}
export async function decode(file,progress=()=>{}){
 const header=new DataView(await file.slice(0,8).arrayBuffer())
 const format=header.byteLength===8?header.getUint16(0,true):0
 if(format!==2&&format!==3)throw Error('Choose a Lowrance SL2 or SL3 recording.')
 const sl3=format===3,head=sl3?168:144,prefix=sl3?16:144
 // SL3 carries extra record types with shorter headers. Walk by frame
 // length and only interpret the common sonar record types as echoes.
 const data=[],down=[],primary=[],secondary=[],channels={},raw={format}
 const fields=['time','frame','pos','range','depth','course','speed','lon','lat','edge','strength','temperature']
 for(const k of fields)raw[k]=[]
 let position=8,aux={},warn='',start,epoch,previous=-1
 outer:while(position<file.size){
  const buf=await file.slice(position,position+8388608).arrayBuffer()
  const v=new DataView(buf),b=new Uint8Array(buf)
  let j=0
  while(j+prefix<=b.length){
   const u=k=>v.getUint16(j+k,true),int=k=>v.getUint32(j+k,true),float=k=>v.getFloat32(j+k,true)
   const size=u(sl3?8:28),ch=u(sl3?12:32),pos=position+j
   if(size<prefix||int(0)!==(pos>>>0)){
    warn='Invalid frame at byte '+pos+' · only the valid prefix was read.';break outer
   }
   if(j+size>b.length)break
   channels[ch]=(channels[ch]||0)+1
   if(ch>2&&ch!==5){j+=size;continue}
   if(size<head){warn='Short sonar header at byte '+pos;break outer}
   const n=sl3?int(44):u(34)
   if(n>size-head){warn='Invalid echo length at byte '+pos;break outer}
   const block=b.subarray(j+head,j+head+n),range=float(sl3?24:44)*feet
   if(ch<=2&&n>0&&range>0)aux[ch]=echo(block,range,pos)
   if(ch===5&&n>=32&&n%2===0&&range>.1&&range<2000){
    if(Math.abs(float(sl3?20:40)*feet+range)>.1)throw Error('This combined channel does not use a symmetric port/starboard range.')
    const x=v.getInt32(j+(sl3?92:108),true),y=v.getInt32(j+(sl3?96:112),true)
    const lon=x/R/rad,lat=Math.atan(Math.sinh(y/R))/rad,fix=(x||y)&&Math.abs(lon)<=180&&Math.abs(lat)<85
    const ms=int(sl3?124:140)
    if(start===undefined){start=ms;epoch=int(sl3?40:60)}
    if(ms<previous)throw Error('Sidescan clock reset at byte '+pos+'. Split this log before processing.')
    previous=ms
    const [edge,strength]=pick(block,range)
    const row=[(ms-start)/1000,int(sl3?16:36),pos,range,float(sl3?48:64)*feet,float(sl3?104:120),float(sl3?84:100),fix?lon:NaN,fix?lat:NaN,edge,strength,float(sl3?88:104)]
    fields.forEach((k,m)=>raw[k].push(row[m]))
    data.push(block.slice())
    for(const [c,list] of [[0,primary],[1,secondary],[2,down]])list.push(aux[c]&&pos-aux[c].position<65536?aux[c]:null)
   }
   j+=size
  }
  if(!j){warn='Incomplete last frame was omitted.';break}
  position+=j;progress(position/file.size)
 }
 if(!data.length)throw Error(warn||'No combined port/starboard sidescan (channel 5) found in this log.')
 for(const k of fields)raw[k]=Float64Array.from(raw[k])
 Object.assign(raw,{n:data.length,start,epoch,channels,warn,bytes:file.size})
 return {raw,data,down,primary,secondary}
}
// Detect a sustained increase shared by both sides. Reject weak and
// inconsistent picks later, using neighbouring pings.
const sums=new Float64Array(32769)
function pick(b,r){
 const n=b.length/2, w=clamp(Math.round(n*.45/r),4,Math.floor(n/8))
 for(let i=0;i<n;i++)sums[i+1]=sums[i]+(b[n+i]+b[n-1-i])*.5
 let best=0,idx=0
 for(let i=Math.max(w,Math.floor(n*.055));i<n-2*w;i+=2){
  const diff=(.5*sums[i+w]+.25*sums[i+2*w]-1.75*sums[i]+sums[i-w])/w
  if(diff>best){best=diff;idx=i}
 }
 return [idx*r/n,best]
}
function median(v){v.sort((a,b)=>a-b);return v[v.length>>1]||0}
export function prepare(session,o){
 const {raw:r}=session, N=r.n, p={}
 for(const k of ['x','y','angle','bed','flag','turn','dist','good','along','lon','lat','heading','usable'])p[k]=new Float64Array(N)
 const origin=r.lon.findIndex(Number.isFinite)
 const lng=r.lon[origin]||0,lat=r.lat[origin]||0,[mx,my]=units(lat)
 Object.assign(p,{lng,lat0:lat,mx,my})
 const dt=Math.max(.04,(r.time[N-1]||.12)/N),radius=Math.min(80,Math.round(o.smooth/dt))
 const edits=[...o.picks].sort((a,b)=>a.i-b.i)
 let edit=0
 for(let i=0;i<N;i++){
  const valid=d=>d>.15&&d<r.range[i]
  let depths=[],edges=[]
  for(let j=Math.max(i-5,0);j<=Math.min(N-1,i+5);j++){
   if(valid(r.depth[j]))depths.push(r.depth[j])
   if(valid(r.edge[j])&&r.strength[j]>13)edges.push(r.edge[j])
  }
  const mid=median(depths),edge=median(edges),strong=edges.filter(e=>Math.abs(e-edge)<.42).length>=5
  let d=valid(r.depth[i])?r.depth[i]:0,flag=d?1:0
  if(o.bottom!=='log'){
   if(d&&depths.length>=5&&Math.abs(d-mid)>.55){d=mid;flag=2}
   if(strong&&(!d||o.bottom==='detect')){d=edge;flag=3}
   if(!d&&depths.length>=4){d=mid;flag=2}
  }
  while(edit+1<edits.length&&edits[edit+1].i<=i)edit++
  const a=edits[edit],b=edits[edit+1]
  if(a&&i===a.i){d=a.d;flag=4}
  else if(a&&b&&i>a.i&&i<b.i){d=a.d+(b.d-a.d)*(i-a.i)/(b.i-a.i);flag=4}
  if(!d||!valid(d+o.offset)){flag=0;d=0}
  p.bed[i]=d?d+o.offset:0;p.flag[i]=flag
  let sx=0,sy=0,ss=0,cc=0,total=0
  for(let j=Math.max(0,i-radius);j<=Math.min(N-1,i+radius);j++){
   const t=Math.abs(r.time[j]-r.time[i])
   if(!Number.isFinite(r.lon[j])||t>o.smooth+.01)continue
   const w=1-t/(o.smooth+.1)
   sx+=(r.lon[j]-lng)*mx*w;sy+=(r.lat[j]-lat)*my*w;total+=w
   if(Number.isFinite(r.course[j])){ss+=Math.sin(r.course[j])*w;cc+=Math.cos(r.course[j])*w}
  }
  p.x[i]=sx/total;p.y[i]=sy/total;p.angle[i]=Math.atan2(ss,cc)
  p.good[i]=Number.isFinite(r.lon[i])&&total>0
 }
 const step=Math.max(1,Math.round(1/dt))
 for(let i=0;i<N;i++){
  const a=Math.max(0,i-step),b=Math.min(N-1,i+step)
  const dx=p.x[b]-p.x[a],dy=p.y[b]-p.y[a],delta=p.angle[b]-p.angle[a]
  const h=(Number.isFinite(r.course[i])?p.angle[i]:Math.atan2(dx,dy))+o.heading*rad
  p.heading[i]=h
  p.turn[i]=Math.abs(Math.atan2(Math.sin(delta),Math.cos(delta))/rad)/Math.max(.01,r.time[b]-r.time[a])
  p.lon[i]=lng+(p.x[i]-o.layback*Math.sin(h))/mx
  p.lat[i]=lat+(p.y[i]-o.layback*Math.cos(h))/my
  const speed=Math.hypot(dx,dy)/Math.max(.01,r.time[b]-r.time[a])
  p.usable[i]=!!(p.good[i]&&p.bed[i]&&speed<20&&speed>=o.minSpeed*.514444&&p.turn[i]<=o.maxTurn&&!o.exclude.some(([a,b])=>i>=a&&i<=b))
  if(i){
   const dist=Math.hypot(p.x[i]-p.x[i-1],p.y[i]-p.y[i-1])
   const dt=r.time[i]-r.time[i-1],dd=dist<=20*dt+1?dist:0
   p.dist[i]=p.dist[i-1]+dd
   p.along[i]=p.along[i-1]+clamp(dd||r.speed[i]*.514444*dt||.05,.045,4)
  }
 }
 session.p=p
 return p
}
export function point(p,i,g=0){
 const h=p.heading[i]
 return [p.lon[i]+g*Math.cos(h)/p.mx,p.lat[i]-g*Math.sin(h)/p.my]
}
export const span=(r,p,i)=>Math.sqrt(Math.max(0,r.range[i]**2-p.bed[i]**2))
// Group by sonar range and side. Estimate the typical return in 96
// ground-range bins. Suppress isolated bright echoes in the gain model.
export function balance(s){
 const {raw:r,p,data}=s
 const groups=new Map(),curves=s.curves=[]
 for(let i=0;i<r.n;i++){
  const key=Math.round(r.range[i]*10)
  if(!groups.has(key))groups.set(key,new Float64Array(193))
  const a=groups.get(key);curves.push(a)
  if(!p.bed[i]||i%3)continue
  const b=data[i],n=b.length/2,g=span(r,p,i)/96
  for(let j=0;j<96;j++){
   const k=Math.floor(Math.sqrt(((j+.5)*g)**2+p.bed[i]**2)*n/r.range[i])
   a[j]+=Math.min(140,b[n-1-k]||0);a[96+j]+=Math.min(140,b[n+k]||0)
  }
  a[192]++
 }
 for(const a of groups.values()){
  const old=a.slice()
  for(let j=0;j<192;j++){
   let val=0,num=0
   for(let k=Math.max(j<96?0:96,j-3);k<=Math.min(j<96?95:191,j+3);k++){val+=old[k];num++}
   a[j]=old[192]>8?clamp(80-val/(num*old[192]),-40,40):0
  }
 }
}
function intensity(s,o,i,sgn,slant,f){
 const b=s.data[i],n=b.length/2
 const k=clamp(Math.floor(slant*n/s.raw.range[i]),0,n-1)
 const ix=sgn<0?n-1-k:n+k
 let v=b[ix]
 const d=Math.min(o.denoise,k,n-1-k)
 for(let z=1;z<=d;z++)v+=b[ix-z]+b[ix+z]
 v/=1+2*d
 if(f>=0){
  const a=s.curves[i],t=Math.min(95,f*96)+(sgn<0?0:96),j=t|0
  v+=(a[j]+((a[j+1]||0)-a[j])*(t-j))*o.auto/100
 }
 return clamp(116+(v-80)*o.contrast*.033+o.gain*2,1,255)
}
export function waterfall(s,o,{w,h,rows,range,mode,centre=0}){
 const {raw:r,p}=s,bytes=new Uint8Array(w*h),aux=['primary','secondary','down'].includes(mode),flat=mode==='flat'
 for(let y=0;y<h;y++){
  const i=rows[y]
  if(i<0||i>=r.n)continue
  if(y&&i===rows[y-1]){bytes.copyWithin(y*w,(y-1)*w,y*w);continue}
  const d=p.bed[i],limit=span(r,p,i)
  if(flat&&!d)continue
  if(aux){
   const b=s[mode][i];if(!b)continue
   for(let x=0;x<w;x++){
    const j=Math.floor(x/w*range/b.range*b.a.length)
    if(j<b.a.length)bytes[y*w+x]=clamp((b.a[j]-70)*o.contrast*.022+105+o.gain*2,1,255)
   }
   continue
  }
  for(let x=0;x<w;x++){
   const g=centre+((x+.5)/w*2-1)*range
   const sl=flat?Math.sqrt(g*g+d*d):Math.abs(g)
   if(sl>=r.range[i]||(flat&&((o.side==='port'&&g>0)||(o.side==='starboard'&&g<0)||Math.abs(g)>limit*o.outer/100)))continue
   bytes[y*w+x]=intensity(s,o,i,Math.sign(g),sl,flat?Math.abs(g)/limit:-1)
  }
 }
 return bytes
}
export function bounds(s,lo=0,hi=s.raw.n-1){
 const {raw:r,p}=s
 let west=Infinity,east=-Infinity,north=-Infinity,south=Infinity
 for(let i=lo;i<=hi;i++){
  if(!p.good[i])continue
  const x=p.lon[i],y=p.lat[i],d=r.range[i]+2
  west=Math.min(west,x-d/p.mx);east=Math.max(east,x+d/p.mx)
  south=Math.min(south,y-d/p.my);north=Math.max(north,y+d/p.my)
 }
 return isFinite(west)?[west,south,east,north]:null
}
export function grid(s,bbox,res,limit=24000000){
 const [a,b,c,d]=bbox
 const w=Math.ceil((c-a)*s.p.mx/res),h=Math.ceil((d-b)*s.p.my/res)
 if(!(w>0&&h>0)||w*h>limit||Math.max(w,h)>50000)throw Error('Grid exceeds '+(limit/1e6)+' MP. Choose a larger pixel size or smaller area.')
 return {w,h,bbox:[a,d-h*res/s.p.my,a+w*res/s.p.mx,d]}
}
// Inverse slant correction on the local tangent plane. Bilinear footprint
// with falloff at nadir and either edge. No extrapolation across track gaps.
export function mosaic(...args){
 const iter=mosaicSteps(...args)
 let r
 do {r=iter.next()}while(!r.done)
 return r.value
}
export function* mosaicSteps(s,o,{w,h,bbox,lo=0,hi=s.raw.n-1}){
 const {raw:r,p}=s,[west,south,east,north]=bbox
 const xs=w/(east-west),ys=h/(north-south),kx=xs/p.mx,ky=ys/p.my
 const size=w*h,acc=new Float32Array(size),weights=new Float32Array(size)
 const bytes=new Uint8Array(size),step=.76/Math.max(kx,ky),best=o.method==='best'
 const add=(z,wt,val)=>{
  if(best){
   if(wt>weights[z]){weights[z]=wt;acc[z]=val*wt}
  }else{acc[z]+=val*wt;weights[z]+=wt}
 }
 for(let i=lo;i<=hi;i++){
  if(!(i%256))yield
  if(!p.usable[i])continue
  const x=(p.lon[i]-west)*xs-.5,y=(north-p.lat[i])*ys-.5,lim=span(r,p,i)
  if(x<-lim*kx-2||x>w+lim*kx+2||y<-lim*ky-2||y>h+lim*ky+2)continue
  const cx=Math.cos(p.heading[i])*kx,cy=Math.sin(p.heading[i])*ky
  const j=i+1,dx=(p.lon[j]-p.lon[i])*xs,dy=(p.lat[i]-p.lat[j])*ys
  const bridge=j<=hi&&p.usable[j]&&r.time[j]-r.time[i]<.5&&Math.hypot(dx/kx,dy/ky)<1.4
  const ux=bridge?Math.cos(p.heading[j])*kx-cx:0,uy=bridge?Math.sin(p.heading[j])*ky-cy:0
  const end=lim*o.outer/100
  for(let sign=-1;sign<=1;sign+=2){
   if((o.side==='port'&&sign>0)||(o.side==='starboard'&&sign<0))continue
   for(let g=o.mask;g<=end;g+=step){
    const a=g*sign,F=g/lim,base=x+cx*a,top=y+cy*a
    const val=intensity(s,o,i,sign,Math.sqrt(g*g+p.bed[i]**2),F)
    const weight=Math.min(1,(g-o.mask+.3)/4,(end-g+.3)/5)/(1+.1*p.turn[i])
    const vx=bridge?dx+ux*a:0,vy=bridge?dy+uy*a:0
    const count=Math.min(14,1+Math.floor(Math.max(Math.abs(vx),Math.abs(vy))))
    for(let l=0;l<count;l++){
     const X=base+vx*l/count,Y=top+vy*l/count
     if(X<0||Y<0||X>=w-1||Y>=h-1)continue
     const u=X|0,v=Y|0,z=v*w+u,fx=X-u,fy=Y-v
     add(z,(1-fx)*(1-fy)*weight,val);add(z+1,fx*(1-fy)*weight,val)
     add(z+w,(1-fx)*fy*weight,val);add(z+w+1,fx*fy*weight,val)
    }
   }
  }
 }
 let cells=0
 for(let i=0;i<size;i++)if(weights[i]>.001){bytes[i]=Math.round(acc[i]/weights[i]);cells++}
 return {bytes,cells}
}
// Baseline, uncompressed, one 8-bit display-intensity band. PixelIsArea.
export function tiff({bbox,w,h},pixels){
 const [a,b,c,d]=bbox
 const tags=[[256,4,[w]],[257,4,[h]],[258,3,[8]],[259,3,[1]],[262,3,[1]],[273,4,[512]],[277,3,[1]],[278,4,[h]],[279,4,[w*h]],[284,3,[1]],[33550,12,[(c-a)/w,(d-b)/h,0]],[33922,12,[0,0,0,a,d,0]],[34735,3,[1,1,0,3,1024,0,1,2,1025,0,1,1,2048,0,1,4326]],[42113,2,[48,0]]]
 const out=new Uint8Array(512+w*h),view=new DataView(out.buffer)
 const u=(i,x)=>view.setUint16(i,x,true),l=(i,x)=>view.setUint32(i,x,true)
 u(0,0x4949);u(2,42);l(4,8);u(8,tags.length)
 let ptr=192
 tags.forEach(([id,t,values],n)=>{
  const z=10+n*12,step={2:1,3:2,4:4,12:8}[t],len=values.length*step
  u(z,id);u(z+2,t);l(z+4,values.length)
  let pos=z+8
  if(len>4){l(pos,ptr);pos=ptr;ptr+=len}
  for(const v of values){
   if(t===12)view.setFloat64(pos,v,true)
   else if(t===3)u(pos,v)
   else if(t===4)l(pos,v)
   else out[pos]=v
   pos+=step
  }
 })
 out.set(pixels,512);return out
}
export const flags=['missing','logged','median','detected','manual']
export function csv({raw:r,p},lo=0,hi=r.n-1){
 const rows=['frame,byte_offset,elapsed_s,raw_lon,raw_lat,lon,lat,logged_m,bottom_m,source,edge_m,edge_strength,range_m,speed_kn,course_deg,bearing_deg,turn_deg_s,eligible,water_temperature_c']
 const f=(x,n=3)=>Number.isFinite(x)?x.toFixed(n):''
 for(let i=lo;i<=hi;i++)rows.push([r.frame[i],r.pos[i],f(r.time[i]),f(r.lon[i],8),f(r.lat[i],8),f(p.lon[i],8),f(p.lat[i],8),f(r.depth[i]),f(p.bed[i]||NaN),flags[p.flag[i]],f(r.edge[i]),f(r.strength[i]),f(r.range[i]),f(r.speed[i]),f(r.course[i]/rad),f((p.heading[i]/rad+360)%360),f(p.turn[i]),p.usable[i],f(r.temperature[i],2)].join(','))
 return rows.join('\n')+'\n'
}

// Visual framing only. Preserve the measured range of every individual ping.
// A centred cosine window eases into range changes and rejects short switches.
export function viewRange(raw,i){
 const t=raw.time[i],r=raw.range,half=2
 let sum=0,weight=0
 for(let j=lower(raw.time,t-half);j<r.length&&raw.time[j]<t+half;j++){
  const w=1+Math.cos(Math.PI*(raw.time[j]-t)/half)
  weight+=w;sum+=w*r[j]
 }
 return Math.round(sum/weight*1000)/1000
}
