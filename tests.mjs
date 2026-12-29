import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {decode,prepare,defaults,balance,mosaic,waterfall,point,grid,tiff,bounds,feet,span} from './src/core.js'

function fixture({n=80,zero=false,tail=false}={}){
 const count=400,size=144+count,buf=Buffer.alloc(8+n*size)
 buf.writeUInt16LE(2)
 for(let i=0;i<n;i++){
  const offset=8+i*size,b=buf.subarray(offset,offset+size)
  b.writeUInt32LE(offset);b.writeUInt16LE(size,28);b.writeUInt16LE(5,32);b.writeUInt16LE(count,34)
  b.writeUInt32LE(i,36);b.writeFloatLE(-10/feet,40);b.writeFloatLE(10/feet,44);b.writeFloatLE(zero?0:6/feet,64)
  b.writeFloatLE(4,100);b.writeInt32LE(100000,108);b.writeInt32LE(100000+Math.floor(i/5),112)
  b.writeUInt32LE(120*i,140)
  for(let j=0;j<count;j++)b[144+j]=Math.abs(j+.5-200)<120?20:j<200?70:100
 }
 return new Blob([tail?buf.subarray(0,-1):buf])
}
async function run(opts){
 const s=await decode(fixture(opts));prepare(s,defaults);balance(s);return s
}
test('channel framing, time and the 6-8-10 triangle',async()=>{
 const s=await run()
 assert.equal(s.raw.n,80);assert.equal(s.raw.time[50],6)
 assert.ok(Math.abs(span(s.raw,s.p,31)-8)<1e-5)
 const {p}=s
 assert.ok(point(p,20,-5)[0]<p.lon[20]&&point(p,20,5)[0]>p.lon[20])
 const args={w:200,h:1,rows:[13],range:10,mode:'flat'}
 const a=waterfall(s,defaults,args)
 assert.equal(a[0],0);assert.ok(a[29]<a[170]&&a[29]>0)
 const raw=waterfall(s,defaults,{...args,mode:'raw'})
 assert.ok(raw[100]<raw[170])
 const port=waterfall(s,defaults,{...args,centre:-5,range:1})
 assert.ok(port.every(v=>v===a[50]))
})
test('missing depths, editing, and filtered coverage',async()=>{
 const s=await run({zero:true})
 assert.equal(s.p.flag[40],3);assert.ok(Math.abs(s.p.bed[40]-6)<.12)
 const o={...defaults,bottom:'log',picks:[{i:10,d:5},{i:60,d:7}]}
 prepare(s,o);balance(s)
 assert.equal(s.p.bed[35],6);assert.equal(s.p.flag[35],4);assert.equal(s.p.flag[79],0)
 const g=grid(s,bounds(s),.2)
 const a=mosaic(s,o,g),b=mosaic(s,o,{...g,lo:0,hi:5})
 assert.ok(a.cells>0);assert.equal(b.cells,0)
 const t=tiff(g,a.bytes);assert.equal(t.length,512+g.w*g.h);assert.deepEqual(t.subarray(512),a.bytes)
 assert.throws(()=>grid(s,bounds(s),.0001))
})
test('truncation and an invalid file signature',async()=>{
 const s=await run({tail:true});assert.equal(s.raw.n,79);assert.match(s.raw.warn,/Incomplete/)
 await assert.rejects(decode(new Blob([Buffer.alloc(300)])),/Lowrance/)
})
test('display range eases over a step without changing the measurements',async()=>{
 const {viewRange}=await import('./src/core.js')
 const raw={time:Array.from({length:81},(_,i)=>i/10),range:Array.from({length:81},(_,i)=>i<40?30:45)}
 const original=[...raw.range],v=raw.time.map((_,i)=>viewRange(raw,i))
 assert.equal(v[0],30);assert.equal(v.at(-1),45)
 assert.ok(v.every((r,i)=>i===0||r>=v[i-1]&&r-v[i-1]<1))
 assert.deepEqual(raw.range,original)
})

test('GPX preserves routes, split tracks and waypoint text',async()=>{
 const {navigation,lineFeature,restoreLine,writeGPX}=await import('./src/gpx.js')
 const t={raw:{time:[0,1,2,3,6],n:5},p:{good:[1,0,1,1,1],lon:[2,3,4,5,6],lat:[1,2,3,4,5]}}
 const parts=navigation(t,[0,4])
 assert.deepEqual(parts.map(p=>p.length),[1,2,1])
 assert.deepEqual(navigation(t,[2,3]),[parts[1]])
 const line={kind:'trk',name:'A & B',parts,visible:false}
 const restored=restoreLine(lineFeature(line))
 assert.equal(restored.visible,false)
 assert.deepEqual(restored.parts,parts)
 const xml=writeGPX([{name:'A <mark>',xy:[115,-32]}],[restored,{...line,kind:'rte',parts:[parts[1]]}])
 assert.match(xml,/lat="-32.000000000" lon="115.000000000"><name>A &lt;mark&gt;/)
 assert.ok(xml.indexOf('<rte>')<xml.indexOf('<trk>'))
 assert.equal(xml.match(/<trkseg>/g).length,3)
 assert.throws(()=>writeGPX([{xy:[115,91]}],[]))
})

test('survey averages visible observations, retaining each track time filter',async()=>{
 globalThis.document={querySelectorAll:()=>[],getElementById:()=>({})}
 const {composite}=await import('./src/survey.js').finally(()=>delete globalThis.document)
 const bbox=[1,2,3,4]
 const tracks=[[0,10,30],[0,20,0],[0,60,80],[90,90,90]].map((worker,i)=>({
  worker,box:bbox,visible:i!==3,selection:[i,i+1],raw:{n:10},o:{}
 }))
 const windows=[]
 const result=await composite({tracks},{w:3,h:1,bbox},async(op,g,worker)=>{
  windows.push([g.lo,g.hi])
  return {bytes:Uint8Array.from(worker),cells:2}
 })
 assert.deepEqual(windows,[[0,1],[1,2],[2,3]])
 assert.deepEqual([...result.bytes],[0,30,55])
})

test('SL3 skips short auxiliary records and reads the combined and secondary echoes',async()=>{
 const header=Buffer.from([3,0,2,0,128,12,1,0]),parts=[header]
 let pos=8
 function add(ch,len,n){
  const b=Buffer.alloc(len)
  b.writeUInt32LE(pos);b.writeUInt16LE(len,8);b.writeUInt16LE(ch,12)
  b.writeUInt32LE(n,44)
  pos+=len;parts.push(b)
  return b
 }
 for(let i=0;i<3;i++){
  add(7,156,28)
  for(const ch of [0,1,2,5]){
   const b=add(ch,568,400)
   b.writeUInt32LE(10+i,16);b.writeFloatLE(ch===5?-100:0,20);b.writeFloatLE(100,24)
   b.writeFloatLE(20,48);b.writeFloatLE(4,84);b.writeFloatLE(22,88)
   b.writeInt32LE(100000,92);b.writeInt32LE(-100000,96)
   b.writeUInt32LE(900+i*120,124);b.fill(55+ch,168)
  }
 }
 const s=await decode(new Blob(parts)),r=s.raw
 assert.equal(r.format,3);assert.equal(r.n,3);assert.equal(r.time[2],.24)
 assert.equal(r.range[0],100*feet);assert.equal(r.depth[0],20*feet)
 assert.equal(r.frame[1],11);assert.equal(r.temperature[1],22)
 assert.equal(s.secondary[1].a[1],56);assert.equal(s.data[0][0],60)
 assert.equal(r.warn,'')
 parts.at(-1).writeUInt32LE(0xffffffff,44)
 const truncated=await decode(new Blob(parts))
 assert.equal(truncated.raw.n,2);assert.match(truncated.raw.warn,/Invalid echo length/)
})

import {matches,choosePass,passes,waterfallOffset} from './src/waypoints.js'

function crossing(key){
 const ones=[1,1,1,1],zeros=[0,0,0,0]
 return {key,visible:true,i:0,o:{...defaults,outer:100},
  raw:{n:4,time:[0,.1,22,22.1],range:[15,15,15,15]},
  p:{mx:100000,my:100000,lon:zeros,lat:[-.00001,0,0,-.00001],good:ones,usable:ones,
   bed:[6,6,6,6],along:[0,1,41,42],heading:[0,0,Math.PI,Math.PI]}}
}
test('one GPX waypoint projects onto both passes with opposite sides and correct slant range',()=>{
 const t=crossing('a'),m=Object.freeze({xy:[.00008,0],track:null,i:null})
 const hits=matches(t,m)
 assert.deepEqual(hits.map(h=>h.i),[1,2])
 assert.deepEqual(hits.map(h=>waterfallOffset(t,h,'flat')),[8,-8])
 assert.deepEqual(hits.map(h=>waterfallOffset(t,h,'raw')),[10,-10])
 t.o.side='port'
 assert.ok(Number.isNaN(waterfallOffset(t,hits[0],'flat')))
 assert.equal(matches(t,m),hits)
 t.p={...t.p,heading:[1,1,1,1]}
 assert.deepEqual(matches(t,m),[])
})
test('waypoints need a valid position, bottom and coverage, linked contacts keep their ping',()=>{
 const t=crossing('a'),m={xy:[.00008,0]}
 assert.deepEqual(matches(t,{xy:[.00014,0]}),[])
 assert.deepEqual(matches(t,{xy:[0,.0001]}),[])
 t.p.good=[0,1,0,1];t.p.bed=[6,0,6,0]
 assert.deepEqual(matches(t,m),[])
 const c={...m,track:'a',i:0,g:4}
 assert.deepEqual(matches(t,c),[c])
 assert.deepEqual(matches(crossing('b'),c).map(h=>h.i),[1,2])
})
test('waypoint navigation respects visibility, selected interval and current pass',()=>{
 const a=crossing('a'),b=crossing('b'),s={tracks:[a,b],current:b},m={xy:[.00008,0]}
 b.selection=[2,3]
 assert.equal(choosePass(s,m).hit.i,2)
 assert.equal(choosePass(s,m).t,b)
 b.visible=false
 assert.equal(choosePass(s,m).t,a)
 a.visible=false
 assert.equal(choosePass(s,m),null)
})
test('pass order stays fixed across recordings and retains a marked ping only once',()=>{
 const a=crossing('a'),b=crossing('b'),s={tracks:[a,b],current:b}
 const m=Object.freeze({xy:[.00008,0],track:'a',i:0,g:8})
 assert.equal(choosePass(s,m).hit,m)
 const order=()=>passes(s,m).map(({t,hit})=>[t.key,hit.i])
 const expected=[['a',0],['a',2],['b',1],['b',2]]
 assert.deepEqual(order(),expected)
 s.current=a;a.onlyView=true;a.slice=[0,1]
 assert.deepEqual(order(),expected)
 b.visible=false
 assert.deepEqual(order(),expected.slice(0,2))
 assert.equal(passes(s,m)[0].hit,m)
})

import {cropPass,lookAngle} from './src/waypoints.js'
import {interpolate,bins} from './src/surface.js'

test('a continuous sweeping turn produces one view, a return visit produces another',()=>{
 const t=crossing('a'),m={xy:[.00008,0]}
 t.p.lat[3]=0;t.p.heading=[0,.04,.12,.12];t.p.along=[0,8,16,120];t.raw.time=[0,6,12,110]
 assert.deepEqual(matches(t,m).map(h=>h.i),[1,3])
 assert.equal(lookAngle(t,{i:0,g:1}),90)
 assert.equal(lookAngle(t,{i:0,g:-1}),270)
})
test('contact sheet crops centre the selected ping at a shared ground scale',()=>{
 const t=crossing('a')
 t.p.along=[0,1,2,3]
 const crop=cropPass({t,hit:{i:1,g:-8}},5,5,5)
 assert.deepEqual([...crop.rows],[3,2,1,0,-1])
 assert.equal(crop.centre,-8)
 assert.equal(crop.range,2.5)
 assert.equal(crop.mode,'flat')
 assert.equal(cropPass({t,hit:{i:2,g:20}},5,5,5).range,crop.range)
})
test('depth surface follows the soundings and leaves holes outside support',()=>{
 const grid={w:10,h:10,points:[[0,0,10],[10,0,20],[0,10,30]]}
 const z=interpolate(grid,[0,1,2],11,11).z
 assert.equal(z[2*11+3],17)
 assert.equal(z[10*11+10],0)
 assert.equal(interpolate({...grid,points:[[0,0,1],[5,0,1],[10,.01,1]]},[0,1,2],11,11),null)
 assert.equal(interpolate({...grid,points:[[0,0,1],[150,0,1],[0,10,1]]},[0,1,2],11,11),null)
 const t=crossing('a'),state={tracks:[t],p:t.p}
 t.p.bed=[5,6,100,9];t.p.usable=[1,1,1,0]
 const sample=()=>bins(state,()=>[0,3],[0,-.0001,.0001,0]).points
 assert.equal(sample()[0][2],6)
 t.visible=false;assert.equal(sample().length,0)
})

import {distinctLooks} from './src/waypoints.js'
test('distinct beam bearings cross north and prefer the closer view',()=>{
 const t=crossing('a')
 t.p.heading=[-Math.PI/2-.05,-Math.PI/2+.05,-Math.PI/2,0]
 const views=[21,10,-15,12].map((g,i)=>({t,hit:{g,i}}))
 assert.deepEqual(distinctLooks(views),views.slice(1))
})

import {sheetFrame} from './src/waypoints.js'
test('north-up keeps scale and covers every corner, even on diagonal passes',()=>{
 const t=crossing('a'),hit={i:0,g:8},view={t,hit}
 for(const [w,h] of [[900,675],[1600,1200],[600,450]]){
  for(const angle of [0,.42,-.8,Math.PI/2,Math.PI,-2.73]){
   t.p.heading[0]=angle
   const frame=sheetFrame(view,24,w,h,true)
   assert.equal(frame.angle,angle)
   assert.ok(Math.abs(frame.width/frame.w-24/w)<1e-12)
   for(const x of [-w/2,w/2])for(const y of [-h/2,h/2]){
    const sx=x*Math.cos(angle)+y*Math.sin(angle),sy=y*Math.cos(angle)-x*Math.sin(angle)
    assert.ok(Math.abs(sx)<=frame.w/2&&Math.abs(sy)<=frame.h/2)
   }
   assert.deepEqual(sheetFrame(view,24,w,h,false),{angle:0,width:24,w,h})
  }
 }
})
test('eastbound passes put forward returns east, starboard south and port north',()=>{
 const t=crossing('a'),hit={i:0,g:8}
 t.p.heading[0]=Math.PI/2
 const {angle}=sheetFrame({t,hit},24,900,675,true)
 assert.ok(Math.abs(Math.sin(angle)-1)<1e-9)
 assert.equal(lookAngle(t,hit),180)
 assert.equal(lookAngle(t,{i:0,g:-8}),0)
})

import {rulerLabel} from './src/ruler.js'
test('measurement follows the line in either direction, clear of endpoints and panel controls',()=>{
 const label=(a,b,map=false)=>rulerLabel(a,b,500,400,90,26,map)
 assert.deepEqual(label([100,160],[300,160]),[200,137])
 assert.deepEqual(label([300,160],[100,160]),[200,137])
 assert.deepEqual(label([100,110],[100,250]),[155,180])
 for(let x=240;x<=260;x++)assert.ok(label([100,110],[x,220])[1]<165)
 assert.ok(label([100,50],[300,50])[1]>50)
 assert.ok(label([480,60],[480,140],true)[0]+45<=500-54)
 assert.deepEqual(label([-200,200],[200,200]),[100,177])
 assert.equal(label([20,490],[90,450]),null)
 assert.equal(label([200,-90],[200,27]),null)
 assert.deepEqual(label([200,220],[200,220]),[200,197])
})

import {qgisFiles} from './src/qgis.js'
test('portable QGIS survey includes filtered lines, bottom picks and safe contact text',()=>{
 const name='A & B <test>',xy=[115,-32],t={name,raw:{time:[1,2,3],frame:[4,5,6]},p:{
  lon:[114,115,116],lat:[-32,-32,-32],good:[1,1,1],bed:[8,7,0],flag:[1,3,0],usable:[1,1,0]}}
 const config={bbox:[115,-33,116,-32],bytes:new Uint8Array([1,2,3]),tracks:[{t,lo:1,hi:2}],
  contacts:[{type:'Feature',geometry:{type:'Point',coordinates:xy},properties:{name}}],
  lines:[{name,kind:'rte',parts:[[{xy},{xy:[116,-32]}]]}],colors:['000000','ff0000','ff2222','ff5555','ffcccc','ffffff']}
 const files=qgisFiles(config),read=k=>new TextDecoder().decode(files[k])
 const data=k=>JSON.parse(read('survey_'+k+'.geojson')).features
 const xml=read('Survey.qgs')
 assert.equal(files['survey_mosaic.tif'],config.bytes)
 assert.match(xml,/EPSG:32750/)
 assert.match(xml,/proj=longlat/)
 assert.doesNotMatch(xml,/A & B/)
 assert.deepEqual(data('tracks')[0].geometry.coordinates,[[xy,[116,-32]]])
 assert.equal(data('gpx')[0].properties.kind,'rte')
 assert.equal(data('contacts')[0].properties.name,name)
 assert.equal(data('depth').length,1)
 assert.equal(data('depth')[0].properties.depth_m,7)
 for(const [,file] of xml.matchAll(/<datasource>attachment:([^<]+)/g))assert.ok(files[file])
 const bare=qgisFiles({...config,tracks:[],contacts:[],lines:[],bbox:[-75,40,-74,41]})
 assert.deepEqual(Object.keys(bare).sort(),['Survey.qgs','survey_mosaic.tif'])
 assert.match(new TextDecoder().decode(bare['Survey.qgs']),/EPSG:32618/)
})

import {coordinates,searchSurvey} from './src/search.js'
test('search accepts decimal latitude first and preserves map precision',()=>{
 const expected=[141.2345678,-32.1234567]
 for(const q of ['-32.1234567, 141.2345678',' −32.1234567 141.2345678 ']){
  assert.deepEqual(coordinates(q),expected)
  assert.equal(searchSurvey({},q)[0].item.temporary,true)
 }
 for(const q of ['141.2345678,-32.1234567','-31,181','-31,','-31,115,3','1-OvularMound-6m'])assert.equal(coordinates(q),null)
})
test('search finds survey names, numbered targets, recordings and GPX routes',()=>{
 const s={contacts:[{name:'Starfish Bay'},{name:'71-LongRidge-9m',file:'targets.gpx'}],tracks:[{name:'Survey 12.sl2'}],lines:[{name:'Rivière',kind:'rte'}]}
 const find=q=>searchSurvey(s,q)[0]?.item
 for(const q of ['T71','long ridge','ridge 71'])assert.equal(find(q),s.contacts[1])
 assert.equal(find('star fish'),s.contacts[0])
 assert.equal(find('SL2'),s.tracks[0])
 assert.equal(find('riviere'),s.lines[0])
 assert.equal(find('missing'),undefined)
})
