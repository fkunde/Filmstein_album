import 'server-only'
import {GetObjectCommand} from '@aws-sdk/client-s3'
import {r2} from '@/lib/r2/client'
import {withR2MediaScratch,type R2ScratchReader} from './mediaR2Scratch'

/** SDK returns a Node readable on the server. No image bytes are buffered here. */
export const streamR2ScratchObject:R2ScratchReader=async(bucket,key,signal)=>{
  if(!process.env.R2_BUCKET_NAME || bucket!==process.env.R2_BUCKET_NAME) throw new Error('R2 bucket is not authorized')
  const result=await r2.send(new GetObjectCommand({Bucket:bucket,Key:key}),{abortSignal:signal})
  const body=result.Body as AsyncIterable<Uint8Array>|undefined
  if(!body || typeof body[Symbol.asyncIterator]!=='function') throw new Error('R2 response is not streamable')
  return {contentLength:result.ContentLength,body,etag:result.ETag}
}
export {withR2MediaScratch}
