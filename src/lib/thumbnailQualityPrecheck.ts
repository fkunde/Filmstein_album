import sharp from 'sharp'

const MAX_EDGE=400
const MAX_PIXELS=MAX_EDGE*MAX_EDGE
const TILES=4

export type ThumbnailQualityPrecheck = {
  version:2
  source:'thumb-jpeg-400'
  advisoryOnly:true
  exposure:'nearly_black'|'nearly_white'|'none'
  detail:'very_low_detail'|'not_evaluated'|'none'
  darkClipBps:number
  lightClipBps:number
  p01:number
  p50:number
  p99:number
  laplacianVariance:number
  maxTileLaplacianVariance:number
}

function percentile(hist:Uint32Array,count:number,percent:number){
  const rank=Math.ceil(count*percent)
  let sum=0
  for(let i=0;i<hist.length;i++){sum+=hist[i];if(sum>=rank)return i}
  return 255
}
function variance(sum:number,sumSq:number,count:number){
  return count ? Math.max(0,sumSq/count-(sum/count)**2):0
}

/**
 * O(400×400), fixed-size histograms and 16 coarse tiles. RGB clipping rather
 * than just luma prevents saturated red/blue scenes from looking "black".
 * A genuinely intentional low-key frame may still be flagged; these scores
 * are advisory only, never permission to suppress an upload or AI task.
 */
export function measureThumbnailQuality(rgb:Uint8Array,width:number,height:number):ThumbnailQualityPrecheck {
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||
      width>MAX_EDGE||height>MAX_EDGE||rgb.length!==width*height*3)
    throw Error('Invalid bounded thumbnail')
  const count=width*height
  const luminance=new Uint8Array(count)
  const hist=new Uint32Array(256)
  let dark=0,light=0,minChannel=255,maxChannel=0
  for(let i=0,j=0;i<count;i++,j+=3){
    const r=rgb[j],g=rgb[j+1],b=rgb[j+2]
    const lo=Math.min(r,g,b),hi=Math.max(r,g,b)
    if(hi<=8)dark++
    if(lo>=247)light++
    if(lo<minChannel)minChannel=lo
    if(hi>maxChannel)maxChannel=hi
    const l=(77*r+150*g+29*b+128)>>8
    hist[l]++
    luminance[i]=l
  }
  const p01=percentile(hist,count,.01),p50=percentile(hist,count,.50),p99=percentile(hist,count,.99)
  // 99.9% clipping AND no meaningful highlight/shadow anywhere. Tiny images
  // lack adequate evidence; reject classification rather than invent scores.
  const exposure=count<4096?'none'
    :dark/count>=.999&&maxChannel<=16?'nearly_black'
    :light/count>=.999&&minChannel>=239?'nearly_white':'none'

  const tileCount=new Uint32Array(TILES*TILES)
  const tileSum=new Float64Array(TILES*TILES)
  const tileSumSq=new Float64Array(TILES*TILES)
  let n=0,sum=0,sumSq=0
  for(let y=1;y<height-1;y++){
    const ty=Math.min(TILES-1,Math.floor(y*TILES/height))*TILES
    for(let x=1;x<width-1;x++){
      const i=y*width+x
      const lap=luminance[i-width]+luminance[i+width]+luminance[i-1]+luminance[i+1]-4*luminance[i]
      const square=lap*lap
      const tile=ty+Math.min(TILES-1,Math.floor(x*TILES/width))
      tileCount[tile]++;tileSum[tile]+=lap;tileSumSq[tile]+=square
      n++;sum+=lap;sumSq+=square
    }
  }
  const laplacianVariance=variance(sum,sumSq,n)
  let maxTile=0
  for(let i=0;i<tileCount.length;i++)maxTile=Math.max(maxTile,variance(tileSum[i],tileSumSq[i],tileCount[i]))
  // Version 2 in-sample calibration: one visibly whole-frame blurred test
  // thumbnail measured 42/202.5, while the next lowest global variance was
  // 110.7 with sharply detailed regions. Retain the conservative margin.
  // Advisory only. Low-texture backgrounds and intended selective focus are
  // not camera blur; require enough tonal range and low detail in *every* tile.
  const detail=exposure!=='none'||Math.min(width,height)<128||p99-p01<20?'not_evaluated'
    :laplacianVariance<60&&maxTile<250?'very_low_detail':'none'
  return {version:2,source:'thumb-jpeg-400',advisoryOnly:true,exposure,detail,
    darkClipBps:Math.round(10000*dark/count),lightClipBps:Math.round(10000*light/count),
    p01,p50,p99,laplacianVariance:Math.round(laplacianVariance*10)/10,maxTileLaplacianVariance:Math.round(maxTile*10)/10}
}

/** Decode ONLY the already-produced small JPEG, never the source or HD. */
export async function inspectThumbnailQuality(input:Buffer|string):Promise<ThumbnailQualityPrecheck> {
  const pipeline=sharp(input,{limitInputPixels:MAX_PIXELS,failOn:'error'})
  const meta=await pipeline.metadata()
  if(meta.format!=='jpeg'||!meta.width||!meta.height||meta.width>MAX_EDGE||meta.height>MAX_EDGE||(meta.pages??1)!==1)
    throw Error('Expected generated JPEG thumbnail')
  const {data,info}=await pipeline.toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject:true})
  if(info.channels!==3)throw Error('Expected RGB thumbnail')
  return measureThumbnailQuality(data,info.width,info.height)
}

/** A/B calibration only. Optional analysis is never required for publication. */
export async function maybeInspectThumbnailQuality(input:Buffer|string,enabled=process.env.SNAPFLARE_THUMBNAIL_QUALITY_PRECHECK==='true'){
  if(!enabled)return undefined
  try{return await inspectThumbnailQuality(input)}catch{return undefined}
}
