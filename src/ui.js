export const $=id=>document.getElementById(id)
export const icons={
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
 grid:'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
 eye:'M2 12Q12 -3 22 12Q12 27 2 12zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
 eyeOff:'M3 3l18 18M6 7q-2 1-4 5 6 9 14 6M9 5q7-2 13 7l-3 4M10 10a3 3 0 0 0 4 4',
 picture:'M3 4h18v16H3zM4 17l5-5 4 4 3-3 5 5M16 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
 open:'M3 19V5h7l2 3h8v3M3 19l3-8h16l-3 8z',
 download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
 waves:'M2 12h3l2-6 4 13 3-16 3 12 2-6 1 3h2',
 pin:'M19 10c0 5-7 12-7 12S5 15 5 10a7 7 0 1 1 14 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
 ruler:'m3 15 12-12 6 6L9 21zM6 12l3 3m0-6 2 2m1-5 3 3',
 tune:'M3 6h3m4 0h11M3 12h11m4 0h3M3 18h5m4 0h9M6 4h4v4H6zM14 10h4v4h-4zM8 16h4v4H8z',
 expand:'M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5',
 map:'m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15m6-12v15',
 cube:'m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10',
 layers:'m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
 minus:'M5 12h14',plus:'M5 12h14M12 5v14',
 fit:'M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5M8 9h8v6H8z',
 focus:'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 2v4m0 12v4M2 12h4m12 0h4M13 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
 left:'M15 5l-7 7 7 7',right:'M9 5l7 7-7 7',
 prev:'M5 5v14M19 5 8 12l11 7z',next:'M19 5v14M5 5l11 7-11 7z',play:'M6 4v16l14-8z',pause:'M7 5v14m10-14v14',
 help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 3q-1 .5-1 2m0 3v.1',
 close:'M5 5l14 14M5 19 19 5',pen:'m3 21 1-5L17 3l4 4-13 13zM14 6l4 4'
}
export const icon=k=>'<svg viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" stroke-width="'+(k==='pause'?4:1.8)+'" fill="'+(k==='play'?'currentColor':'none')+'" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[k]+'"/></svg>'
document.querySelectorAll('[data-icon]').forEach(e=>e.insertAdjacentHTML('afterbegin',icon(e.dataset.icon)))
export const text=(id,value)=>$(id).textContent=value
export const on=(id,fn)=>$(id).onclick=fn
export const active=(id,b)=>$(id).classList.toggle('active',b)
export const show=(id,b)=>$(id).hidden=!b
let timer
export function toast(s){text('toast',s);show('toast',true);clearTimeout(timer);timer=setTimeout(()=>show('toast',false),4300)}
export function modal(title,body){text('title',title);$('body').innerHTML=body;$('modal').showModal()}
on('close',()=>$('modal').close())
export async function save(blob,name){
 if(DESKTOP){
  const headers={'x-filename':name.replace(/[^a-zA-Z0-9 ._-]/g,'_')}
  try{
   const done=await window.__TAURI__.core.invoke('save_file',await blob.arrayBuffer(),{headers})
   if(done&&!$('modal').open)toast('Saved')
  }catch(e){if($('modal').open)$('modal').close();toast(String(e))}
  return
 }
 const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),20000)
}
export const clock=t=>[Math.floor(t/3600),Math.floor(t/60)%60,Math.floor(t)%60].map(x=>('0'+x).slice(-2)).join(':')
export function context(id){
 const c=$(id),d=Math.min(2,devicePixelRatio),w=c.clientWidth,h=c.clientHeight
 if(!w||!h)return null
 if(c.width!==Math.round(w*d))c.width=Math.round(w*d)
 if(c.height!==Math.round(h*d))c.height=Math.round(h*d)
 const ctx=c.getContext('2d');if(ctx.reset)ctx.reset();else{ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,c.width,c.height)}ctx.scale(d,d);ctx.font='11px Menlo,monospace';ctx.textBaseline='middle'
 return {ctx,w,h,d}
}
export const palettes={
 Amber:['080606','39200e','875021','d89544','ffd884','fffce1'],
 Ice:['030e17','0c3351','196380','56afc8','b2edff','ffffff'],
 Copper:['0a0609','431b20','923828','de7042','ffd095','fff9e0'],
 Grey:['030609','313335','606266','989b9e','cacdd1','ffffff'],
 Jade:['040c0c','0c352e','146754','40b090','a6f3cd','fffff0']
}
const accents={
 Amber:['#a55a07','#ffbf60'],Jade:['#087c70','#65e2cb'],
 Copper:['#af4728','#ff9575'],Ice:['#166e95','#82e0ff'],Grey:['#515960','#e0e4e7']
}
export const theme={}
const lut=new Uint32Array(256)
export function palette(name=$('palette').value,table=lut){
 const cols=palettes[name]
 if(table===lut){
  $('swatch').style.background='linear-gradient(45deg,#'+cols.join(',#')+')'
  ;[theme.accent,theme.light]=accents[name]
  document.documentElement.style.setProperty('--accent',theme.accent)
 }
 for(let i=1;i<256;i++){
  const k=i/51,j=Math.min(4,k|0),f=k-j
  let v=0xff000000
  for(let a=0;a<3;a++){
   const get=n=>parseInt(cols[n].slice(a*2,a*2+2),16)
   v|=Math.round(get(j)*(1-f)+get(j+1)*f)<<(a*8)
  }
  table[i]=v
 }
}
export function paint(c,bytes,w,h,table=lut){
 if(c.width!==w)c.width=w
 if(c.height!==h)c.height=h
 const ctx=c.getContext('2d'),img=ctx.createImageData(w,h),u=new Uint32Array(img.data.buffer)
 for(let i=0;i<bytes.length;i++)u[i]=table[bytes[i]]
 ctx.putImageData(img,0,0)
}
