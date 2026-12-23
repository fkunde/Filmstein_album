import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {createServer} from 'node:http'
import {mkdtemp, rmdir, unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {jwtVerify} from 'jose'

test('private bridge signs scoped legacy claims only for session insert; normal client cannot spoof them',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'snapflare-scoped-test-'));const socket=join(dir,'pg.sock')
 const secret='fictional-test-only-secret-0123456789-abcdefgh'
 const seen:Array<Record<string,unknown>>=[]
 const server=createServer(async(req,res)=>{
  const auth=req.headers.authorization || '';const {payload}=await jwtVerify(auth.replace(/^Bearer /,''),new TextEncoder().encode(secret))
  seen.push(payload as Record<string,unknown>);req.resume();res.writeHead(201,{'content-type':'application/json'});res.end(JSON.stringify({id:'fixture'}))
 })
 await new Promise<void>(resolve=>server.listen(socket,resolve))
 Object.assign(process.env,{SNAPFLARE_DATABASE_MODE:'postgres',SNAPFLARE_POSTGREST_SOCKET:socket,SNAPFLARE_BLINK_DB_SOCKET_DIR:'/tmp',SNAPFLARE_ACTION_DB_SOCKET_DIR:'/tmp',SNAPFLARE_POSTGREST_JWT_SECRET:secret})
 delete process.env.SUPABASE_SERVICE_ROLE_KEY
 try {
  const {supabase,createScopedLegacyClaimClient,createScopedCanonicalIntakeClient}=await import('../src/lib/supabase/server.ts')
  const scope={projectId:'project-fixture',checksum:'hash-fixture',photoId:'photo-fixture'}
  const scoped=createScopedLegacyClaimClient(scope)
  const a=await scoped.from('upload_sessions').insert([{id:'fixture'}]).select('id').single();assert.equal(a.error,null)
  assert.deepEqual(seen[0].sf_legacy_claim,{project_id:scope.projectId,checksum:scope.checksum,photo_id:scope.photoId})
  const b=await supabase.from('upload_sessions').insert([{id:'fixture'}]).select('id').single();assert.equal(b.error,null);assert.equal(seen[1].sf_legacy_claim,undefined)
  const blocked=await scoped.from('photos').select('id');assert.ok(blocked.error);assert.equal(seen.length,2)
  const overwrite=createScopedLegacyClaimClient({...scope,directOverwrite:true})
  const c=await overwrite.from('upload_sessions').insert([{id:'fixture'}]).select('id').single()
  assert.equal(c.error,null);assert.equal(seen[2].sf_legacy_claim,undefined)
  assert.deepEqual(seen[2].sf_direct_overwrite,seen[0].sf_legacy_claim)
  const canonicalScope={projectId:'project-fixture',sessionId:'session-fixture',actorId:'actor-fixture'}
  const canonical=createScopedCanonicalIntakeClient(canonicalScope)
  const bound=await canonical.rpc('snapflare_prepare_canonical_original',{sid:canonicalScope.sessionId,pid:canonicalScope.projectId,actor:canonicalScope.actorId})
  assert.equal(bound.error,null)
  assert.deepEqual(seen[3].sf_canonical_intake,{project_id:canonicalScope.projectId,session_id:canonicalScope.sessionId,actor_id:canonicalScope.actorId})
  const blockedCanonical=await canonical.from('upload_sessions').insert([{id:'fixture'}]);assert.ok(blockedCanonical.error)
  assert.equal(seen.length,4)
  const normal=await supabase.rpc('snapflare_prepare_canonical_original',{sid:'fixture',pid:'fixture',actor:'fixture'});assert.equal(normal.error,null);assert.equal(seen[4].sf_canonical_intake,undefined)
 } finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));await unlink(socket).catch(()=>{});await rmdir(dir)}
})
