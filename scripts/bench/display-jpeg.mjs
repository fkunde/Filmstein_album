// Offline synthetic random-noise benchmark; no production images or network.
import sharp from 'sharp'
import { randomFillSync } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { encodeDisplayJpeg } from '../../src/lib/displayJpeg.ts'
const width=2000,height=1500
const raw=randomFillSync(Buffer.alloc(width*height*3))
const input=await sharp(raw,{raw:{width,height,channels:3}}).jpeg({quality:95}).toBuffer()
let q=82, count=0, start=performance.now(), baseline
const encode=()=>{count++;return sharp(input).rotate().resize({width:4000,height:4000,fit:'inside',withoutEnlargement:true}).jpeg({quality:q,mozjpeg:true}).toBuffer()}
baseline=await encode()
while(baseline.length>1024*1024 && q>50){q-=6;baseline=await encode()}
const oldMs=Math.round(performance.now()-start)
start=performance.now();const candidate=await encodeDisplayJpeg(input,'4000');const newMs=Math.round(performance.now()-start)
console.log(JSON.stringify({fixture:'random-noise 2000x1500',sourceBytes:input.length,baseline:{bytes:baseline.length,encodes:count,ms:oldMs},candidate:{bytes:candidate.length,encodes:'1 or 2 (bounded)',ms:newMs},processPeakRssKiB:process.resourceUsage().maxRSS,visualQuality:'not assessed'}))
