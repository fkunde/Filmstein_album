import {test} from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import {measureThumbnailQuality,inspectThumbnailQuality,maybeInspectThumbnailQuality} from '../src/lib/thumbnailQualityPrecheck.ts'

const frame=(value:number|((x:number,y:number)=>[number,number,number]),width=400,height=400)=>{
 const rgb=Buffer.alloc(width*height*3)
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const p=typeof value==='function'?value(x,y):[value,value,value]
  const i=(y*width+x)*3;rgb[i]=p[0];rgb[i+1]=p[1];rgb[i+2]=p[2]
 }
 return rgb
}

test('near blank extremes are explicit advisory only, never a rejection result',()=>{
 const black=measureThumbnailQuality(frame(2),400,400)
 const white=measureThumbnailQuality(frame(252),400,400)
 assert.equal(black.exposure,'nearly_black');assert.equal(black.darkClipBps,10000)
 assert.equal(white.exposure,'nearly_white');assert.equal(white.lightClipBps,10000)
 for(const x of [black,white]){assert.equal(x.version,2);assert.equal(x.advisoryOnly,true);assert.equal(x.detail,'not_evaluated')}
})
test('isolated meaningful subjects and saturated colour protect low-key/high-key scenes',()=>{
 const point=(x:number,y:number)=>x>=180&&x<185&&y>=180&&y<185
 const stage=frame((x,y)=>point(x,y)?[245,245,245]:[1,1,1])
 const snow=frame((x,y)=>point(x,y)?[20,20,20]:[254,254,254])
 const deepBlue=frame(()=>[0,0,180])
 for(const input of [stage,snow,deepBlue]){
  assert.equal(measureThumbnailQuality(input,400,400).exposure,'none')
 }
})
test('low detail is not blur verdict; some locally sharp content suppresses hint',()=>{
 const gradient=(x:number)=>Math.round(30+190*x/399)
 const smooth=frame(x=>[gradient(x),gradient(x),gradient(x)])
 assert.equal(measureThumbnailQuality(smooth,400,400).detail,'very_low_detail')
 assert.equal(measureThumbnailQuality(frame(127),400,400).detail,'not_evaluated')
 const checker=frame((x,y)=>((Math.floor(x/4)+Math.floor(y/4))%2)?[20,20,20]:[225,225,225])
 assert.equal(measureThumbnailQuality(checker,400,400).detail,'none')
 const selective=frame((x,y)=>x>185&&x<215&&y>185&&y<215
  ? ((x+y)%2?[20,20,20]:[230,230,230]):[gradient(x),gradient(x),gradient(x)])
 assert.equal(measureThumbnailQuality(selective,400,400).detail,'none')
})
test('inspect only bounded generated JPEG; optional disabled and errors fail open',async()=>{
 const jpeg=await sharp(frame(3),{raw:{width:400,height:400,channels:3}}).jpeg().toBuffer()
 assert.equal((await inspectThumbnailQuality(jpeg)).exposure,'nearly_black')
 assert.equal(await maybeInspectThumbnailQuality(jpeg,false),undefined)
 assert.equal(await maybeInspectThumbnailQuality(Buffer.from('invalid'),true),undefined)
 const banner=await sharp(frame(3,401,100),{raw:{width:401,height:100,channels:3}}).jpeg().toBuffer()
 await assert.rejects(inspectThumbnailQuality(banner))
 assert.throws(()=>measureThumbnailQuality(Buffer.alloc(10),400,400))
 assert.equal(measureThumbnailQuality(frame(0,20,20),20,20).exposure,'none')
})
