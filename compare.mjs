// Generate independent reference images and columns using the web version.
import fs from 'node:fs'
import {decode,prepare,defaults,balance,mosaic,bounds,waterfall,lower} from './src/core.js'
const [file,dir]=process.argv.slice(2)
fs.mkdirSync(dir,{recursive:true})
const write=(name,bytes)=>fs.writeFileSync(dir+'/'+name,bytes)
const t=performance.now(),s=await decode(await fs.openAsBlob(file)),r=s.raw,p=prepare(s,defaults);balance(s)
console.log('JS index + process ms',performance.now()-t)
const w=840,h=670,rows=new Int32Array(h)
let start=performance.now()
const begin=Math.min(22000,Math.floor(r.n/2))
for(let i=begin;i<begin+100;i++){
 for(let y=0;y<h;y++)rows[y]=lower(p.along,p.along[i]+(h/2-y)*60/w)
 waterfall(s,defaults,{w,h,rows,range:30,mode:'flat'})
}
console.log('JS mean scan ms',(performance.now()-start)/100)
const g={w:950,h:750,bbox:bounds(s,begin-300,begin+300),lo:0,hi:r.n-1}
start=performance.now()
const {bytes,cells}=mosaic(s,defaults,g)
console.log('JS local map ms',performance.now()-start,cells)
write('map',bytes)
write('parameters.json',JSON.stringify({file,options:defaults,g,n:r.n,rows:[...rows],eligible:p.usable.reduce((a,b)=>a+b)}))
for(const mode of ['flat','raw','primary','down','secondary'])write(mode,waterfall(s,defaults,{w,h,rows,range:30,mode}))
write('eligible',Uint8Array.from(p.usable))
write('flags',Uint8Array.from(p.flag))
