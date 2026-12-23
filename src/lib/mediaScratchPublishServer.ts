import 'server-only'
import {Readable} from 'node:stream'
import {GetObjectCommand,HeadObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3'
import {r2} from '@/lib/r2/client'
import {publishScratchJpeg,type ScratchObjectStore} from './mediaScratchPublish'
/** R2 validates SHA-256 on single-part PUT; If-None-Match prevents overwrites. */
export function configuredScratchObjectStore(contentType='image/jpeg'):ScratchObjectStore {
 const bucket=process.env.R2_BUCKET_NAME
 if(!bucket)throw new Error('R2 bucket unavailable')
 return {
  async put(key,body,bytes,checksumBase64,signal){const stream=Readable.from(body);try {await r2.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:stream,ContentLength:bytes,ContentType:contentType,ChecksumSHA256:checksumBase64,IfNoneMatch:'*'}),{abortSignal:signal})} finally {stream.destroy()}},
  async head(key,signal){const result=await r2.send(new HeadObjectCommand({Bucket:bucket,Key:key}),{abortSignal:signal});return {bytes:result.ContentLength}},
  async get(key,signal){const result=await r2.send(new GetObjectCommand({Bucket:bucket,Key:key}),{abortSignal:signal});const body=result.Body as AsyncIterable<Uint8Array>|undefined;if(!body || typeof body[Symbol.asyncIterator]!=='function')throw new Error('R2 object is not streamable');return body},
 }
}
export {publishScratchJpeg}
