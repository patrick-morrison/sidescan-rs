import {$,active,show,text,on,clock,icon} from './ui.js'
export function contacts(s,jump,changed,exportGeo,download){
 const panel=$('contactPanel'),list=$('entries')
 function toggle(open){
  active('contacts',open);show('contactPanel',open);show('slide',open)
  if(open)render()
 }
 function render(){
  text('count',s.contacts.length)
  if(panel.hidden)return
  list.replaceChildren()
  $('pointGPX').disabled=$('geo').disabled=$('table').disabled=!s.contacts.length
  const q=$('find').value.trim().toLowerCase()
  for(const m of s.contacts){
   if(!m.name.toLowerCase().includes(q))continue
   const row=document.createElement('div')
   row.className='entry'
   const btn=document.createElement('button'),name=document.createElement('b'),meta=document.createElement('small')
   name.textContent=m.name
   const t=s.tracks.find(t=>t.key===m.track)
   meta.textContent=t?clock(t.raw.time[m.i])+' · '+(m.g==null?'Map':Math.abs(m.g).toFixed(1)+' m '+(m.g<0?'P':'S'))+(s.tracks.length>1?' · '+t.name:''):(m.file||'Map')
   btn.append(name,meta);btn.title=m.xy[1].toFixed(7)+', '+m.xy[0].toFixed(7)
   btn.classList.toggle('active',m===s.selected)
   btn.onclick=()=>{s.selected=m;jump(m);render()}
   const edit=document.createElement('button')
   edit.className='square';edit.innerHTML=icon('pen');edit.title='Edit contact'
   edit.onclick=()=>{
    const input=document.createElement('input')
    input.type='text';input.value=m.name;input.maxLength=70
    const done=document.createElement('button'),del=document.createElement('button')
    done.textContent='Save';done.className='primary';del.textContent='Remove'
    done.onclick=()=>{m.name=input.value.trim()||m.name;changed()}
    del.onclick=()=>{
     if(del.textContent==='Remove'){del.textContent='Confirm';return}
     s.contacts.splice(s.contacts.indexOf(m),1);if(s.selected===m)s.selected=null;changed()
    }
    input.onkeydown=e=>{if(e.key==='Enter')done.click();if(e.key==='Escape')render()}
    row.classList.add('editing');row.replaceChildren(input,done,del);input.focus();input.select()
   }
   row.append(btn,edit);list.append(row)
  }
  if(!list.children.length)list.textContent=s.contacts.length?'No matches':'Right-click a point to add a contact.'
 }
 on('contacts',()=>toggle(panel.hidden));on('hideContacts',()=>toggle(false))
 $('find').oninput=render;on('geo',exportGeo)
 on('table',()=>{
  const rows=['name,longitude,latitude,frame,elapsed_s,ground_m,bottom_m,file']
  for(const m of s.contacts){
   const value=m.name.replace(/^[=+@-]/,"'$&").replaceAll('"','""')
   const t=s.tracks.find(t=>t.key===m.track)
   rows.push(['"'+value+'"',...m.xy,t?.raw.frame[m.i],t?.raw.time[m.i],m.g,m.bed,'"'+String(t?.name||m.file||'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"'].join(','))
  }
  download(rows.join('\r\n'),'text/csv','-contacts.csv')
 })
 const handle=$('slide')
 handle.onpointerdown=e=>{handle.setPointerCapture(e.pointerId)}
 handle.onpointermove=e=>{if(handle.hasPointerCapture(e.pointerId))panel.style.width=Math.max(185,Math.min(innerWidth*.4,innerWidth-e.clientX))+'px'}
 handle.ondblclick=()=>panel.style.width=''
 return {render,toggle}
}
