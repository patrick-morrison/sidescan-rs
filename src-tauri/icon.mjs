// A small Finder icon drawn from a split waterfall. No in-app branding.
import fs from 'node:fs'
import {deflateSync,crc32} from 'node:zlib'
const be=v=>{const b=Buffer.alloc(4);b.writeUInt32BE(v);return b}
const chunk=(type,buf)=>{const b=Buffer.concat([Buffer.from(type),buf]);return Buffer.concat([be(buf.length),b,be(crc32(b))])}
function png(n){
 const raw=Buffer.alloc(n*(n*4+1))
 for(let j=0;j<n;j++)for(let i=0;i<n;i++){
  const x=(i+.5)/n-.5,y=(j+.5)/n-.5,k=1+j*(n*4+1)+4*i
  const d=Math.hypot(Math.max(0,Math.abs(x)-.22),Math.max(0,Math.abs(y)-.22))
  const a=Math.min(1,Math.max(0,(.187-d)*n))
  const u=Math.abs(x-.022*Math.sin(y*9)),f=u+.024*Math.cos(y*21)+.007*Math.sin(y*33+x*8)
  const power=f>.113?Math.exp(-3*(f-.113))*(.78+.07*Math.sin(120*f)+.075*Math.cos(180*y)+.10*Math.cos(397*y+533*x)):0
  const echo=Math.max(0,1-Math.abs(y)*n/Math.max(1,n*.006))
  const v=u<.004||echo>.5?1:power
  raw[k]=Math.min(255,17+249*v);raw[k+1]=Math.min(255,33+157*v);raw[k+2]=Math.min(255,44+48*v);raw[k+3]=255*a
 }
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',Buffer.concat([be(n),be(n),Buffer.from([8,6,0,0,0])])),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))])
}
const files=[16,32,64,128,256,512,1024].map((n,i)=>{
 const buf=png(n)
 if(n===256){
  const head=Buffer.alloc(22)
  head[2]=head[4]=head[10]=1;head[12]=32;head[18]=22;head.writeUInt32LE(buf.length,14)
  fs.writeFileSync('icons/icon.ico',Buffer.concat([head,buf]))
 }
 if(n===128)fs.writeFileSync('icons/icon.png',buf)
 return Buffer.concat([Buffer.from(['icp4','icp5','icp6','ic07','ic08','ic09','ic10'][i]),be(8+buf.length),buf])
})
fs.writeFileSync('icons/icon.icns',Buffer.concat([Buffer.from('icns'),be(8+files.reduce((n,f)=>n+f.length,0)),...files]))
