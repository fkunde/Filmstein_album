import hashlib, importlib.util, io, json, pathlib, tarfile, tempfile, unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('deployer',pathlib.Path(__file__).parents[2]/'ops/deploy/fetch-and-deploy.py')
d=importlib.util.module_from_spec(spec);spec.loader.exec_module(d)

def sha(x): return hashlib.sha256(x).hexdigest()
def pack(members):
 out=io.BytesIO()
 with tarfile.open(fileobj=out,mode='w:gz') as t:
  for name,kind,value in members:
   x=tarfile.TarInfo(name)
   if kind=='file':
    value=value if isinstance(value,bytes) else value.encode();x.size=len(value);t.addfile(x,io.BytesIO(value))
   elif kind=='dir':x.type=tarfile.DIRTYPE;t.addfile(x)
   else:x.type=tarfile.SYMTYPE;x.linkname=value;t.addfile(x)
 return out.getvalue()

def standalone(lock=b'new lock'):
 return pack([('.next/BUILD_ID','file','build'),('.next/standalone/server.js','file','// fixture'),('.next/standalone/package.json','file','{}'),('.next/standalone/package-lock.json','file',lock),('.next/standalone/node_modules','dir',''),('.next/standalone/node_modules/pg/package.json','file','{}'),('.next/standalone/.next/BUILD_ID','file','build'),('.next/standalone/.next/node_modules/pg-abc','link','../../node_modules/pg'),('.next/standalone/public','dir','')])

class ReleaseArtifactTests(unittest.TestCase):
 def setUp(self):
  self.t=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.t.name);self.old=self.root/'old';self.old.mkdir();(self.old/'package-lock.json').write_bytes(b'old lock');self.cmd=d.cmd;d.cmd=lambda *a,**k:'v20.20.2'
 def tearDown(self):d.cmd=self.cmd;self.t.cleanup()
 def manifest(self,schema,blob,lock):
  m={'schema':schema,'sourceSha':'a'*40,'nodeVersion':'v20.20.2','artifactSha256':sha(blob),'packageLockSha256':sha(lock)}
  if schema==2:m.update(runtime='standalone-v1',platform='linux-x64')
  return m
 def test_legacy_requires_same_lock(self):
  blob=pack([('.next/BUILD_ID','file','build')]);m=self.manifest(1,blob,b'old lock');d.validate_manifest('a'*40,self.old,m,blob,sha(blob));d.extract(blob,self.root/'oldextract',1)
  m['packageLockSha256']=sha(b'changed')
  with self.assertRaises(d.Wait):d.validate_manifest('a'*40,self.old,m,blob,sha(blob))
 def test_standalone_accepts_new_lock_with_digest_and_safe_link(self):
  blob=standalone();m=self.manifest(2,blob,b'new lock');d.validate_manifest('a'*40,self.old,m,blob,sha(blob));dst=self.root/'new';d.extract(blob,dst,2);self.assertEqual((dst/'.next/standalone/package-lock.json').read_bytes(),b'new lock');self.assertTrue((dst/'.next/standalone/.next/node_modules/pg-abc').is_symlink())
 def test_bad_digest_rejected(self):
  blob=standalone();m=self.manifest(2,blob,b'new lock')
  with self.assertRaises(d.Invalid):d.validate_manifest('a'*40,self.old,m,blob,'0'*64)
 def test_traversal_absolute_link_native_and_env_rejected(self):
  bad=[('.next/../bad','file','x'),('.next/standalone/.next/node_modules/x','link','/etc/passwd'),('.next/standalone/node_modules/other/bad.node','file','x'),('.next/standalone/.env.local','file','x')]
  for row in bad:
   with self.subTest(row=row[0]):
    with self.assertRaises(d.Invalid):d.extract(pack([('.next/BUILD_ID','file','build'),row]),self.root/('bad'+str(bad.index(row))),2)
 def test_unknown_platform_rejected(self):
  blob=standalone();m=self.manifest(2,blob,b'new lock');m['platform']='darwin-arm64'
  with self.assertRaises(d.Invalid):d.validate_manifest('a'*40,self.old,m,blob,sha(blob))
if __name__=='__main__':unittest.main()

class DeploymentSimulationTests(unittest.TestCase):
 def setUp(self):
  self.t=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.t.name);self.base=self.root/'app';self.base.mkdir();(self.base/'releases').mkdir();self.old=self.base/'releases/old';self.old.mkdir();(self.old/'REVISION').write_text('b'*40);(self.old/'package-lock.json').write_bytes(b'old lock');(self.old/'node_modules').mkdir();(self.old/'storage').mkdir();(self.old/'.env.production').write_text('BACKEND=legacy\n');(self.base/'current').symlink_to(self.old)
  self.state=self.root/'state';self.state.mkdir();self.token=self.root/'token';self.token.write_text('fictional');self.flag=self.root/'maintenance';self.nginx=self.root/'nginx';self.nginx.write_text(str(self.flag));self.static=self.root/'page';self.static.write_text('maintenance');self.canonical=self.root/'canonical';self.canonical.write_text('BACKEND=postgres\n');self.meminfo=self.root/'meminfo';self.meminfo.write_text('MemAvailable: 999999 kB\n');self.events=[];self.fail=False;self.calls=0
  self.run_patch=patch.object(d.subprocess,'run',return_value=None);self.run_patch.start()
  self.saved={name:getattr(d,name) for name in ('BASE','STATE','TOKEN','FLAG','P','cmd','latest','token','find_artifact','download','health','try_health','source')}
  d.BASE=self.base;d.STATE=self.state;d.TOKEN=self.token;d.FLAG=self.flag
  original_path=pathlib.Path
  def redirect(x):
   return {'/etc/nginx/sites-available/filmstein-album':self.nginx,'/var/www/snapflare-maintenance/index.html':self.static,'/etc/filmstein_album/filmstein.env':self.canonical,'/proc/meminfo':self.meminfo}.get(str(x),original_path(x))
  d.P=redirect;d.latest=lambda:'a'*40;d.token=lambda:'fictional';d.find_artifact=lambda head,t:(123,{'id':456})
  blob=standalone();self.manifest={'schema':2,'runtime':'standalone-v1','platform':'linux-x64','sourceSha':'a'*40,'nodeVersion':'v20.20.2','artifactSha256':sha(blob),'packageLockSha256':sha(b'new lock')};d.download=lambda a,t:(self.manifest,blob,sha(blob))
  def cmd(*a,**kw):
   if a[0]=='/usr/bin/node':return 'v20.20.2'
   if a[0]=='curl':return '503'
   if a[0]=='systemctl':self.events.append(a[1]);return ''
   raise AssertionError('unexpected command')
  d.cmd=cmd;d.health=lambda *a,**k:('terms','privacy',False)
  def try_health(*a,**k):
   self.calls+=1
   if self.fail and self.calls==1:raise RuntimeError('injected health failure')
   return None
  d.try_health=try_health
  def source(head,staged):
   (staged/'package-lock.json').write_bytes(b'new lock');(staged/'scripts').mkdir();(staged/'scripts/serve-release.cjs').write_text('// fixture')
  d.source=source
 def tearDown(self):
  for n,v in self.saved.items():setattr(d,n,v)
  self.run_patch.stop();self.t.cleanup()
 def test_full_publish_simulation_uses_canonical_and_owned_runtime(self):
  d.main();new=(self.base/'current').resolve();self.assertNotEqual(new,self.old);self.assertEqual((new/'.env.production').read_text(),self.canonical.read_text());self.assertTrue((new/'.next/standalone/storage').is_symlink());self.assertTrue((new/'.next/standalone/scripts').is_symlink());self.assertFalse((new/'node_modules').exists());self.assertFalse(self.flag.exists());self.assertEqual(self.events,['stop','start'])
 def test_health_failure_restores_old_release_and_exits_maintenance(self):
  self.fail=True
  with self.assertRaises(RuntimeError):d.main()
  self.assertEqual((self.base/'current').resolve(),self.old);self.assertEqual((self.old/'.env.production').read_text(),'BACKEND=legacy\n');self.assertFalse(self.flag.exists());self.assertEqual(self.events,['stop','start','restart'])
 def test_media_gate_rejects_missing_worker_and_restores_release(self):
  (self.state/'require-media-worker').touch()
  previous=d.cmd
  d.cmd=lambda *a,**kw: 'enabled' if a[:2]==('systemctl','is-enabled') else previous(*a,**kw)
  with self.assertRaisesRegex(d.Invalid,'missing media worker'):d.main()
  self.assertEqual((self.base/'current').resolve(),self.old.resolve())
  self.assertFalse(self.flag.exists())
  self.assertEqual(self.events,['stop','restart'])

 def test_media_runtime_only_has_worker_and_traced_modules(self):
  stage=self.root/'synthetic'
  d.extract(standalone(),stage,2)
  (stage/'.env.production').write_text('FAKE=example')
  (stage/'.next/standalone/.next/media-worker.cjs').write_text('test')
  runtime=d.isolate_media(stage)
  self.assertEqual(sorted(p.name for p in runtime.iterdir()),['media-worker.cjs','node_modules'])
  self.assertEqual((runtime/'media-worker.cjs').read_text(),'test')
  self.assertTrue((runtime/'node_modules/pg/package.json').is_file())
  self.assertFalse((runtime/'.env.production').exists())

 def test_media_opt_in_requires_consumer_health_before_leaving_maintenance(self):
  (self.state/'require-media-worker').touch()
  previous=d.cmd
  def cmd(*a,**kw):
   if a[:2]==('systemctl','is-enabled'):return 'enabled'
   if a[:2]==('systemctl','is-active'):return 'inactive'
   return previous(*a,**kw)
  d.cmd=cmd
  with patch.object(d,'media_permissions') as prepare:
   with self.assertRaisesRegex(d.Invalid,'consumer failed'):d.main()
   prepare.assert_called_once()
  self.assertEqual((self.base/'current').resolve(),self.old.resolve())
  self.assertFalse(self.flag.exists())
  self.assertEqual(self.events,['stop','start','restart'])
