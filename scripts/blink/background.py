"""Private pipe for the web server. No network listener or database credentials."""
import json
import sys
import hashlib
from urllib import request, parse
from detect import make_model, analyze
from worker import NoRedirect, MAX_FILE

http = request.build_opener(NoRedirect)
http.addheaders = [('User-Agent', 'Snapflare-Blink/1.0')]


def check(job, model):
    url = parse.urlsplit(job['url'])
    if url.scheme != 'https' or url.username or url.port not in (443, None) or not (
            url.hostname == 'photo.filmstein.com' or url.hostname.endswith('.r2.cloudflarestorage.com')):
        raise ValueError('Unexpected image host')
    with http.open(job['url'], timeout=20) as response:
        blob = response.read(MAX_FILE+1)
    if len(blob)>MAX_FILE or (job.get('sha') and hashlib.sha256(blob).hexdigest()!=job['sha']):
        raise ValueError('Invalid image')
    result = analyze(blob, model)
    state = result['state']
    boxes = [f['box'] for f in result['faces'] if f['state']==state] if state in ('review','closed') else []
    if state=='review' and not boxes:
        boxes = [f['box'] for f in result['faces']]
    return dict(state=state, boxes=boxes)


if __name__ == '__main__':
    with make_model() as model:
        print('ready',flush=True)
        for line in sys.stdin:
            try:
                output = check(json.loads(line), model)
            except Exception:
                output = dict(state='failed',boxes=[])
            print(json.dumps(output),flush=True)
