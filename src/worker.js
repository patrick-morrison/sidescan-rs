import {decode,prepare,balance,waterfall,mosaicSteps,tiff} from './core.js'
let s
self.onmessage=async({data:m})=>{
 const {id,op,o}=m
 try{
  if(op==='load'||op==='adjust'){
   if(op==='load')s=await decode(m.file,value=>postMessage({id,value}))
   const p=prepare(s,o);balance(s)
   postMessage({id,p,raw:op==='load'?s.raw:null})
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
