"""MiniMax H3 Studio. All routes are local-only and paths are allow-listed."""
import json, os, re, secrets, socket, subprocess, sys, threading, time, webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit,parse_qs
import backend as b
import assets

HOST='127.0.0.1'
PORT=8197
ORIGIN=f'http://{HOST}:{PORT}'
HERE=Path(__file__).resolve().parent
ROOT,COMFY=b.ROOT,b.COMFY
FILES={'/':('index.html','text/html; charset=utf-8'),'/app.js':('app.js','text/javascript; charset=utf-8'),'/style.css':('style.css','text/css; charset=utf-8')}
MEDIA={'.png':'image/png','.jpg':'image/jpeg','.wav':'audio/wav','.mp4':'video/mp4'}
TOKEN=secrets.token_urlsafe(32)
proc=None
GPU_CHECK=ROOT/('logs/gpu-cu130.json' if '+cu130' in b.compute.BUILD else 'logs/gpu-ready.json')

def start_engine():
    global proc
    if not GPU_CHECK.is_file(): return False
    if proc and proc.poll() is None: return True
    with socket.socket() as test:
        if test.connect_ex((HOST,8188))==0: return False
    env=dict(os.environ,H3_GPU_GATE=b.GATE_TOKEN,HF_HUB_OFFLINE='1',HF_HUB_DISABLE_TELEMETRY='1',DO_NOT_TRACK='1',
             HF_HOME=str(ROOT/'cache/hf'),TORCH_HOME=str(ROOT/'cache/torch'),
             PYTHONUTF8='1',PYTHONNOUSERSITE='1',TEMP=str(ROOT/'tmp'),TMP=str(ROOT/'tmp'))
    args=[sys.executable,'-s','main.py','--listen',HOST,'--port','8188','--offline','--disable-metadata',
          '--disable-auto-launch','--disable-all-custom-nodes','--use-pytorch-cross-attention','--disable-fast-disk','--reserve-vram',str(b.compute.RESERVE),'--preview-method','none']
    args.extend(['--whitelist-custom-nodes','h3_studio_gate.py'])
    if (COMFY/'custom_nodes/ComfyUI-piFlow/__init__.py').exists() and not (ROOT/'tmp/disable-piflow').exists():
        args.append('ComfyUI-piFlow')
    with (ROOT/'logs/comfyui.log').open('ab') as f:
        proc=subprocess.Popen(args,cwd=COMFY,env=env,stdout=f,stderr=subprocess.STDOUT,
                              stdin=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
    return True

def await_engine():
    while not b.HALT.is_set():
        if GPU_CHECK.exists() and start_engine():
            break
        b.HALT.wait(5)

def upload(handler,n,ext):
    if ext not in b.EXTS or not 16<=n<=512*1024*1024:
        raise ValueError('支持 jpg、png、webp、wav、mp4，单个不超过 512 MiB')
    name='h3_'+secrets.token_hex(16)+'.'+ext
    f=b.INPUT/name
    if f.resolve()!=f: raise ValueError('素材目录无效')
    try:
        with f.open('xb') as out:
            left=n
            while left:
                chunk=handler.rfile.read(min(1024*1024,left))
                if not chunk: raise ValueError('上传中断')
                if left==n:
                    match={'mp4':chunk[4:8]==b'ftyp','wav':chunk.startswith(b'RIFF') and chunk[8:12]==b'WAVE',
                           'jpg':chunk.startswith(b'\xff\xd8\xff'),'jpeg':chunk.startswith(b'\xff\xd8\xff'),
                           'png':chunk.startswith(b'\x89PNG\r\n\x1a\n'),
                           'webp':chunk.startswith(b'RIFF') and chunk[8:12]==b'WEBP'}
                    if not match[ext]: raise ValueError('文件类型与内容不符')
                out.write(chunk)
                left-=len(chunk)
        return {'name':name}
    except Exception:
        f.unlink(missing_ok=True)
        raise

def take_input(tid):
    """Stage the verified original PNG locally. Never accept paths or overwrite an input."""
    import shutil
    with b.MUTEX:
        take=assets.get_take(tid)
        if take.get('kind')!='image': raise ValueError('请选择一张已生成的图片')
        src=assets.media_path(tid,'image')
        if not 16<=src.stat().st_size<=512*1024**2: raise ValueError('图片大小超出范围')
        digest=take['sha256']
        if assets._sha(src)!=digest: raise ValueError('图片原件已发生变化，未载入素材')
        name='h3_'+tid+'.png'
        dest=b.INPUT/name
        if dest.resolve()!=dest: raise ValueError('素材目录异常')
        if dest.exists():
            if not dest.is_file() or assets._sha(dest)!=digest: raise ValueError('已有同名素材且内容不同，未覆盖')
        else:
            temp=b.INPUT/('stage_'+secrets.token_hex(16)+'.tmp')
            with src.open('rb') as fp, temp.open('xb') as out:
                try: shutil.copyfileobj(fp,out)
                except Exception:
                    out.close(); temp.unlink(missing_ok=True); raise
            try:
                if assets._sha(temp)!=digest: raise ValueError('图片校验失败，未载入素材')
                temp.rename(dest)
            finally: temp.unlink(missing_ok=True)
        return {'name':name,'width':take['width'],'height':take['height']}

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def allowed(self):
        return (self.headers.get('Host')==f'{HOST}:{PORT}' and
                self.headers.get('Origin',ORIGIN)==ORIGIN and
                self.headers.get('Sec-Fetch-Site','none') in ('same-origin','none'))
    def end_headers(self):
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Cross-Origin-Resource-Policy','same-origin')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        super().end_headers()
    def reply(self,obj,status=200):
        data=json.dumps(obj,ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type','application/json; charset=utf-8')
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def stream(self,path,mime,export=False):
        size=path.stat().st_size
        start,end=0,size-1
        read=self.headers.get('Range')
        if read:
            match=re.fullmatch(r'bytes=(\d*)-(\d*)',read)
            if not match or not any(match.groups()): return self.reply({'error':'Range'},416)
            lo,hi=match.groups()
            start=int(lo) if lo else max(size-int(hi),0)
            if hi and lo: end=min(end,int(hi))
            if start>end: return self.reply({'error':'Range'},416)
        self.send_response(206 if read else 200)
        self.send_header('Content-Type',mime)
        self.send_header('Accept-Ranges','bytes')
        if read: self.send_header('Content-Range',f'bytes {start}-{end}/{size}')
        if export: self.send_header('Content-Disposition',f'attachment; filename="H3-{path.parent.name}.mp4"')
        self.send_header('Content-Length',str(end-start+1))
        self.end_headers()
        with path.open('rb') as f:
            f.seek(start)
            left=end-start+1
            while left>0:
                chunk=f.read(min(left,512*1024))
                if not chunk: break
                self.wfile.write(chunk)
                left-=len(chunk)
    def do_GET(self):
        if not self.allowed(): return self.reply({'error':'仅限本机'},403)
        path=urlsplit(self.path).path
        try:
            if path in FILES:
                f,m=FILES[path]
                return self.stream(HERE/f,m)
            if path.startswith('/inputs/'):
                file=b.ref_file(path[8:]); mime={'.jpeg':'image/jpeg','.webp':'image/webp',**MEDIA}
                return self.stream(file,mime[file.suffix])
            if path=='/api/hidden':
                import library
                return self.reply(library.action('hidden',{}))
            if path=='/api/state': return self.reply(b.state())
            if path=='/api/health': return self.reply({'release':'4.3','studio':'MiniMax H3/1','comfy':b.READY,'ffmpeg':b.ff_ready(),'pid':os.getpid()})
            match=re.fullmatch(r'/media/([a-f0-9]{32})/(?:([a-f0-9]{32})/)?(image|video|audio|thumb|contact)',path)
            if match:
                tid,mid,kind=match.groups()
                f=assets.media_path(tid,kind,mid)
                return self.stream(f,MEDIA[f.suffix])
            match=re.fullmatch(r'/export/([a-f0-9]{32})/([a-f0-9]{32})',path)
            if match:
                tid,mid=match.groups()
                item=next((m for m in assets.get_take(tid)['masters'] if m['id']==mid),None)
                if not item or item['status']!='passed': return self.reply({'error':'请先人工验收'},403)
                f=assets.media_path(tid,'video',mid)
                if assets._sha(f)!=item['sha256']: raise ValueError('正片校验失败')
                return self.stream(f,MEDIA['.mp4'],True)
            self.reply({'error':'找不到资源'},404)
        except ConnectionError: pass
        except Exception as exc: self.reply({'error':str(exc)},400)
    def do_POST(self):
        if not self.allowed() or self.headers.get('X-Studio')!='1':
            return self.reply({'error':'拒绝跨域请求'},403)
        try:
            url=urlsplit(self.path)
            route=url.path
            n=int(self.headers.get('Content-Length','0'))
            if route=='/api/upload': return self.reply(upload(self,n,parse_qs(url.query)['ext'][0].lower()))
            # Allow 60 × 4000 escaped Unicode characters only for the shared UI state.
            limit=4*1024*1024 if route=='/api/ui-state' else 131072
            if not 0<n<=limit: raise ValueError('请求长度无效')
            d=json.loads(self.rfile.read(n))
            if not isinstance(d,dict): raise ValueError('请求格式无效')
            if route in ('/api/generate','/api/master','/api/import'): result=b.submit(route[5:],d)
            elif route=='/api/ui-state': result=b.ui_state(d)
            elif route=='/api/take-input': result=take_input(d.get('id'))
            elif route=='/api/performance':
                with b.MUTEX: result=b.compute.set_reserve(d.get('reserve'))
            elif route=='/api/free': result=b.free_gpu()
            elif route=='/api/take': result=assets.update_take(d['id'],d['fields'])
            elif route=='/api/move':
                if set(d) != {'ids','project'}: raise ValueError('请提供作品编号列表和目标项目名')
                result=assets.move_takes(d['ids'],d['project'])
            elif route=='/api/review': result=assets.review(d['id'],d['mid'],d['status'])
            elif route in ('/api/cancel','/api/retry'): result=b.control(d['id'],route[5:])
            elif route in ('/api/plan-delete','/api/purge','/api/hide','/api/restore','/api/reveal'):
                import library
                with b.MUTEX: result=library.action(route[5:],d)
            elif route=='/api/stop' and secrets.compare_digest(TOKEN,d.get('token','')):
                with b.MUTEX:
                    if b.busy() or b.tela.LEASE: raise ValueError('请等待 GPU 任务完成')
                    if proc and proc.poll() is None:
                        if not b.gate(True): raise ValueError('ComfyUI 尚有任务')
                    b.CLOSING=True
                result={'stopping':True}
                threading.Thread(target=self.server.shutdown,daemon=True).start()
            else: return self.reply({'error':'未提供此操作'},404)
            self.reply(result)
        except ConnectionError: pass
        except Exception as exc: self.reply({'error':str(exc)[:500]},400)

class LocalServer(ThreadingHTTPServer):
    allow_reuse_address=False

def main():
    try:
        httpd=LocalServer((HOST,PORT),Handler)
    except OSError:
        with b.API.open(ORIGIN+'/api/health',timeout=3) as reply:
            if json.load(reply).get('studio')!='MiniMax H3/1': raise
        if '--no-browser' not in sys.argv: webbrowser.open(ORIGIN)
        return
    b.initialize()
    (ROOT/'tmp/studio.token').write_text(TOKEN,'ascii')
    for func,args in [(b.monitor,(lambda:proc,)),(b.worker,()),(await_engine,())]:
        threading.Thread(target=func,args=args,daemon=True).start()
    if '--no-browser' not in sys.argv: webbrowser.open(ORIGIN)
    try: httpd.serve_forever()
    finally:
        b.HALT.set()
        b.tela.stop()
        httpd.server_close()
        if proc and proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=30)
        (ROOT/'tmp/studio.token').unlink(missing_ok=True)

if __name__=='__main__': main()
