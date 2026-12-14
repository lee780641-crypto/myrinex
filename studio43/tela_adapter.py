"""Private, on-demand teLa server. Only service-issued IDs and allow-listed inputs cross this boundary."""
import json, os, re, secrets, shutil, socket, subprocess, threading, time
from contextlib import suppress
from pathlib import Path
from urllib.request import Request, build_opener, ProxyHandler
from urllib.error import HTTPError
import graph, piflow_graph, compute
ROOT=compute.ROOT
VERSION='0.5.19'
HOME=ROOT/'engines'/('tela-'+VERSION)
EXE=next(HOME.rglob('tela.exe'),HOME/'bin/tela.exe')
API=build_opener(ProxyHandler({}))
LOCK=threading.RLock()
PROC=None
SIGNATURE=None
TOKEN=''
LEASE=False
PARKED=0
PORT=8765
LOG=ROOT/'logs/tela.log'

def log(*args):
    with LOG.open('a',encoding='utf-8') as f: print(time.strftime('%Y-%m-%dT%H:%M:%S'),*args,file=f)

def environment():
    env={k:v for k,v in os.environ.items() if not k.startswith(('TELA_','H3_GPU_'))}
    env.update(PATH=str(ROOT/'engines/ffmpeg/bin')+os.pathsep+str(EXE.parent)+os.pathsep+env['PATH'],
               TELA_MODELS='models',COMFYUI_MODELS='off',TELA_CACHE='cache/tela',TEMP=str(ROOT/'tmp'),TMP=str(ROOT/'tmp'),
               HF_HUB_OFFLINE='1',DO_NOT_TRACK='1')
    return env

def recipe(d):
    p=d['preset'];ckpt=graph.REF_MODEL if d['mode']=='ref2va' else graph.FL_MODEL
    branch=p in compute.BRANCH
    w4=p=='any4w4'
    if w4: ckpt=compute.FILES['w4a8']
    if branch: p='any4'
    args=['--models','models','--checkpoint',ckpt,'--text-encoder',compute.INT8,'--quant','text=int8','--quant','dit=w4a8' if w4 else 'dit=int8',
          '--quant','vae-video-dec=int8','--vram-budget',d['budget'],
          '--lora',{**graph.ADAPTERS,**compute.ANY}[p]+(':1.0:branch' if branch else ':1.0:fold') if p in graph.ADAPTERS or p in compute.ANY else 'none']
    if p in piflow_graph.ADAPTERS: args+=['--dwd-adapter','./models/loras/'+piflow_graph.ADAPTERS[p]]
    payload=dict(size=f"{d['width']}x{d['height']}",frames=d['frames'],seed=d['seed'],audio='generate',cfg=1.0,
                 sampler=d['sampler'],steps=d['steps'],spark=d['attention']=='spark',shift=f"{d['shift']:g}/{d['audio_shift']:g}")
    refs=['engines/comfyui/input/'+x for x in d['refs']]
    if d['mode']=='ref2va': payload['refs']=refs
    elif refs:
        payload['first_frame']=refs[0]
        if len(refs)>1: payload['last_frame']=refs[1]
    return dict(start=args,endpoint='/v1/videos',request=payload,video_vae=graph.VIDEO_VAE,audio_vae=graph.AUDIO_VAE)

def api(path,body=None,method=None,dest=None,timeout=20):
    if not PROC or PROC.poll() is not None: raise ValueError('teLa 子进程未运行，请查看 logs/tela.log')
    req=Request(f'http://127.0.0.1:{PORT}'+path,None if body is None else json.dumps(body).encode(),
                {'Content-Type':'application/json','Authorization':'Bearer '+TOKEN},method=method)
    try:
        with API.open(req,timeout=timeout) as r:
            if dest is not None:
                with dest.open('xb') as f: shutil.copyfileobj(r,f,1024*1024)
                return
            return json.loads(r.read() or b'{}')
    except HTTPError as e:
        try: param=json.load(e)['error']['param']
        except Exception: param=None
        name=param if isinstance(param,str) and re.fullmatch(r'[\w.-]{1,48}',param) else ''
        raise ValueError(f'teLa HTTP {e.code} {name}，请核对引擎参数和模型') from None

def alive(): return bool(PROC and PROC.poll() is None)
def stop():
    global PROC,SIGNATURE,PARKED
    if alive():
        with suppress(Exception):
            reply=api('/free',{},timeout=20);log('park',reply.get('vram_free_mb'),'MiB free')
        if alive(): PROC.terminate(); PROC.wait(30)
    PROC=None; SIGNATURE=None; PARKED=0

def unload_comfy(b):
    b.comfy('/free',{'unload_models':True,'free_memory':True})
    for _ in range(75):
        time.sleep(1)
        stats=next(v for v in b.comfy('/system_stats')['devices'] if v['type']=='cuda')
        if stats.get('torch_vram_total',0)<2*1024**3 and stats['vram_free']>15*1024**3:
            log('ComfyUI released',stats['vram_free']//1048576,'MiB free');return stats['vram_free']//1048576
    raise ValueError('ComfyUI 释放显存后余量不足，已避免同时加载两个模型')

def release(b,keep=False):
    global LEASE,PARKED
    with LOCK:
        parked=False
        if keep and SIGNATURE and alive() and b.GPU.get('ram_free',0)>16384:
            try:
                free=api('/free',{},timeout=45).get('vram_free_mb',0)
                if free>=15360:
                    PARKED=time.monotonic()
                    parked=True
                    log('parked in RAM',free,'MiB GPU free')
            except Exception as e: log('park error',type(e).__name__)
        if not parked: stop()
        if LEASE:
            b.gate(False);LEASE=False

def acquire(b,job):
    global LEASE
    if LEASE: return
    b.change(job,stage='等待 ComfyUI 空闲，准备释放显存')
    while not b.gate(True):
        if b.HALT.wait(2) or b.cancelled(job): raise ValueError('任务已取消')
    LEASE=True
    try: unload_comfy(b)
    except Exception:
        release(b)
        raise

def upscale(b,job,src,out,metrics):
    import relay_graph
    with LOCK:
        stop(); acquire(b,job)
        b.change(job,stage='teLa · RelayVSR X2 处理锁定视频')
        spec='./models/diffusion_models/'+relay_graph.MODEL+':x2:vae=./models/vae/'+relay_graph.VAE+':quant=int8'
        args=['render','--models','models','-i',src.relative_to(ROOT).as_posix(),'--upscaler',spec,'--vram-budget','auto','-o',out.relative_to(ROOT).as_posix()]
        log('upscale',job,'RelayVSR X2')
        with subprocess.Popen([str(EXE),*args],cwd=ROOT,env=environment(),stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW) as proc:
            for raw in proc.stdout:
                line=raw.decode('utf8','replace').strip()
                metrics.append(b.GPU.copy())
                # CLI reads a hashed staging filename, never a prompt or a user path.
                if re.search(r'error|fatal|unsupported|fail|invalid|unknown|not found|CUDA|relayvsr',line,re.I): log('upscale',job,line[:220])
                match=re.search(r'(?<![0-9])(\d{1,3})%',line)
                if match and int(match[1])<=100: b.LIVE[job]=dict(label='teLa · RelayVSR X2',value=int(match[1]),max=100)
            if proc.wait()!=0 or not out.is_file(): raise ValueError('teLa 超分失败，请查看 logs/tela.log')
        return dict(engine='tela',version=VERSION,upscaler=spec,budget='auto')

def start(b,job,args):
    global PROC,SIGNATURE,TOKEN,LEASE,PARKED
    with LOCK:
        if alive() and SIGNATURE==args:
            if LEASE: return 'warm'
            if PARKED:
                acquire(b,job); PARKED=0
                return 'resume'
        stop()
        acquire(b,job)
        b.change(job,stage='teLa 初始化模型')
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1',PORT))==0: raise ValueError('teLa 端口已由其他进程使用，拒绝复用未知服务')
        TOKEN=secrets.token_urlsafe(32)
        work=ROOT/'tmp'/('tela-'+secrets.token_hex(10));work.mkdir()
        env=environment();env['TELA_API_KEY']=TOKEN
        cmd=[str(EXE),'serve','--listen',f'127.0.0.1:{PORT}','--allow-local-paths','--work-dir','tmp/'+work.name,*args]
        PROC=subprocess.Popen(cmd,cwd=ROOT,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,stdin=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
        def collect(proc):
            # Never persist arbitrary native diagnostics containing a prompt, a file name or a request body.
            for raw in proc.stdout:
                line=raw.decode('utf8','replace').strip()
                if re.match(r'^(?:tela serve: listening on|\[tela:perf\]|sfumato tela )',line) and not re.search(r'prompt|\.txt|\.mp4|token=|[\u4e00-\u9fff]',line,re.I): log(line[:360])
                if re.search(r'error|fatal|unsupported|fail|invalid|unknown option',line,re.I):
                    tags=re.findall(r'(?:--[a-z-]+|CUDA_ERROR_\w+|out of memory|unsupported|invalid|not found|unknown option|fatal|failed|error)',line,re.I)
                    log('engine',*tags[:9])
                    if proc is PROC and SIGNATURE is None and not any(x in line.lower() for x in ('prompt','token','key','bearer')) and TOKEN not in line:
                        log('startup',line[:420])
        threading.Thread(target=collect,args=(PROC,),daemon=True).start()
        log('start',PROC.pid,job,args)
        started=time.monotonic()
        for _ in range(1800):
            if b.HALT.wait(1): break
            if _ and _%5==0: b.LOAD_STAGE[job]=f'teLa 加载模型中 · 已等待 {int(time.monotonic()-started)} 秒'
            if not alive(): raise ValueError(f'teLa 启动退出 {PROC.returncode}，请查看 logs/tela.log')
            try: h=api('/health',timeout=4)
            except OSError: continue
            except ValueError as exc:
                if 'HTTP 503' in str(exc): continue
                raise
            if h.get('ready') and h.get('status')=='ok':
                api('/v1/models');b.LOAD_STAGE.pop(job,None);SIGNATURE=args;log('ready',h.get('version'),h.get('vram_free_mb'));return 'cold'
        raise ValueError('teLa 加载超时，未提交生成')

def cancel(pid):
    if not re.fullmatch(r'vid_[a-zA-Z0-9_]+',pid): return False
    api('/v1/videos/'+pid,method='DELETE');return True

def render(b,job,d,work,metrics,dest):
    was=start(b,job,work['start']); path=work['endpoint']
    jobinfo=api(path,dict(work['request'],prompt=d['prompt']),timeout=60)
    pid=jobinfo['id']
    if not re.fullmatch(r'vid_[a-zA-Z0-9_]+',pid): raise ValueError('teLa 任务标识异常')
    path+='/'+pid
    b.change(job,prompt_id=pid,stage='teLa 正在恢复模型与编解码器' if was=='resume' else 'teLa 已接收')
    log('submitted',job,pid,was)
    last=-1
    try:
        while not b.HALT.wait(1):
            if b.cancelled(job): return None
            metrics.append(b.GPU.copy());j=api(path,timeout=65);pct=int(j.get('progress',0))
            if pct!=last:
                if was=='resume' and pct>5 and last<=5: b.change(job,stage='teLa 生成')
                last=pct; b.LIVE[job]=dict(value=pct,max=100,label='恢复缓存与编解码器' if was=='resume' and pct<=5 else 'teLa 生成')
                log(job,'progress',pct)
            if j['status']=='completed': break
            if j['status']=='failed':
                msg=str((j.get('error') or {}).get('message','')).replace(d['prompt'],'[文本]')
                msg=re.sub(r'[\r\n]+',' ',msg)[:240] if 'prompt' not in msg.lower() else '提示词处理失败'
                raise ValueError('teLa 执行失败，'+msg)
        else: raise ValueError('服务已停止')
        b.change(job,prompt_id=None,stage='核验 teLa 画面与音轨')
        api(path+'/content',dest=dest,timeout=120);work['cache']=was
        log('output',job,dest.stat().st_size)
        return dest
    finally:
        with suppress(Exception): api(path,method='DELETE')

