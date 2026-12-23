import 'server-only'
import {DeleteObjectCommand,HeadObjectCommand,S3Client} from '@aws-sdk/client-s3'
import {mediaDBClient} from './uploadDirectWorker'

type Candidate={
  kind:'stage'|'preview'; bucket:string; ticket:string; victim:string; replacement:string
  bytes:number; sha:string; old_bytes:number; old_sha:string; etag:string|null
}
const uuid='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const preview=new RegExp('^('+uuid+')/([a-zA-Z0-9_-]+)/client-preview/('+uuid+')/('+uuid+')-('+uuid+')[.]jpg$')
const stage=new RegExp('^uploads/('+uuid+')/('+uuid+')/([a-zA-Z0-9_.-]+)$')
const original=new RegExp('^('+uuid+')/[a-zA-Z0-9_-]+/(original|raw)/'+uuid+'[.]bin$')
const sha=/^[a-f0-9]{64}$/
const tag=/^"[a-fA-F0-9]{32}"$/

function allowed(c:Candidate){
  if(!c.bucket || c.bucket!==process.env.R2_BUCKET_NAME || !sha.test(c.sha) || !sha.test(c.old_sha) ||
    ![c.bytes,c.old_bytes].every(n=>Number.isSafeInteger(n)&&n>0&&n<=1073741824))return false
  if(c.kind==='preview'){
    const a=preview.exec(c.victim),b=preview.exec(c.replacement)
    return !!a && !!b && a[1]===b[1] && a[2]===b[2] && a[3]!==b[3] && a[4]===b[4] && a[5]!==b[5]
  }
  const a=stage.exec(c.victim),b=original.exec(c.replacement)
  return c.kind==='stage' && !!a && !!b && a[1]===b[1] && a[2]===c.ticket &&
    a[3]!=='.' && a[3]!=='..' && c.sha===c.old_sha && c.bytes===c.old_bytes
}

async function head(store:S3Client,Bucket:string,Key:string,abortSignal:AbortSignal){
  try{
    return await store.send(new HeadObjectCommand({Bucket,Key,ChecksumMode:'ENABLED'}),{abortSignal})
  }catch(e){
    const err=e as {name:string;$metadata?:{httpStatusCode?:number}}
    if(err.$metadata?.httpStatusCode===404 && ['NotFound','NoSuchKey'].includes(err.name))return null
    throw e
  }
}

/** Manual one-shot only. No raw keys in arguments, reports, or errors. */
export async function collectMedia(args:string[],shutdown:AbortSignal){
  const flags=new Set(args)
  const limitArg=args.find(x=>/^--limit=[1-5]$/.test(x))
  if(flags.size!==args.length || !flags.has('--gc') || args.some(x=>x!=='--gc'&&x!=='--apply'&&x!==limitArg))
    throw Error('Invalid collection arguments')
  const apply=flags.has('--apply')
  if(apply && process.env.SNAPFLARE_MEDIA_GC!=='apply')throw Error('Collection disabled')
  const db=mediaDBClient()
  const disconnected=new AbortController()
  db.on('error',()=>disconnected.abort())
  const signal=AbortSignal.any([shutdown,disconnected.signal,AbortSignal.timeout(45000)])
  const summary={mode:apply?'apply':'dry-run',preview:0,stage:0,removed:0,reconciled:0,held:0}
  let store:S3Client|undefined
  try{
    await db.connect()
    if(apply && !(await db.query('select pg_try_advisory_lock(734992145::bigint) as ok')).rows[0].ok)
      throw Error('Worker busy')
    const {rows}=await db.query('select snapflare_gc.plan($1) as item',[Number(limitArg?.slice(8)??1)])
    for(const {item:c} of rows as {item:Candidate}[]){
      if(!allowed(c)){summary.held++;continue}
      summary[c.kind]++
      if(!apply)continue
      const account=process.env.R2_ACCOUNT_ID
      if(!account || !/^[0-9a-f]{32}$/.test(account) || !process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY)
        throw Error('Missing private storage configuration')
      store??=new S3Client({region:'auto',forcePathStyle:true,maxAttempts:1,endpoint:'https://'+account+'.r2.cloudflarestorage.com',
        credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY}})
      const abortSignal=AbortSignal.any([signal,AbortSignal.timeout(8000)])
      const current=await head(store,c.bucket,c.replacement,abortSignal)
      // No downloading, no weaker verification if the provider lacks SHA support.
      if(current?.ContentLength!==c.bytes || current.ChecksumSHA256!==Buffer.from(c.sha,'hex').toString('base64')){
        summary.held++;continue
      }
      const old=await head(store,c.bucket,c.victim,abortSignal)
      const etag=old?.ETag??c.etag
      if(!etag || !tag.test(etag) || (c.etag && etag!==c.etag) || (old && (
        old.ETag!==etag || old.ContentLength!==c.old_bytes || !old.LastModified ||
        !(Date.now()-old.LastModified.getTime()>=(c.kind==='stage'?86400000:3600000)) ||
        (c.kind==='preview' && old.ContentType!=='image/jpeg') ||
        (old.ChecksumSHA256!==Buffer.from(c.old_sha,'hex').toString('base64') &&
          !(c.kind==='stage' && !old.ChecksumSHA256 && current.ETag===etag))
      ))){summary.held++;continue}
      abortSignal.throwIfAborted()
      // Autocommit before DELETE: a crash cannot roll back the anti-reference fence.
      if(!(await db.query('select snapflare_gc.seal($1,$2) as ok',[c,etag])).rows[0].ok){
        summary.held++;continue
      }
      abortSignal.throwIfAborted()
      if(old){
        await store.send(new DeleteObjectCommand({Bucket:c.bucket,Key:c.victim,IfMatch:etag}),{abortSignal})
        if(await head(store,c.bucket,c.victim,abortSignal))throw Error('Unconfirmed conditional deletion')
        summary.removed++
      }else summary.reconciled++
      await db.query('select snapflare_gc.ack($1,$2)',[c.victim,etag])
    }
    return summary
  }finally{store?.destroy();await db.end()}
}
