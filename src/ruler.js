// Return the label's centre in CSS pixels. Anchor it to the visible part
// of the line so an offscreen endpoint doesn't drag it to the panel edge.
export function rulerLabel(a,b,w,h,width,height,map){
 const dx=b[0]-a[0],dy=b[1]-a[1]
 const top=map?0:32
 let lo=0,hi=1
 for(const [start,delta,min,max] of [[a[0],dx,0,w],[a[1],dy,top,h]]){
  if(!delta){
   if(start<min||start>max)return null
   continue
  }
  const u=(min-start)/delta,v=(max-start)/delta
  lo=Math.max(lo,Math.min(u,v))
  hi=Math.min(hi,Math.max(u,v))
 }
 if(lo>hi)return null
 const mid=(lo+hi)/2,x=a[0]+mid*dx,y=a[1]+mid*dy
 const length=Math.hypot(dx,dy)
 // Prefer above horizontal lines and to the right of vertical lines,
 // independent of the order in which the endpoints were picked.
 const sign=(Math.abs(dx)>=Math.abs(dy)?dx:dy)<0?-1:1
 const nx=length?sign*dy/length:0,ny=length?-sign*dx/length:-1
 const rx=width/2,ry=height/2,offset=rx*Math.abs(nx)+ry*Math.abs(ny)+10
 let best,score=Infinity
 for(const side of [1,-1]){
  const u=x+nx*offset*side,v=y+ny*offset*side
  let X=Math.max(rx+6,Math.min(w-rx-6,u))
  let Y=Math.max(top+ry+6,Math.min(h-ry-(map?34:6),v))
  if(map){
   if(Y-ry<180)X=Math.min(X,w-54-rx)
   if(Y-ry<49&&X-rx<43)Y=49+ry
  }else if(Y-ry<73&&(X-rx<80||X+rx>w-121))Y=73+ry
  const clearance=side*((X-x)*nx+(Y-y)*ny)
  const cost=Math.max(0,offset-clearance)*10+Math.hypot(X-u,Y-v)
  // Keep the preferred side on subpixel ties during pointer movement.
  if(cost<score-.5){score=cost;best=[X,Y]}
 }
 return best
}
