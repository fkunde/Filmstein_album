"""Snapflare project worker. Local originals or signed R2 display files, in memory only."""
import getpass
import json
import re
import sys
import time
from urllib import request, error, parse
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
import hashlib
from pathlib import Path
from detect import analyze, make_model

class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

def origin(value):
    url = parse.urlsplit(value.strip())
    if (url.scheme != 'https' or not url.hostname or url.username is not None
            or url.query or url.fragment or url.path not in ('','/')):
        raise ValueError('请填写相册的 HTTPS 域名')
    return 'https://' + url.netloc

class Server:
    def __init__(self, base, key):
        self.endpoint = origin(base) + '/api/ai/blink'
        if not re.fullmatch('sfblink_[0-9a-f]{64}', key):
            raise ValueError('配对密钥格式不正确')
        self.key = key
        self.http = request.build_opener(NoRedirect)
        self.http.addheaders = [('User-Agent', 'Snapflare-Blink/1.0 (+https://snapflare.filmstein.com)')]

    def call(self, action, **data):
        req = request.Request(self.endpoint, json.dumps(dict(action=action, **data)).encode(),
                              {'Authorization':'Bearer '+self.key, 'Content-Type':'application/json'})
        with self.http.open(req, timeout=30) as resp:
            return json.loads(resp.read(65536))

    def download(self, url):
        u = parse.urlsplit(url or '')
        if (u.scheme != 'https' or not u.hostname or not u.hostname.endswith('.r2.cloudflarestorage.com')
                or u.username is not None or u.port not in (None,443)):
            raise ValueError('无法验证 R2 下载地址')
        limit = 100 * 1024 * 1024
        with self.http.open(url, timeout=45) as resp:
            blob = resp.read(limit+1)
        if len(blob)>limit:
            raise ValueError('展示图超过 100 MB')
        return blob


MAX_FILE = 100 * 1024 * 1024
WINDOW = 4

class LocalPhotos:
    """Only paths enumerated under the chosen source. No remote paths or symlinks."""
    def __init__(self, folder=None):
        self.root = Path(folder).expanduser().resolve(strict=True) if folder else None
        if self.root and not self.root.is_dir():
            raise ValueError('请选择本机照片文件夹')
        self.index = {}
        self.last = 0

    def refresh(self):
        if not self.root or time.monotonic()-self.last<2:
            return
        index = {}
        for file in self.root.rglob('*'):
            if file.suffix.lower() not in ('.jpg','.jpeg','.png','.heic','.heif','.webp','.tif','.tiff'):
                continue
            if not file.is_symlink() and file.is_file():
                index.setdefault(file.name,[]).append(file)
        self.index=index
        self.last=time.monotonic()

    def find(self,job):
        digest=job.get('sha') or ''
        if not self.root or not re.fullmatch('[0-9a-f]{64}',digest):
            return None
        for path in self.index.get(job.get('name'),[]):
            try:
                if not path.resolve().is_relative_to(self.root) or path.is_symlink() or path.stat().st_size>MAX_FILE:
                    continue
                with path.open('rb') as f:
                    data=f.read(MAX_FILE+1)
                if len(data)<=MAX_FILE and hashlib.sha256(data).hexdigest()==digest:
                    return data
            except OSError:
                continue
        return None

def read_cloud(server,job):
    blob=server.download(job['url'])
    if job.get('displaySha') and hashlib.sha256(blob).hexdigest()!=job['displaySha']:
        raise ValueError('展示图校验失败')
    return blob

def load_image(server,local,job):
    data=local.find(job)
    if data is not None:
        return 'local',data
    return 'r2',read_cloud(server,job)

def result_for(job, future, server, model):
    source='r2'
    try:
        source,blob=future.result()
        try:
            result=analyze(blob,model)
        except Exception:
            if source!='local':
                raise
            source='r2'
            result=analyze(read_cloud(server,job),model)
        state=result['state']
        boxes=[f['box'] for f in result['faces'] if f['state']==state] if state in ('review','closed') else []
        if state=='review' and not boxes:
            boxes=[f['box'] for f in result['faces']]
    except Exception as exc:
        print('下载或检测失败，将按任务规则重试。',type(exc).__name__,flush=True)
        state,boxes='failed',[]
    return dict(file=job['file'],lease=job['lease'],state=state,boxes=boxes,source=source)

def process_batch(server,model,local,pool):
    jobs=server.call('claim',limit=20)['jobs']
    if not jobs:
        return 0
    if len(jobs)>20:
        raise ValueError('领取任务过多')
    local.refresh()
    todo=iter(jobs)
    pending={}
    finished=[]
    accepted=0
    last=time.monotonic()
    def schedule():
        job=next(todo,None)
        if job:
            pending[pool.submit(load_image,server,local,job)]=job
    for _ in range(WINDOW):
        schedule()
    while pending:
        ready,_=wait(pending,timeout=1,return_when=FIRST_COMPLETED)
        while ready:
            future=ready.pop()
            job=pending.pop(future)
            finished.append(result_for(job,future,server,model))
            del future
            schedule()
        if finished and (not pending or time.monotonic()-last>=1 or len(finished)>=20):
            count=server.call('finish',items=finished)['accepted']
            accepted+=count
            n=sum(i['source']=='local' for i in finished)
            print(f'本机 {n}，R2 {len(finished)-n}，服务器已接收 {count}/{len(finished)}',flush=True)
            finished=[]
            last=time.monotonic()
    return len(jobs)

def idle_delay(empty_batches):
    return min(30, 3 * 2 ** min(4, empty_batches // 3))

def main():
    base=input('相册网站地址（回车使用 https://snapflare.filmstein.com）\n').strip() or 'https://snapflare.filmstein.com'
    print('即将连接',origin(base))
    server=Server(base,getpass.getpass('粘贴项目配对密钥并回车（输入不显示）\n').strip())
    folder=input('本机上传的照片文件夹（含子目录，不填则仅从 R2 读取展示图）\n').strip()
    if folder:
        import shlex
        if not Path(folder).expanduser().is_dir():
            parts=shlex.split(folder)
            if len(parts)!=1:
                sys.exit('请选择一个照片文件夹')
            folder=parts[0]
    local=LocalPhotos(folder)
    print('启动检测，照片只在内存处理。按 Ctrl+C 停止。',flush=True)
    idle=failures=0
    with make_model() as model, ThreadPoolExecutor(max_workers=WINDOW) as pool:
        while True:
            try:
                count=process_batch(server,model,local,pool)
                failures=0
                if count:
                    idle=0
                    continue
                if not idle:
                    print('已连接，等待新照片。',flush=True)
                idle+=1
                time.sleep(idle_delay(idle))
            except error.HTTPError as exc:
                if exc.code in (401,403,404):
                    sys.exit('配对已失效或服务未部署，请检查项目设置。')
                print('服务器响应',exc.code,flush=True)
            except (OSError,ValueError,KeyError,TypeError):
                print('相册暂时不可用。',flush=True)
            else:
                continue
            failures+=1
            if failures>=4:
                sys.exit('连续连接失败，已暂停。请在服务恢复后重新启动。')
            delay=30*2**(failures-1)
            print(delay,'秒后重试。',flush=True)
            time.sleep(delay)

if __name__=='__main__':
    try: main()
    except KeyboardInterrupt: print('已停止。')
    except (ValueError,FileNotFoundError) as exc: sys.exit(str(exc))
