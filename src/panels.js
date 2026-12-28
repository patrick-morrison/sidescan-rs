import {$} from './ui.js'
import {clamp} from './core.js'
export function panels(){
 const root=document.querySelector('main')
 let split=.543, height=144
 function layout(){
  const stacked=innerWidth<=760,w=root.clientWidth-28,h=root.clientHeight-16
  const first=stacked?Math.round(split*810):Math.round(clamp(split*w,Math.min(320,w/2),Math.max(w-310,w/2)))
  const bottom=clamp(height,84,stacked?380:Math.max(84,h-235))
  root.style.setProperty('--first',first+'px')
  root.style.setProperty('--last',bottom+'px')
  $('divide').setAttribute('aria-orientation',stacked?'horizontal':'vertical')
 }
 function bind(el,between){
  let move
  function begin(){
   const r=$('sonar').getBoundingClientRect(),b=$('timeline').getBoundingClientRect(),stacked=innerWidth<=760
   return delta=>{
    if(between)split=clamp(stacked?(r.height+delta)/810:(r.width+delta)/(root.clientWidth-28),.15,.85)
    else height=clamp(b.height+(stacked?delta:-delta),84,Math.max(84,stacked?380:root.clientHeight-251))
    layout()
   }
  }
  el.onpointerdown=e=>{
   if(e.button!==0)return
   const apply=begin(),x=between&&innerWidth>760
   move=p=>apply(x?p.clientX-e.clientX:p.clientY-e.clientY)
   el.setPointerCapture(e.pointerId)
  }
  el.onpointermove=e=>move?.(e)
  el.onpointerup=el.onpointercancel=()=>move=null
  el.ondblclick=()=>{if(between)split=.543;else height=144;layout()}
  el.onkeydown=e=>{
   if(!e.key.startsWith('Arrow'))return
   e.preventDefault();e.stopPropagation();begin()(['ArrowRight','ArrowDown'].includes(e.key)?16:-16)
  }
 }
 bind($('divide'),true);bind($('raise'),false)
 new ResizeObserver(layout).observe(root)
 layout()
 return {snapshot:()=>({split,height}),restore(v){
  if(Number.isFinite(v?.split))split=clamp(v.split,.15,.85)
  if(Number.isFinite(v?.height))height=clamp(v.height,84,2000)
  layout()
 }}
}
