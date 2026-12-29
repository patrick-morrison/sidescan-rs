// Decimal latitude, longitude in the UI. MapLibre and GeoJSON use longitude first.
export function coordinates(query){
 const pair=query.trim().replaceAll('−','-').match(/^([+-]?(?:\d+\.?\d*|\.\d+))(?:\s*,\s*|\s+)([+-]?(?:\d+\.?\d*|\.\d+))$/)
 if(!pair)return null
 const lat=Number(pair[1]),lon=Number(pair[2])
 return Math.abs(lat)<=85.05112878&&Math.abs(lon)<=180?[lon,lat]:null
}

const key=str=>str.normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
export function searchSurvey(s,query){
 const name=query.trim(),xy=coordinates(name)
 if(xy)return [{item:{name,xy,temporary:true},label:'Coordinates'}]
 const q=key(name)
 if(!q||/^[+−\d.\s-]+,/.test(name))return []
 const target=q.match(/^(?:t|target)0*(\d+)$/)?.[1]
 const words=name.split(/\s+/).map(key).filter(Boolean)
 const results=[]
 function add(item,label){
  const text=key(item.name)
  const rank=text===q?0:target&&item.name.match(/^0*(\d+)\b/)?.[1]===target?1:
   text.startsWith(q)?2:text.includes(q)?3:words.every(w=>text.includes(w))?4:5
  if(rank<5)results.push({item,label,rank})
 }
 for(const m of s.contacts)add(m,m.file?'Waypoint':'Contact')
 for(const t of s.tracks)add(t,'Recording')
 for(const l of s.lines)add(l,l.kind==='rte'?'Route':'Track')
 return results.sort((a,b)=>a.rank-b.rank)
}

export function quickSearch(s,input,list,go){
 let results=[],index=0
 function close(){
  list.hidden=true
  input.setAttribute('aria-expanded','false')
  input.removeAttribute('aria-activedescendant')
 }
 function select(i){
  list.children[index]?.setAttribute('aria-selected','false')
  index=(i+results.length)%results.length
  const row=list.children[index]
  row.setAttribute('aria-selected','true')
  input.setAttribute('aria-activedescendant',row.id)
  row.scrollIntoView({block:'nearest'})
 }
 function choose(i){
  const {item}=results[i]
  input.value=''
  input.blur()
  go(item)
 }
 function update(){
  const q=input.value.trim()
  if(!q)return close()
  results=searchSurvey(s,q)
  list.replaceChildren()
  for(const [i,{item,label}] of results.entries()){
   const row=document.createElement('div'),title=document.createElement('span'),info=document.createElement('small')
   row.id='result-'+i;row.setAttribute('role','option')
   title.textContent=item.name
   info.textContent=label
   row.title=[item.name,item.file,item.xy?.slice().reverse().join(', ')].filter(Boolean).join(' · ')
   row.append(title,info)
   row.onclick=()=>choose(i)
   list.append(row)
  }
  if(!results.length)list.textContent=q.includes(',')?'Enter latitude, longitude':'No matches'
  list.hidden=false
  input.setAttribute('aria-expanded','true')
  input.removeAttribute('aria-activedescendant')
  if(results.length)select(0)
 }
 list.onmousedown=e=>e.preventDefault()
 input.oninput=input.onfocus=update
 input.onblur=close
 input.onkeydown=e=>{
  if(e.isComposing)return
  if(e.key==='Escape'){e.preventDefault();input.value='';input.blur();return}
  if(list.hidden||!results.length||!['Enter','ArrowDown','ArrowUp'].includes(e.key))return
  e.preventDefault()
  if(e.key==='Enter')choose(index)
  else select(index+(e.key==='ArrowDown'?1:-1))
 }
}
