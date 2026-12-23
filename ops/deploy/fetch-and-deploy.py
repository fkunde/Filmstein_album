#!/usr/bin/python3
import hashlib, http.client, io, json, os, pathlib, posixpath, re, shutil, ssl, stat, subprocess, sys, tarfile, tempfile, time, urllib.error, urllib.parse, urllib.request, zipfile
P=pathlib.Path
BASE=P('/opt/filmstein_album')
STATE=P('/var/lib/snapflare-deploy')
TOKEN=P('/etc/snapflare-deploy/github-actions.token')
API='https://api.github.com/repos/fkunde/Filmstein_album'
SITE='snapflare.filmstein.com'
ORIGIN='http://127.0.0.1:3000'
SERVICE='filmstein-album.service'
GIT_URL='git@github-filmstein-album:fkunde/Filmstein_album.git'
SHA=re.compile(r'[a-f0-9]{40}\Z')
HASH=re.compile(r'[a-f0-9]{64}\Z')
FLAG=P('/run/filmstein-snapflare-maintenance')
LOCK_ATTR='package-lock.json'
class Wait(Exception): pass
class Invalid(Exception): pass
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
def log(msg): print(time.strftime('[%Y-%m-%dT%H:%M:%S%z]'),msg,flush=True)
def cmd(*args,timeout=45,env=None):
    return subprocess.check_output(args,timeout=timeout,env=env,stderr=subprocess.DEVNULL,text=True).strip()
def request(req,limit,opener=None):
    with (opener or urllib.request.build_opener()).open(req,timeout=20) as r:
        out=r.read(limit+1)
        if len(out)>limit: raise Invalid('response exceeds size limit')
        return out
def token():
    st=TOKEN.stat()
    if not stat.S_ISREG(st.st_mode) or st.st_uid!=0 or st.st_mode & 0o077: raise Invalid('unsafe credential file mode')
    t=TOKEN.read_text().strip()
    if not re.fullmatch(r'github_pat_[A-Za-z0-9_]+',t): raise Invalid('invalid fine-grained credential format')
    return t
def gh(path, secret):
    return urllib.request.Request(API+path,headers={'Accept':'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','Authorization':'Bearer '+secret,'User-Agent':'Snapflare-deploy'})
def getjson(path, secret): return json.loads(request(gh(path,secret),2_000_000))
def sha(b): return hashlib.sha256(b).hexdigest()
def find_artifact(head,t):
    j=getjson('/actions/workflows/456068367/runs?branch=main&event=push&head_sha='+head+'&per_page=10',t)
    runs=[r for r in j['workflow_runs'] if r['head_sha']==head and r['head_branch']=='main' and r['event']=='push' and r.get('head_repository',{}).get('full_name','').lower()=='fkunde/filmstein_album' and r['workflow_id']==456068367]
    if not runs: raise Wait('waiting for main push build')
    r=max(runs,key=lambda v:v['id'])
    if r['status']!='completed': raise Wait('GitHub build still running')
    if r['conclusion']!='success': raise Wait('GitHub build did not pass; no deploy')
    items=getjson('/actions/runs/'+str(int(r['id']))+'/artifacts?per_page=20',t)['artifacts']
    items=[x for x in items if x['name']=='snapflare-linux-'+head and not x['expired']]
    if len(items)!=1: raise Wait('one current build artifact required')
    a=items[0]
    if not 0<a['size_in_bytes']<60_000_000 or not re.fullmatch(r'sha256:[a-f0-9]{64}',a.get('digest') or ''): raise Invalid('invalid GitHub artifact metadata')
    return r['id'],a
def download(a,t):
    try:
        NoRedirect().http_error_302
        request(gh('/actions/artifacts/'+str(int(a['id']))+'/zip',t),1024,urllib.request.build_opener(NoRedirect()))
        raise Invalid('GitHub artifact did not redirect')
    except urllib.error.HTTPError as e:
        if e.code!=302: raise
        url=e.headers.get('Location','')
        e.close()
    u=urllib.parse.urlsplit(url)
    h=u.hostname or ''
    if u.scheme!='https' or u.username or u.password or u.port not in (443,None) or not (h.endswith('.blob.core.windows.net') or h.endswith('.actions.githubusercontent.com') or h.endswith('.githubusercontent.com')): raise Invalid('unexpected GitHub artifact CDN')
    data=request(urllib.request.Request(url,headers={'User-Agent':'Snapflare-deploy'}),60_000_000,urllib.request.build_opener(NoRedirect()))
    if 'sha256:'+sha(data)!=a['digest']: raise Invalid('GitHub ZIP digest mismatch')
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names=z.namelist()
        if sorted(names)!=['manifest.json','release.tar.gz','release.tar.gz.sha256']: raise Invalid('unexpected ZIP entries')
        if any(z.getinfo(n).file_size>(60_000_000 if n=='release.tar.gz' else 2048) for n in names): raise Invalid('oversized ZIP entry')
        return json.loads(z.read('manifest.json')),z.read('release.tar.gz'),z.read('release.tar.gz.sha256').decode('ascii').split()[0]
def extract(tar,dest,schema=1):
    dirs=set(); files=set(); links=[]; size=0; count=0
    with tarfile.open(fileobj=io.BytesIO(tar),mode='r:gz') as f:
        for i in f:
            count+=1; size+=i.size
            path=i.name.rstrip('/')
            parts=path.split('/')
            if count>30000 or size>650_000_000 or parts[0]!='.next' or any(a in {'','.','..'} or a.startswith('.env') for a in parts) or path in dirs or path in files: raise Invalid('unsafe tar member')
            if schema==1 and path.endswith('.node'): raise Invalid('native module in legacy artifact')
            if schema==2:
                allowed = path in {'.next/BUILD_ID','.next/standalone/server.js','.next/standalone/package.json','.next/standalone/package-lock.json'} or path.startswith(('.next/standalone/.next/','.next/standalone/node_modules/','.next/standalone/public/')) or path in {'.next/standalone/.next','.next/standalone/node_modules','.next/standalone/public'}
                if not allowed: raise Invalid('unexpected standalone artifact path')
                if path.endswith('.node') and path!='.next/standalone/node_modules/@img/sharp-linux-x64/lib/sharp-linux-x64.node': raise Invalid('unexpected native runtime module')
            p=dest/path
            if i.isdir():
                p.mkdir(parents=True,exist_ok=True)
                dirs.add(path)
            elif i.isfile() and i.size<=96_000_000:
                p.parent.mkdir(parents=True,exist_ok=True)
                with f.extractfile(i) as s, p.open('xb') as o: shutil.copyfileobj(s,o)
                files.add(path)
            elif i.issym() and not i.linkname.startswith('/'):
                prefix='.next/node_modules/' if schema==1 else '.next/standalone/.next/node_modules/'
                targetprefix='node_modules/' if schema==1 else '.next/standalone/node_modules/'
                if not path.startswith(prefix): raise Invalid('unexpected symbolic link')
                rel=posixpath.normpath(posixpath.join(posixpath.dirname(path),i.linkname))
                if not re.fullmatch(re.escape(targetprefix)+r'(?:@[A-Za-z0-9._-]+/)?[A-Za-z0-9][A-Za-z0-9._-]*',rel): raise Invalid('unsafe dependency link')
                links.append((p,i.linkname))
                files.add(path)
            else: raise Invalid('unexpected tar member type')
    for p,target in links:
        p.parent.mkdir(parents=True,exist_ok=True)
        p.symlink_to(target)
        if schema==2 and not p.exists(): raise Invalid('standalone dependency target missing')
    if not (dest/'.next/BUILD_ID').is_file(): raise Invalid('Next build marker missing')
def validate_manifest(head,old,m,tar,h):
    schema=m.get('schema')
    if schema not in (1,2) or m.get('sourceSha')!=head or m.get('nodeVersion')!=cmd('/usr/bin/node','--version') or m.get('artifactSha256')!=h or not HASH.fullmatch(h) or sha(tar)!=h or not HASH.fullmatch(m.get('packageLockSha256') or ''): raise Invalid('artifact provenance or digest mismatch')
    if schema==1 and sha((old/LOCK_ATTR).read_bytes())!=m.get('packageLockSha256'): raise Wait('dependency lock changed: prepare compatible runtime dependencies first')
    if schema==2 and (m.get('runtime')!='standalone-v1' or m.get('platform')!='linux-x64'): raise Invalid('unsupported standalone manifest')
def health(base,public=False):
    key=['-H','Host: '+SITE] if not public else ['-H','Cache-Control: no-cache']
    query='?deploy_probe='+str(time.time_ns())
    login=cmd('curl','-q','--noproxy','*','-fsS','--max-time','5','-o','/dev/null','-w','%{http_code}',*key,base+'/login'+query,timeout=7)
    if login!='200': raise RuntimeError('login unavailable')
    obj=json.loads(cmd('curl','-q','--noproxy','*','-fsS','--max-time','5',*key,base+'/api/auth/register'+query,timeout=7))
    data=obj.get('data',{})
    if obj.get('success') is not True or data.get('published') is not True or not data.get('termsVersion') or not data.get('privacyVersion'): raise RuntimeError('registration metadata unavailable')
    return tuple(data.get(k) for k in ('termsVersion','privacyVersion','legacyRegistrationAllowed'))
def try_health(base,expected,limit,public=False):
    for _ in range(limit):
        try:
            if health(base,public)==expected: return
        except (RuntimeError, ValueError, subprocess.SubprocessError): pass
        time.sleep(1)
    raise RuntimeError('health checks failed')
def git_env():
    return dict(os.environ,GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=8',GIT_TERMINAL_PROMPT='0')
def latest():
    head=cmd('git','ls-remote',GIT_URL,'refs/heads/main',timeout=18,env=git_env()).split()[0]
    if not SHA.fullmatch(head): raise Invalid('invalid main SHA')
    return head
def source(head,dest):
    repo=STATE/'source.git'
    if not repo.is_dir(): cmd('git','init','--bare',str(repo))
    cmd('git','--git-dir='+str(repo),'fetch','--no-tags','--depth=1',GIT_URL,'refs/heads/main',timeout=65,env=git_env())
    if cmd('git','--git-dir='+str(repo),'rev-parse','FETCH_HEAD')!=head: raise Wait('main moved while preparing')
    tree=cmd('git','--git-dir='+str(repo),'ls-tree','-r',head)
    if any(v.startswith(('120000 ','160000 ')) for v in tree.splitlines()): raise Invalid('tracked symlinks/submodules need review')
    with tempfile.TemporaryFile() as f:
        subprocess.run(['git','--git-dir='+str(repo),'archive',head],stdout=f,stderr=subprocess.DEVNULL,check=True,timeout=30)
        f.seek(0)
        subprocess.run(['tar','-x','--no-same-owner','--no-same-permissions','-C',str(dest)],stdin=f,stderr=subprocess.DEVNULL,check=True,timeout=30)
    if os.path.lexists(dest/'.next') or os.path.lexists(dest/'node_modules') or os.path.lexists(dest/'storage') or any(dest.glob('.env*')) and any(p.name!='.env.example' for p in dest.glob('.env*')): raise Invalid('unexpected runtime files in source')
def isolate_media(staged):
    # Still private to the deployer. Never execute candidate code as root.
    package=staged/'.next/standalone'
    worker=package/'.next/media-worker.cjs'
    if not worker.is_file() or worker.is_symlink(): raise Invalid('missing media worker')
    target=staged/'.media-runtime'
    target.mkdir(mode=0o700)
    shutil.copyfile(worker,target/'media-worker.cjs')
    # The schema 2 extractor rejects links in this subtree. Never copy
    # standalone storage/scripts, web environment, sources or Next server.
    shutil.copytree(package/'node_modules',target/'node_modules',symlinks=True)
    for path in target.rglob('*'):
        if path.is_symlink(): raise Invalid('unexpected media runtime link')
        path.chmod(0o750 if path.is_dir() else 0o640)
    return target

def media_permissions(staged):
    target=isolate_media(staged)
    web=[str(p) for p in staged.iterdir() if p!=target]
    cmd('chown','-hR','root:snapflare-media',str(target))
    target.chmod(0o750)
    cmd('chown','-hR','filmstein:filmstein',*web)
    cmd('chown','root:filmstein',str(staged))
    staged.chmod(0o750)
    cmd('setfacl','-m','u:snapflare-media:--x',str(staged))
    # No secrets and no access to the parent web environment.
    run=['runuser','-u','snapflare-media','--']
    cmd(*run,'test','!','-r',str(staged/'.env.production'))
    output=cmd(*run,'env','-i','PATH=/usr/bin:/bin','SNAPFLARE_MEDIA_WORKER=paused',
               '/usr/bin/node',str(target/'media-worker.cjs'),'--once',timeout=15)
    if output!='media worker: paused': raise Invalid('isolated media worker unavailable')

def switch(path):
    link=BASE/'.current-actions-tmp'
    link.unlink(missing_ok=True)
    link.symlink_to(path)
    link.replace(BASE/'current')
def main(stage_only=False):
    if not TOKEN.is_file(): raise Wait('awaiting repository Actions read credential')
    t=token()
    head=latest()
    old=(BASE/'current').resolve(strict=True)
    if (old/'REVISION').read_text().strip()==head: raise Wait('already serving '+head[:7])
    if (STATE/('failed-'+head)).exists(): raise Wait('failed candidate suppressed '+head[:7])
    if shutil.disk_usage(BASE).free<850_000_000: raise Wait('insufficient disk space')
    if stage_only:
        avail=int(next(i.split()[1] for i in P('/proc/meminfo').read_text().splitlines() if i.startswith('MemAvailable:')))
        if avail<170000: raise Wait('insufficient memory for staging checks')
    run,a=find_artifact(head,t)
    if stage_only:
        m,tar,h=download(a,t)
        validate_manifest(head,old,m,tar,h)
        log('credential and artifact digest verified; no service changed: '+head[:7])
        return
    media=(STATE/'require-media-worker').is_file()
    if media and cmd('systemctl','is-enabled','snapflare-media.service')!='enabled':
        raise Wait('media service is not enabled')
    expected=health(ORIGIN)
    if expected!=health('https://'+SITE,True): raise Wait('public and origin health differ before deployment')
    config=P('/etc/nginx/sites-available/filmstein-album')
    if not config.is_file() or str(FLAG) not in config.read_text() or not P('/var/www/snapflare-maintenance/index.html').is_file(): raise Wait('maintenance page not enabled; no service changed')
    if latest()!=head: raise Wait('main moved before maintenance')
    if FLAG.exists(): raise Wait('site already in maintenance')
    staged=None; keep=False; stopped=False
    FLAG.touch(exist_ok=False)
    try:
        # Probe the configured static page; do not interrupt the app unless it is reachable.
        code=cmd('curl','-q','--noproxy','*','--max-time','5','-sS','-o','/dev/null','-w','%{http_code}','https://'+SITE+'/?maintenance_probe='+str(time.time_ns()),timeout=7)
        if code!='503': raise RuntimeError('maintenance page check failed')
        log('maintenance visible; stopping only '+SERVICE)
        stopped=True
        cmd('systemctl','stop',SERVICE,timeout=25)
        avail=int(next(i.split()[1] for i in P('/proc/meminfo').read_text().splitlines() if i.startswith('MemAvailable:')))
        log('available after stopping Snapflare: '+str(avail)+' KiB')
        if avail<170000: raise RuntimeError('insufficient memory after stopping Snapflare')
        m,tar,h=download(a,t); del t
        validate_manifest(head,old,m,tar,h)
        staged=P(tempfile.mkdtemp(prefix='.actions-',dir=BASE/'releases'))
        source(head,staged)
        if sha((staged/LOCK_ATTR).read_bytes())!=m['packageLockSha256']: raise Invalid('source lock does not match artifact')
        extract(tar,staged,m['schema'])
        del tar
        (staged/'storage').symlink_to((old/'storage').resolve(strict=True))
        if m['schema']==1:
            (staged/'node_modules').symlink_to((old/'node_modules').resolve(strict=True))
        else:
            standalone=staged/'.next/standalone'
            if not (standalone/'server.js').is_file() or not (standalone/'node_modules').is_dir() or not (staged/'scripts/serve-release.cjs').is_file(): raise Invalid('standalone runtime incomplete')
            if sha((standalone/'package-lock.json').read_bytes())!=m['packageLockSha256']: raise Invalid('bundled lock does not match manifest')
            (standalone/'storage').symlink_to('../../storage')
            (standalone/'scripts').symlink_to('../../scripts')
        shutil.copyfile(P('/etc/filmstein_album/filmstein.env'),staged/'.env.production')
        os.chmod(staged/'.env.production',0o640)
        (staged/'REVISION').write_text(head+'\n')
        (staged/'RELEASE_MANIFEST').write_text(json.dumps({**m,'actions_run':run,'artifact_id':a['id']})+'\n')
        if media:
            if m['schema']!=2: raise Invalid('media requires standalone runtime')
            media_permissions(staged)
        else:
            if (staged/'.next/standalone/.next/media-worker.cjs').exists():
                raise Invalid('media artifact without operator provisioning')
            subprocess.run(['chown','-hR','filmstein:filmstein',str(staged)],check=True,timeout=30)
            staged.chmod(0o750)
        if latest()!=head: raise Wait('main moved before switch')
        switch(staged)
        cmd('systemctl','start',SERVICE,timeout=25)
        try_health(ORIGIN,expected,7)
        if media and cmd('systemctl','is-active','snapflare-media.service')!='active':
            raise Invalid('media consumer failed to start')
        FLAG.unlink()
        try_health('https://'+SITE,expected,3,True)
        keep=True
        log('deployed '+head+' from GitHub Actions run '+str(run)+'; origin and public login / registration passed')
    except BaseException as e:
        if stopped:
            FLAG.touch(exist_ok=True)
            if not isinstance(e,Wait) or 'main moved' not in str(e):
                (STATE/('failed-'+head)).touch()
            switch(old)
            try:
                cmd('systemctl','restart',SERVICE,timeout=25)
                try_health(ORIGIN,expected,8)
                if (old/'.media-runtime/media-worker.cjs').is_file() and cmd('systemctl','is-active','snapflare-media.service')!='active':
                    raise Invalid('previous media consumer unavailable')
                FLAG.unlink(missing_ok=True)
                try_health('https://'+SITE,expected,3,True)
                log('restored old version after '+type(e).__name__+'; candidate '+head[:7])
            except Exception:
                if not FLAG.exists():
                    try: health(ORIGIN)
                    except Exception: FLAG.touch(exist_ok=True)
                raise RuntimeError('rollback probe failed; operator attention needed')
        else:
            FLAG.unlink(missing_ok=True)
        if type(e) is RuntimeError:
            log(str(e))
        raise
    finally:
        if staged is not None and not keep and staged.resolve()!=(BASE/'current').resolve(): shutil.rmtree(staged)
if __name__=='__main__':
    try:
        main(sys.argv[1:]==['--stage-only'])
    except Wait as e: log('skip: '+str(e))
    except urllib.error.HTTPError as e:
        log('GitHub or health check returned HTTP '+str(e.code)+'; no credential printed')
        sys.exit(1)
    except Invalid as e:
        log('refused: '+str(e)); sys.exit(1)
    except Exception as e:
        log('deployment stopped: '+type(e).__name__); sys.exit(1)
