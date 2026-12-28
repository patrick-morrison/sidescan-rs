// Work in local metres. Median bins reduce ping density and the effect of
// isolated bad depth picks before triangulation. Never use echo brightness.
export function bins(s,limits,[a,b,c,d]){
 const {mx,my}=s.p,w=(c-a)*mx,h=(d-b)*my
 const step=Math.max(3,Math.max(w,h)/320),cells=new Map()
 for(const t of s.tracks){
  if(!t.visible)continue
  const {p}=t,[lo,hi]=limits(t)
  for(let i=lo;i<=hi;i++){
   if(!p.usable[i])continue
   const x=(p.lon[i]-a)*mx,y=(d-p.lat[i])*my
   if(x< -150||x>w+150||y< -150||y>h+150)continue
   const key=Math.floor(x/step)+','+Math.floor(y/step)
   let cell=cells.get(key)
   if(!cell){cell={x:0,y:0,z:[]};cells.set(key,cell)}
   cell.x+=x;cell.y+=y;cell.z.push(p.bed[i])
  }
 }
 for(const cell of cells.values()){
  const {x,y,z}=cell
  z.sort((a,b)=>a-b)
  const n=z.length
  cell.x=x/n;cell.y=y/n;cell.depth=(z[(n-1)>>1]+z[n>>1])/2
 }
 // Smooth the display only. Weight local medians within nine metres so
 // dense return clusters do not project individual spikes across gaps.
 const points=[],r=Math.ceil(9/step)
 for(const {x,y} of cells.values()){
  const ix=Math.floor(x/step),iy=Math.floor(y/step)
  let sum=0,total=0
  for(let i=ix-r;i<=ix+r;i++)for(let j=iy-r;j<=iy+r;j++){
   const other=cells.get(i+','+j)
   if(!other)continue
   const d2=(other.x-x)**2+(other.y-y)**2
   if(d2>=81)continue
   const weight=(1-d2/81)**2
   sum+=other.depth*weight;total+=weight
  }
  points.push([x,y,sum/total])
 }
 return {w,h,points}
}

// Sample a triangulated irregular network only inside supported triangles.
// The radius bound removes skinny triangles down the side of a single line.
export function interpolate({w,h,points},triangles,nx,ny){
 const z=new Float32Array(nx*ny),dx=w/(nx-1),dy=h/(ny-1)
 let low=Infinity,high=-Infinity,n=0
 for(let i=0;i<triangles.length;i+=3){
  const [ax,ay,az]=points[triangles[i]],[bx,by,bz]=points[triangles[i+1]],[cx,cy,cz]=points[triangles[i+2]]
  const u=bx-ax,v=by-ay,r=cx-ax,s=cy-ay,det=u*s-v*r
  const ab=u*u+v*v,ac=r*r+s*s,bc=(r-u)**2+(s-v)**2
  if(Math.abs(det)<.01||Math.max(ab,ac,bc)>140**2||ab*ac*bc>4*det*det*85**2)continue
  const x0=Math.max(0,Math.ceil(Math.min(ax,bx,cx)/dx)),x1=Math.min(nx-1,Math.floor(Math.max(ax,bx,cx)/dx))
  const y0=Math.max(0,Math.ceil(Math.min(ay,by,cy)/dy)),y1=Math.min(ny-1,Math.floor(Math.max(ay,by,cy)/dy))
  for(let j=y0;j<=y1;j++)for(let k=x0;k<=x1;k++){
   const x=k*dx-ax,y=j*dy-ay,B=(x*s-y*r)/det,C=(y*u-x*v)/det
   if(B< -1e-8||C< -1e-8||B+C>1.00000001)continue
   const depth=az+B*(bz-az)+C*(cz-az)
   z[j*nx+k]=depth
   low=Math.min(low,depth);high=Math.max(high,depth);n++
  }
 }
 if(!n)return null
 // A few isolated pixels cannot form a renderable surface.
 for(let i=nx+1;i<z.length;i++)if(i%nx&&z[i]&&z[i-1]&&z[i-nx]&&z[i-nx-1])return {z,n,low,high}
 return null
}
