import Delaunator from 'delaunator'
import {bins,interpolate} from './surface.js'
import * as T from 'three'
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js'
const W=3072,H=3200
let elevations
export async function loadTerrain(src){
 const img=new Image();img.src=src;await img.decode()
 const c=document.createElement('canvas');c.width=W;c.height=H
 const ctx=c.getContext('2d')
 ctx.drawImage(img,0,0)
 const pixels=ctx.getImageData(0,0,W,H).data
 elevations=new Uint8Array(W*H)
 for(let i=0;i<elevations.length;i++)elevations[i]=pixels[4*i]
}
function bed(lon,lat){
 if(!elevations)return 0
 const x=(lon-115.760)/.094*W-.5,y=(-31.959-lat)/.083*H-.5
 if(x<0||x>=W-1||y<0||y>=H-1)return 0
 const i=Math.floor(x),j=Math.floor(y),u=x-i,v=y-j,z=i+j*W
 const a=elevations[z],b=elevations[z+1],c=elevations[z+W],d=elevations[z+W+1]
 if(!a||!b||!c||!d)return 0
 return ((a*(1-u)+b*u)*(1-v)+(c*(1-u)+d*u)*v)/10
}
export function relief({bbox:[a,b,c,d],w,h},enabled,transparent=false){
 const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h
 const ctx=canvas.getContext('2d'),img=ctx.createImageData(w,h),z=new Float32Array(w*h)
 const dx=(c-a)/w,dy=(d-b)/h
 let n=0
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const i=y*w+x,D=z[i]=enabled?bed(a+(x+.5)*dx,d-(y+.5)*dy):0
  let r=19,g=38,B=51
  if(D){
   n++
   const l=x&&z[i-1]||D,t=y&&z[i-w]||D
   const shade=Math.max(-24,Math.min(24,(l+t-2*D)*9/Math.max(.07,dx*94500)))
   const interval=dx*94500>.9?2:.5
   const line=(Math.floor(D/interval)!==Math.floor(l/interval)||Math.floor(D/interval)!==Math.floor(t/interval))?17:0
   const q=1-D/22
   r=14+q*29+shade+line;g=38+q*69+shade+line;B=58+q*73+shade+line
  }
  const v=i*4;img.data[v]=r;img.data[v+1]=g;img.data[v+2]=B;img.data[v+3]=transparent?(D?215:0):255
 }
 ctx.putImageData(img,0,0)
 return {canvas,z,n}
}
let renderer,controls,scene,camera,mesh,marker,project
export function resetTerrain(){
 if(mesh){
  mesh.traverse(item=>{item.geometry?.dispose();item.material?.map?.dispose();item.material?.dispose()})
  scene.remove(mesh);mesh=null;marker=null;project=null
 }
}
function prepareScene(el){
 if(!renderer){
  renderer=new T.WebGLRenderer({antialias:true,alpha:true})
  renderer.setPixelRatio(Math.min(2,devicePixelRatio))
  el.appendChild(renderer.domElement)
  scene=new T.Scene()
  camera=new T.PerspectiveCamera(41,1,.1,50000)
  controls=new OrbitControls(camera,renderer.domElement)
  controls.maxPolarAngle=Math.PI*.485
  controls.addEventListener('change',()=>renderer.render(scene,camera))
  scene.add(new T.AmbientLight(0xffffff,1.57))
  const light=new T.DirectionalLight(0xfff9e8,1.85);light.position.set(-3,4,-3);scene.add(light)
 }
 renderer.setSize(el.clientWidth,el.clientHeight,false)
 camera.aspect=el.clientWidth/el.clientHeight;camera.updateProjectionMatrix()
 resetTerrain()
}
export function draw3D(el,canvas,z,w,h,exag,reset,s,bbox){
 prepareScene(el)
 const nx=Math.min(400,canvas.width-1),ny=Math.min(400,canvas.height-1)
 const geom=new T.PlaneGeometry(w,h,nx,ny);geom.rotateX(-Math.PI/2)
 const pos=geom.attributes.position,indices=[]
 let sum=0,count=0
 const valid=[]
 for(let j=0;j<=ny;j++)for(let i=0;i<=nx;i++){
  const idx=j*(nx+1)+i
  const val=z[Math.round(i/nx*(canvas.width-1))+Math.round(j/ny*(canvas.height-1))*canvas.width]
  valid[idx]=val>0
  if(val){sum+=val;count++;pos.setY(idx,-val*exag)}
  if(i&&j){
   const a=idx-nx-2,b=idx-nx-1,c=idx-1
   if(valid[a]&&valid[b]&&valid[c]&&valid[idx])indices.push(a,c,b,c,idx,b)
  }
 }
 geom.setIndex(indices);geom.computeVertexNormals()
 const tex=new T.CanvasTexture(canvas);tex.colorSpace=T.SRGBColorSpace;tex.anisotropy=4
 mesh=new T.Mesh(geom,new T.MeshLambertMaterial({map:tex,side:T.DoubleSide}))
 const mid=sum/Math.max(count,1)
 mesh.position.y=mid*exag;scene.add(mesh)
 if(s){
  const [a,b,c,d]=bbox
  marker=new T.Points(new T.BufferGeometry().setFromPoints([new T.Vector3()]),
   new T.PointsMaterial({color:0xffffff,size:7,sizeAttenuation:false,depthTest:false}))
  marker.renderOrder=2;mesh.add(marker)
  project=(t,i)=>[(t.p.lon[i]-(a+c)/2)*s.p.mx,-t.p.bed[i]*exag,((b+d)/2-t.p.lat[i])*s.p.my]
  moveMarker(s.current)
 }
 if(reset){
  const f=Math.max(w/camera.aspect,h,10)*1.27
  camera.position.set(-f*.19,f*.75,f*.78);controls.target.set(0,0,0)
  controls.update()
 }
 renderer.render(scene,camera)
}

// Geographic extent and texture coordinates match the map mosaic.
export function depthSurface(s,limits,bbox,texture,drape){
 const data=bins(s,limits,bbox)
 if(data.points.length<3)return null
 const {triangles}=Delaunator.from(data.points)
 const w=texture.width,h=texture.height
 const result=interpolate(data,triangles,w,h)
 if(!result)return null
 const {low,high,z}=result
 const canvas=document.createElement('canvas')
 canvas.width=w;canvas.height=h
 const ctx=canvas.getContext('2d'),image=ctx.createImageData(w,h)
 const stops=[[255,208,113],[127,241,194],[53,200,229],[118,138,255]]
 for(let i=0;i<z.length;i++){
  if(!z[i])continue
  const k=Math.max(0,Math.min(3,(z[i]-low)/Math.max(.05,high-low)*3)),j=Math.min(2,Math.floor(k))
  for(let a=0;a<3;a++)image.data[i*4+a]=stops[j][a]*(1-k+j)+stops[j+1][a]*(k-j)
  image.data[i*4+3]=255
 }
 ctx.putImageData(image,0,0)
 if(drape)ctx.drawImage(texture,0,0)
 return {...result,canvas}
}

// The separate points view shows individual along-track bottom picks.
export function drawSoundings(el,s,limits,[a,b,c,d],exag,reset){
 const {mx,my}=s.p,midX=(a+c)/2,midY=(b+d)/2
 const w=(c-a)*mx,h=(d-b)*my
 const positions=[],depths=[]
 for(const t of s.tracks){
  if(!t.visible)continue
  const {p}=t,[lo,hi]=limits(t)
  for(let i=lo;i<=hi;i++){
   const x=p.lon[i],y=p.lat[i],depth=p.bed[i]
   if(!p.good[i]||!depth||x<a||x>c||y<b||y>d)continue
   positions.push((x-midX)*mx,-depth,(midY-y)*my)
   depths.push(depth)
  }
 }
 if(!depths.length)return null
 depths.sort((x,y)=>x-y)
 const low=depths[0],high=depths.at(-1),mid=depths[depths.length>>1]
 const colours=[],palette=['#ffd071','#7ff1c2','#35c8e5','#768aff'].map(c=>new T.Color(c))
 const colour=new T.Color()
 for(let i=1;i<positions.length;i+=3){
  const v=(-positions[i]-low)/Math.max(.01,high-low)*3,j=Math.min(2,Math.floor(v))
  colour.lerpColors(palette[j],palette[j+1],v-j)
  colours.push(colour.r,colour.g,colour.b)
  positions[i]=(mid+positions[i])*exag
 }
 prepareScene(el)
 mesh=new T.Group()
 const geom=new T.BufferGeometry()
 geom.setAttribute('position',new T.Float32BufferAttribute(positions,3))
 geom.setAttribute('color',new T.Float32BufferAttribute(colours,3))
 const points=new T.Points(geom,new T.PointsMaterial({vertexColors:true,size:2.6,sizeAttenuation:false}))
 mesh.add(points)
 const grid=new T.GridHelper(Math.max(w,h),12,0x2d4758,0x1e3442)
 grid.position.y=(mid-high)*exag-Math.min(w,h)*.035
 mesh.add(grid)
 marker=new T.Points(new T.BufferGeometry().setFromPoints([new T.Vector3()]),
  new T.PointsMaterial({color:0xffffff,size:7,sizeAttenuation:false,depthTest:false}))
 marker.renderOrder=2;mesh.add(marker);scene.add(mesh)
 project=(t,i)=>[(t.p.lon[i]-midX)*mx,(mid-t.p.bed[i])*exag,(midY-t.p.lat[i])*my]
 if(reset){
  const f=Math.max(.1,w/camera.aspect,h,(high-low)*exag)*1.27
  camera.far=Math.max(50000,f*6);camera.updateProjectionMatrix()
  camera.position.set(-f*.16,f*.78,f*.88)
  controls.target.set(0,0,0);controls.update()
 }
 moveMarker(s.current)
 return low.toFixed(1)+'–'+high.toFixed(1)+' m'
}
export function moveMarker(t){
 if(!marker)return
 marker.visible=!!(t?.visible&&t.p.good[t.i]&&t.p.bed[t.i])
 if(marker.visible)marker.position.set(...project(t,t.i))
 renderer.render(scene,camera)
}
