import {createReadStream} from 'node:fs'
import type {Metadata} from 'sharp'
import {fitsHd,HD_PRESET} from './displayPolicy.ts'
import {stat} from 'node:fs/promises'

export type DisplayPreset='original'|'1600'|'4000'|'6000'
type Range={start:number;end:number}

// Walk markers, including between progressive scans. Keep only the JPEG codec
// segments and entropy. Never pass through APP*, COM, thumbnails or EOI trailers.
// Collect ranges before opening an output: a rejected candidate can still use
// Sharp, without poisoning the workspace or leaving a partial derivative.
async function imageRanges(input:AsyncIterable<Buffer>):Promise<Range[]|null>{
  const ranges:Range[]=[]
  let position=0,keep=0,marker=-1,kind=-1,lengthHigh=-1,remaining=0
  let started=false,frame=false,scanning=false,sawScan=false,segments=0
  for await(const buf of input){
    let i=0
    while(i<buf.length){
      if(remaining){
        const n=Math.min(remaining,buf.length-i)
        remaining-=n;i+=n
        continue
      }
      if(kind!==-1){
        if(lengthHigh===-1){lengthHigh=buf[i++];continue}
        const len=(lengthHigh<<8)+buf[i++]
        if(len<2)return null
        remaining=len-2
        if(kind===0xfe || (kind>=0xe0 && kind<=0xef)){
          // Adobe's transform may affect RGB interpretation. Convert instead.
          if(kind===0xee)return null
          if(marker>keep)ranges.push({start:keep,end:marker})
          keep=position+i+remaining
        }else if(kind===0xc0 || kind===0xc2){
          if(frame||len!==17)return null
          frame=true
        }else if(kind===0xda){
          if(!frame||len<8)return null
          sawScan=scanning=true
        }else if(kind!==0xdb && kind!==0xc4 && kind!==0xdd)return null
        marker=kind=lengthHigh=-1
        continue
      }
      if(marker<0){
        if(scanning){
          const next=buf.indexOf(0xff,i)
          if(next===-1)break
          i=next
        }
        if(buf[i]!==0xff)return null
        marker=position+i++
        continue
      }
      const code=buf[i++]
      if(code===0xff)continue
      if(scanning && (code===0 || (code>=0xd0 && code<=0xd7))){marker=-1;continue}
      scanning=false
      if(!started){
        if(code!==0xd8 || position+i!==2)return null
        started=true;marker=-1;continue
      }
      if(code===0xd9){
        if(!sawScan)return null
        ranges.push({start:keep,end:position+i})
        return ranges
      }
      if(++segments>512)return null
      kind=code
    }
    position+=buf.length
  }
  return null
}

async function* chunks(source:string|Buffer,signal?:AbortSignal){
  if(typeof source==='string'){
    for await(const chunk of createReadStream(source,{signal}))yield chunk as Buffer
  }else yield source
}
async function* sanitized(source:string|Buffer,ranges:Range[],signal?:AbortSignal){
  let index=0,offset=0
  for await(const chunk of chunks(source,signal)){
    while(index<ranges.length){
      const {start,end}=ranges[index]
      if(start>=offset+chunk.length)break
      yield chunk.subarray(Math.max(0,start-offset),end-offset)
      if(end>offset+chunk.length)break
      index++
    }
    if(index===ranges.length)return
    offset+=chunk.length
  }
  throw Error('JPEG source truncated during copy')
}

/** The immutable, private input is already hashed by the upload worker. */
export async function reuseMatchingJpeg(source:string|Buffer,meta:Metadata,preset:DisplayPreset,signal?:AbortSignal){
  const bytes=typeof source==='string'?(await stat(source)).size:source.length
  const allowed=preset===HD_PRESET?fitsHd(meta.width,meta.height,bytes):preset!=='original'&&Math.max(meta.width,meta.height)===Number(preset)
  if(!allowed || meta.format!=='jpeg' || meta.channels!==3 || meta.space!=='srgb' ||
     meta.hasProfile || meta.icc || (meta.orientation??1)!==1 || (meta.pages??1)!==1 ||
     meta.width*meta.height>48_000_000)return null
  const ranges=await imageRanges(chunks(source,signal))
  return ranges?sanitized(source,ranges,signal):null
}
