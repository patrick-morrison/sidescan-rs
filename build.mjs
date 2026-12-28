import fs from 'node:fs'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
const root=resolve(process.env.DEPS||'node_modules')
const {build}=createRequire(import.meta.url)(root+'/esbuild')
const read=file=>fs.readFileSync(file,'utf8')
const desktop=process.argv[2]==='--desktop'
const bundle=async name=>(await build({entryPoints:['src/'+name+'.js'],write:false,define:{DESKTOP:String(desktop)},minify:true,bundle:true,format:'iife',nodePaths:[root],target:'es2021'})).outputFiles[0].text
const lib=root+'/maplibre-gl/dist/'
const excerpt=''
const download=desktop?'':'<a href="https://github.com/patrick-morrison/sidescan-rs/releases/latest" target="_blank" rel="noopener noreferrer">Local version available here</a>'
let html=read('src/index.html').replace('<!--DOWNLOAD-->',download)
const scripts=read(lib+'maplibre-gl.js').replace(/\/\/# sourceMappingURL=.*$/gm,'')+'\n;const WORKER='+JSON.stringify(desktop?'':await bundle('worker'))+', DEM="'+''+'", SAMPLE="'+excerpt+'";\n'+await bundle('app')
html=html.replace('/*STYLES*/',()=>read(lib+'maplibre-gl.css')+read('src/style.css')).replace('/*APP*/',()=>scripts.replace(/<\/script/gi,'<\\/script')).replace('<!--LICENSES-->',()=>'<!--'+[read(lib+'LICENSE.txt'),read(root+'/three/LICENSE'),read(root+'/d3-contour/LICENSE'),read(root+'/d3-array/LICENSE'),read(root+'/internmap/LICENSE'),read(root+'/fflate/LICENSE'),read(root+'/delaunator/LICENSE'),read(root+'/robust-predicates/LICENSE')].join('\n').replaceAll('--','—')+'-->')
if(desktop){
 const dir='src-tauri/web/'
 fs.mkdirSync(dir,{recursive:true})
 fs.writeFileSync(dir+'index.html',html)
}else {
 fs.mkdirSync('dist',{recursive:true})
 fs.writeFileSync('dist/index.html',html)
}
