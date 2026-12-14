"""Local status, graceful stop and isolated acceptance checks."""
import hashlib,json,sys,time
from pathlib import Path
from urllib.request import build_opener,ProxyHandler,Request
from urllib.error import HTTPError
ROOT=Path(__file__).resolve().parents[1]
URL='http://127.0.0.1:8197'
API=build_opener(ProxyHandler({}))
def call(path,body=None,**headers):
    data=json.dumps(body).encode() if isinstance(body,dict) else body
    req=Request(URL+path,data,{'X-Studio':'1','Content-Type':'application/json',**headers})
    try:
        with API.open(req,timeout=30) as r:
            if r.headers['Content-Type'].startswith('application/json'): return json.load(r)
            return r.read()
    except HTTPError as e:
        raise ValueError(e.code,e.read().decode()) from None
def state():
    for attempt in range(4):
        try: return call('/api/state')
        except ValueError as exc:
            if attempt==3 or 'database is locked' not in str(exc): raise
            time.sleep(1+attempt)
def job_done(id):
    while True:
        j=next(j for j in state()['jobs'] if j['id']==id)
        if j['status']=='succeeded': return j
        if j['status'] in ('failed','cancelled'): raise RuntimeError(j)
        time.sleep(1)
def reject(path,body=None,code=400,**headers):
    try: call(path,body,**headers)
    except ValueError as err:
        if err.args[0]!=code: raise
        return
    raise AssertionError('unexpected success '+path)
def run(mode):
    if mode=='stop':
        print(call('/api/stop',{'token':(ROOT/'tmp/studio.token').read_text('ascii')}))
        return
    s=state()
    print('Studio',s['studio'],'ComfyUI CUDA',s['comfy'],'FFmpeg',s['ffmpeg'],s['gpu'])
    for m in s['models']:
        print(m['path'],m['received'],'/',m['bytes'],'SHA256',m['verified'])
    if mode=='status': return
    raise ValueError('Expected status or stop')
if __name__=='__main__':
    run(sys.argv[1] if len(sys.argv)>1 else 'status')
