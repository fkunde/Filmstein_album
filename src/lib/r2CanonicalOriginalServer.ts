import 'server-only'
import {PutObjectCommand} from '@aws-sdk/client-s3'
import {getSignedUrl} from '@aws-sdk/s3-request-presigner'
import {r2} from '@/lib/r2/client'

/** Only offered to explicitly capable clients. The immutability and SHA
 * headers must be signed (not just suggested) and replay always uses the
 * same policy. Legacy clients keep exactly their old Content-Type contract. */
export async function signedCanonicalOriginalPut(bucket:string,key:string,sha256:string) {
  if(!bucket || bucket!==process.env.R2_BUCKET_NAME) throw Error('Unauthorized R2 upload bucket')
  if(!/^[a-f0-9]{64}$/.test(sha256)) throw Error('Invalid original checksum')
  const checksum=Buffer.from(sha256,'hex').toString('base64')
  const mimeType='application/octet-stream'
  const command=new PutObjectCommand({Bucket:bucket,Key:key,ContentType:mimeType,IfNoneMatch:'*',ChecksumSHA256:checksum})
  const headers:Record<string,string>={'Content-Type':mimeType,'If-None-Match':'*','x-amz-checksum-sha256':checksum}
  const uploadUrl=await getSignedUrl(r2,command,{expiresIn:900,
    signableHeaders:new Set(['content-type','if-none-match','x-amz-checksum-sha256']),
    unhoistableHeaders:new Set(['x-amz-checksum-sha256']),
  })
  const signed=new Set((new URL(uploadUrl).searchParams.get('X-Amz-SignedHeaders')??'').split(';'))
  if(!['content-type','if-none-match','x-amz-checksum-sha256'].every(h=>signed.has(h))) throw Error('Immutable upload conditions not signed')
  return {uploadUrl,headers}
}

export async function prepareCanonicalOriginal(projectId:string,sessionId:string,actorId:string):Promise<string>{
  const {createScopedCanonicalIntakeClient}=await import('@/lib/supabase/server')
  const client=createScopedCanonicalIntakeClient({projectId,sessionId,actorId})
  const {data,error}=await client.rpc('snapflare_prepare_canonical_original',{sid:sessionId,pid:projectId,actor:actorId})
  if(error||typeof data!=='string')throw Error('Canonical source unavailable; retry the same session')
  return data
}
