"""Local single-worker queue and the native ComfyUI adapter."""
import csv, ctypes, hashlib, json, os, re, secrets, shutil, sqlite3, subprocess, threading, time, uuid
from contextlib import contextmanager
from pathlib import Path
from urllib.request import Request, build_opener, ProxyHandler
from urllib.error import HTTPError
import sys, asyncio, contextlib, statistics, math
import compute, tela_adapter as tela
import assets, graph, image_graph, piflow_graph, relay_graph

ROOT = Path(__file__).resolve().parents[1]
COMFY = ROOT/'engines/comfyui'
INPUT, OUTPUT = COMFY/'input', COMFY/'output'
BIN = ROOT/'engines/ffmpeg/bin'
MODELS = ROOT/'models'
LOCK = json.loads((MODELS/'manifests/h3.json').read_text('utf-8-sig'))
LOCK+=json.loads((MODELS/'manifests/tela.json').read_text('utf-8-sig'))
LOCK+=compute.P1
GATE_TOKEN=secrets.token_urlsafe(32)
CK=False
try: KERNELS=json.loads((ROOT/'logs/gpu-cu130.json').read_text('utf8')) if '+cu130' in compute.BUILD else {}
except (OSError,ValueError): KERNELS={}
SPARSE=KERNELS.get('sol')=='passed' and KERNELS.get('spark')=='passed'
LIVE={}
LOAD_STAGE={}
CLOSING=False
SERVICE=sys.modules[__name__]
os.environ['PATH']=str(BIN)+os.pathsep+os.environ['PATH']
EXTS = {'jpg','png','webp','wav','mp4','jpeg'}
GPU = {}
READY = False
HALT = threading.Event()
MUTEX = threading.RLock()
API = build_opener(ProxyHandler({}))

# Landscape pairs and their transposes. Keep existing sizes first for saved profiles.
def _sizes(*pairs):
    return tuple(dict.fromkeys(size for w,h in pairs for size in ((w,h),(h,w))))

SIZES = {
    'image': _sizes((2048,2048),(2720,1536),(2304,1728),(2048,1536),(2496,1664),
                    (2240,1792),(2560,1440),(2912,1248),(1536,1536),(1024,1024),
                    (1152,864),(1248,832),(1120,896),(1536,864)),
    'zimage': _sizes((1024,1024),(1280,720),(1152,864),(1248,832),(1120,896),(1456,624)),
    'video': _sizes((864,480),(1344,768),(768,576),(1152,864),(640,640),(992,992),
                    (768,512),(1152,768),(640,512),(1120,896),(1024,576),
                    (896,384),(1344,576)),
}
DIMENSIONS = {kind:[f'{w}x{h}' for w,h in pairs] for kind,pairs in SIZES.items()}

def _dimension_label(w,h):
    divisor=math.gcd(w,h)
    ratio=f'{w//divisor}:{h//divisor}'
    orientation,icon=('landscape','▭') if w>h else ('portrait','▯') if w<h else ('square','□')
    return dict(ratio=ratio,orientation=orientation,icon=icon,label=f'{icon} {w}×{h}（{ratio}）')

DIMENSION_LABELS={f'{w}x{h}':_dimension_label(w,h) for pairs in SIZES.values() for w,h in pairs}

def ff_ready():
    return all((BIN/(n+'.exe')).exists() for n in ['ffmpeg','ffprobe'])

def model_state():
    rows=[]
    for m in LOCK:
        f=MODELS/m['path']
        part=f.with_suffix('.safetensors.part')
        verified=False
        size=0
        try:
            size=(f if f.exists() else part).stat().st_size
            if f.is_file() and size==m['bytes']:
                v=json.loads((MODELS/'manifests'/(f.stem+'.verified.json')).read_text('utf-8'))
                verified=v['sha256']==m['sha256'] and v['mtime_ns']==f.stat().st_mtime_ns
        except (OSError,ValueError,KeyError): pass
        rows.append({**m,'received':size,'verified':verified})
    def ok(phases): return all(any(r['phase']==p for r in rows) and all(r['verified'] for r in rows if r['phase']==p) for p in phases)
    by_name={Path(m['path']).name:m['verified'] for m in rows}
    def ready(name): return by_name.get(name,False)
    status=dict(base=ok(['base']),turbo8=ok(['base','turbo']),
                ref4=ok(['ref']) and all(ready(k) for k in [graph.TEXT_ENCODER,graph.AUDIO_VAE,graph.VIDEO_VAE]),
                image=ok(['image']) and ready(graph.TEXT_ENCODER),zimage=ok(['zimage']),relay=ok(['relay']))
    if (COMFY/'custom_nodes/ComfyUI-piFlow/__init__.py').exists() and not (ROOT/'tmp/disable-piflow').exists():
        for k,name in piflow_graph.ADAPTERS.items(): status[k]=status['base'] and ready(name)
    status['int8']=ready(compute.INT8)
    for key,file in compute.ANY.items(): status[key]=status['int8'] and status['ref4' if key=='anyref' else 'base'] and ready(file) and tela.EXE.is_file()
    status['seedvr2']=ok(['seedvr2'])
    for key in compute.REF_EXTRA: status[key]=status['ref4'] and ready(compute.FILES[key])
    status['any4int8']=status['any4']
    status['any4w4']=status['any4'] and ok(['w4a8'])
    return rows,status

def recipe(d):
    preset=d['preset']
    if preset=='zimage':
        import zimage_graph
        return zimage_graph
    if preset=='image': return image_graph
    if preset in ('pi2','pi4'): return piflow_graph
    return graph

def is_image(d): return d.get('mode') in ('t2i','edit')
def sampler_info(d):
    mod=recipe(d)
    if 'steps' in d: return d['steps'],d['sampler'],'teLa' if d.get('engine')=='tela' else ('simple' if mod is graph else mod.SCHEDULER)
    if mod is graph: return graph.STEPS[d['preset']],'res_multistep','simple'
    steps=mod.STEPS if is_image(d) else mod.STEPS[d['preset']]
    return steps,mod.SAMPLER,mod.SCHEDULER


def comfy(path, data=None, timeout=12):
    body=None if data is None else json.dumps(data).encode()
    req=Request('http://127.0.0.1:8188'+path,body,{'Content-Type':'application/json'})
    try:
        with API.open(req,timeout=timeout) as r: return json.loads(r.read() or b'{}')
    except HTTPError as e:
        try:
            result=json.load(e)
            nodes=','.join(result.get('node_errors',{}))
            reason=result.get('error',{}).get('type','')
        except Exception: nodes=reason=''
        raise ValueError(f'ComfyUI 请求失败 HTTP {e.code} {reason} 节点 {nodes}') from None

def gate(hold):
    req=Request('http://127.0.0.1:8188/h3-gate',json.dumps({'reserved':hold}).encode(),{'Content-Type':'application/json','X-H3-Gate':GATE_TOKEN})
    with API.open(req,timeout=12) as r: return json.load(r).get('reserved') is hold

def free_gpu():
    with MUTEX:
        if CLOSING or busy() or not READY or not gate(True): raise ValueError('请等工作台和 ComfyUI 空闲后再释放')
        try:
            tela.stop()
            return {'freeMiB':tela.unload_comfy(SERVICE)}
        finally: gate(False); tela.LEASE=False

def busy():
    with db() as c: return bool(c.execute("SELECT 1 FROM jobs WHERE status IN ('running','queued') LIMIT 1").fetchone())

def monitor(proc_fn):
    global READY,GPU,CK
    detected=False
    while not HALT.is_set():
        try:
            data=subprocess.check_output(['nvidia-smi','--query-gpu=name,memory.used,memory.total,temperature.gpu,power.draw',
                    '--format=csv,noheader,nounits','-i','0'],timeout=6,creationflags=subprocess.CREATE_NO_WINDOW).decode().strip().split(', ')
            mem=(ctypes.c_ulonglong*8)()
            mem[0]=64
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(mem))
            GPU=dict(name=data[0],used=int(data[1]),total=int(data[2]),temp=float(data[3]) if re.fullmatch(r"[0-9.]+",data[3]) else None,power=float(data[4]) if re.fullmatch(r"[0-9.]+",data[4]) else None,
                     ram_free=mem[2]//1048576,ram_used=(mem[1]-mem[2])//1048576)
        except Exception: GPU={}
        proc=None
        try:
            proc=proc_fn()
            READY=bool(proc and proc.poll() is None and any(d['type']=='cuda' for d in comfy('/system_stats',timeout=3)['devices']))
            if READY and not detected:
                node=comfy('/object_info/ModelAttentionBackend')['ModelAttentionBackend']
                CK='comfy kitchen attention' in str(node['input']['required']['attention']) and KERNELS.get('ck')=='passed'
                detected=True
        except Exception:
            if not proc or proc.poll() is not None: READY=False;detected=False;CK=False
        HALT.wait(3)

@contextmanager
def db():
    c=sqlite3.connect(ROOT/'projects/queue.sqlite',timeout=10)
    c.row_factory=sqlite3.Row
    try:
        with c: yield c
    finally: c.close()

def initialize():
    INPUT.mkdir(exist_ok=True)
    with db() as c:
        c.execute("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY,kind TEXT,status TEXT,stage TEXT,request TEXT,created REAL,start REAL,end REAL,error TEXT DEFAULT '',take_id TEXT,master_id TEXT,prompt_id TEXT)")
        c.execute("UPDATE jobs SET status='failed',stage='服务中断',end=?,error='服务上次退出时任务未完成，请检查输出后重试' WHERE status='running'",(time.time(),))

def jobs():
    with db() as c:
        result=[]
        for r in c.execute("SELECT * FROM jobs ORDER BY (status IN ('running','queued')) DESC,created DESC LIMIT 200"):
            j=dict(r)
            request=json.loads(j.pop('request'))
            j.update({k:request.get(k) for k in (
                'seed','mode','preset','prompt','project','scene','shot','width','height','frames')})
            if not isinstance(j['prompt'],str):
                j['prompt']=None
            j['engine']=request.get('engine','comfyui') if j['kind']=='generate' or request.get('size') in ('relay','seedvr2') else 'ffmpeg'
            if j['status']=='running':
                j['progress']=LIVE.get(j['id'])
                if j['id'] in LOAD_STAGE:j['stage']=LOAD_STAGE[j['id']]
            if j['status']=='queued' and not READY and j['engine']!='ffmpeg': j['stage']='等待 GPU 服务启动'
            j['elapsed']=round((j['end'] or time.time())-j['start'],1) if j['start'] else 0
            result.append(j)
        return result

_UI_LOCK=threading.Lock()
_UI_FIELDS=('hidden_projects','detached_projects','saved_projects','six_stars','saved_prompts')

def _ui_fields(patch):
    if not isinstance(patch,dict) or patch.keys()-set(_UI_FIELDS):
        raise ValueError('工作台状态必须是仅包含允许字段的对象')
    checked={}
    for field,items in patch.items():
        limit=60 if field=='saved_prompts' else 200
        if not isinstance(items,list) or len(items)>limit:
            raise ValueError(f'{field} 必须是最多 {limit} 条的数组')
        if field=='saved_prompts':
            for item in items:
                if not isinstance(item,dict) or set(item)!={'id','text','media'}:
                    raise ValueError('常用提示词仅包含 id、text 和 media')
                pid,text=item['id'],item['text']
                if not isinstance(pid,str) or not pid.strip() or len(pid)>128:
                    raise ValueError('提示词 id 必须是 1–128 字符的非空字符串')
                if not isinstance(text,str) or not text.strip() or len(text)>4000:
                    raise ValueError('提示词必须是 1–4000 字符的非空字符串')
                if item['media'] not in ('video','image'):
                    raise ValueError('提示词 media 必须是 video 或 image')
                (pid+text).encode('utf8')
            checked[field]=items
        elif field=='six_stars':
            if any(not isinstance(t,str) or not re.fullmatch('[0-9a-fA-F]{32}',t) for t in items):
                raise ValueError('六星作品编号须为 32 位十六进制字符串')
            checked[field]=[t.lower() for t in items]
        else:
            checked[field]=[assets._name(name) for name in items]
    return checked

def ui_state(patch=None):
    # One HTTP server, multiple clients. Serialize the entire read-merge-replace.
    changes=_ui_fields(patch) if patch is not None else {}
    with _UI_LOCK:
        path=assets._safe(assets.ROOT/'ui_state.json')
        result={key:[] for key in _UI_FIELDS}
        try:
            stored=path.read_text('utf8')
        except FileNotFoundError:
            pass
        else:
            result.update(_ui_fields(json.loads(stored)))
        if patch is not None:
            result.update(changes)
            assets._json(path,result)
        return result

def state():
    models,presets=model_state()
    import library
    with MUTEX:
        takes,visible_jobs=library.filter_state(assets.list_takes(),jobs())
    tested=sorted({t['request']['preset'] for t in takes if t.get('backend')=='comfyui' and t.get('technical_pass')})
    routes={}; records={}; timings={}; native_times={}; disk=shutil.disk_usage(ROOT)
    with db() as c:
        times={x[0]:round(x[1],2) for x in c.execute("SELECT take_id,end-start FROM jobs WHERE kind='generate' AND status='succeeded'") if x[1]}
    for t in takes:
        wf=t.pop('workflow',None) or {}
        if t.get('backend')=='tela': t['cache']=wf.get('cache','cold')
        r=t.get('request') or {};p=r.get('preset'); e=t.get('backend'); mode=r.get('mode')
        if not (t.get('technical_pass') and e in ('comfyui','tela') and p in compute.STEPS and mode): continue
        t['elapsed']=times.get(t['id'])
        if not compute.stock(r): continue
        k=f'{mode}/{p}/{e}'
        rows=records.setdefault(k,[])
        if t.get('elapsed'):
            rows.append(t['elapsed'])
            if t.get('torch_build')==compute.BUILD or e=='tela' and t.get('version')==tela.VERSION:
                spec=f"{k}/{r['width']}x{r['height']}/{r.get('frames',1)}"
                if e=='tela':
                    native_times.setdefault(spec,{}).setdefault(t.get('cache') or 'cold',[]).append(t['elapsed'])
                else:timings.setdefault(spec,[]).append(t['elapsed'])
    hot=[]
    paired={k:{group:round(statistics.median(values),1) for group,values in groups.items()} for k,groups in native_times.items()}
    for spec,groups in native_times.items():
        mode,p=spec.split('/')[:2]
        candidate=dict(mode=mode,preset=p,width=864,height=480,frames=124,seed=1,refs=[],**compute.defaults(p,'tela'))
        cached=tela.alive() and tela.SIGNATURE==tela.recipe(candidate)['start']
        if cached: hot.append(spec)
        label=('resume' if tela.PARKED else 'warm') if cached else 'cold'
        if groups.get(label):timings[spec]=groups[label]
    routes={k:round(statistics.median(v),1) if v else None for k,v in records.items()}
    runtime=dict(torch=compute.BUILD,ck=CK,sparse=SPARSE,reserve=compute.RESERVE,nextReserve=compute.settings(),
                 tela=tela.EXE.is_file() and presets['int8'],telaVersion=tela.VERSION,telaRunning=tela.alive(),telaParked=bool(tela.PARKED and tela.alive()),free=disk.free,total=disk.total)
    
    return dict(comfy=READY,ffmpeg=ff_ready(),gpu=GPU,models=models,presets=presets,dimensions=DIMENSIONS,dimension_labels=DIMENSION_LABELS,
                ui_state=ui_state(),jobs=visible_jobs,takes=takes,tested=tested,routes=routes,telaTimes=paired,hot=hot,timings={k:round(statistics.median(v),1) for k,v in timings.items()},runtime=runtime,release='4.3',studio='MiniMax H3/1')

def ref_file(name):
    if not isinstance(name,str) or not re.fullmatch(r'h3_[0-9a-f]{32}\.(?:jpg|jpeg|webp|png|mp4|wav)',name):
        raise ValueError('参考文件名无效')
    f=INPUT/name
    if not f.is_file() or f.resolve()!=f: raise ValueError('找不到已上传的本地素材')
    return f

def validate(kind,d):
    if not (kind=='generate' and is_image(d)) and not ff_ready(): raise ValueError('正在准备 FFmpeg 与 ffprobe')
    if kind=='master':
        take=assets.get_take(d['id'])
        if take.get('kind')=='image': raise ValueError('视频后期仅支持原视频')
        if not take['locked']: raise ValueError('请先锁定样片')
        if d.get('fit','pad') not in ('pad','crop') or d['size'] in ('relay','seedvr2','x2') and d.get('fit','pad')!='pad': raise ValueError('高清适配方式无效')
        if d['size']=='seedvr2':
            if d.get('engine','comfyui')!='comfyui' or not model_state()[1]['seedvr2']:
                raise ValueError('SeedVR2 需要 ComfyUI 和已校验的 3B 模型与 VAE')
            if take['width']*take['height']>864*480 or take['frames']>124:
                raise ValueError('当前 SeedVR2 试验上限为 864×480 像素、124 帧')
            return
        if d['size']=='relay':
            if d.get('engine','comfyui') not in ('comfyui','tela') or d.get('engine')=='tela' and not tela.EXE.is_file(): raise ValueError('高清引擎不可用')
            if not model_state()[1]['relay']: raise ValueError('RelayVSR 尚未就绪')
            if take['width']*take['height']>1344*768 or take['frames']>362:
                raise ValueError('当前 RelayVSR 仅验证短视频，最大 1344×768 像素及 362 帧')
            return
        if d['size'] not in ('x2','1080p','1440p'): raise ValueError('尺寸无效')
        return
    for k in ('project','scene','shot'):
        if d.get(k): assets._name(d[k])
    if kind=='import':
        if ref_file(d['name']).suffix!='.mp4': raise ValueError('仅可导入 MP4')
        return
    if kind!='generate': raise ValueError('未知任务')
    models,available=model_state()
    compute.validate(d,CK,available['int8'],tela.EXE.is_file() and available['int8'],SPARSE)
    if not available.get(d['preset']): raise ValueError('所需权重未全部通过 SHA256 校验')
    if is_image(d):
        d.pop('frames',None);d.pop('fps',None)
        if d['preset'] not in ('image','zimage') or (d['width'],d['height']) not in SIZES[d['preset']]:
            raise ValueError('不支持的图片尺寸或模型，请从当前模型的画幅列表选择')
        if d['preset']=='zimage' and d['mode']!='t2i': raise ValueError('Z-Image Turbo 仅支持文生图')
    elif d['preset'] not in ('base','turbo8','pi2','pi4','ref4','any4','anyref',*compute.REF_EXTRA,*compute.BRANCH) or (d['width'],d['height']) not in SIZES['video'] or d['frames'] not in (73,124,243,362):
        raise ValueError('不支持的画面尺寸或帧数')
    if d['mode']=='ref2va' and d['preset'] not in ('ref4','anyref',*compute.REF_EXTRA): raise ValueError('请使用对应的多参考预设')
    if len(d['prompt'])>12000: raise ValueError('提示词超过 12000 字符')
    recipe(d).build(graph_params(d))
    for name in d['refs']:
        p=ref_file(name)
        if p.suffix=='.mp4':
            info=assets._probe(p)
            if abs(info['fps']-24)>.01: raise ValueError('参考视频请使用 24 FPS')
            if info['duration']>15.1: raise ValueError('参考视频最长 15 秒')

def graph_params(d):
    if d['preset'] in compute.REF_EXTRA: return dict(d,preset='ref4')
    if d['preset'] in compute.ANY or d['preset'] in compute.BRANCH: return dict(d,preset='base')
    return d

def submit(kind,data):
    fields={'project','scene','shot','name','id','size','mode','width','height','frames','prompt','seed','refs','preset','fit','engine','steps','shift','audio_shift','sampler','attention','budget','precision','fps'}
    d={k:v for k,v in data.items() if k in (fields if kind=='generate' else {'id','size','fit','engine'} if kind=='master' else {'project','scene','shot','name'})}
    n=data.get('count',1) if kind=='generate' else 1
    if type(n)!=int or not 1<=n<=4: raise ValueError('每次生成 1 到 4 条')
    seed=d.get('seed')
    if seed is not None and (type(seed)!=int or not 0<=seed<=4294967295): raise ValueError('种子超出范围')
    ids=[]
    with MUTEX,db() as c:
        if CLOSING: raise ValueError('工作台正在停止，请稍后再提交')
        for i in range(n):
            job=uuid.uuid4().hex
            if kind=='generate':
                d['seed']=secrets.randbits(32) if seed is None else (seed+i)%4294967296
                d['prefix']='h3/'+job
                d.setdefault('refs',[])
            if not i: validate(kind,d)
            c.execute("INSERT INTO jobs(id,kind,status,stage,request,created) VALUES(?,?,'queued','等待执行',?,?)",
                      (job,kind,json.dumps(d,ensure_ascii=False),time.time()))
            ids.append(job)
    return {'ids':ids}

def change(job,**fields):
    with db() as c:
        c.execute("UPDATE jobs SET "+','.join(k+'=?' for k in fields)+" WHERE id=?",(*fields.values(),job))

def control(job,action):
    with MUTEX,db() as c:
        r=c.execute('SELECT * FROM jobs WHERE id=?',(job,)).fetchone()
        if not r: raise ValueError('任务不存在')
        if action=='retry':
            if r['status'] not in ('failed','cancelled'): raise ValueError('仅失败或取消的任务可重试')
            return submit(r['kind'],json.loads(r['request']))
        if r['status']=='running':
            if (r['prompt_id'] or '').startswith('vid_'):
                if not tela.cancel(r['prompt_id']): raise ValueError('teLa 暂不能取消')
            elif not r['prompt_id'] or not comfy('/api/jobs/'+r['prompt_id']+'/cancel',{})['cancelled']:
                raise ValueError('当前处理阶段不支持取消，请等待本次操作完成')
        elif r['status']!='queued': raise ValueError('任务已经结束')
        change(job,status='cancelled',stage='已取消',end=time.time())
        return {'ok':True}

def cancelled(job):
    with db() as c: row=c.execute("SELECT status FROM jobs WHERE id=?",(job,)).fetchone()
    return row is None or row[0]=='cancelled'

def execute_graph(job,g,output_node,suffix,metrics,stage):
    change(job,stage='提交至 ComfyUI')
    pid=str(uuid.uuid4()); client=uuid.uuid4().hex
    done=threading.Event();attached=threading.Event()
    async def report():
        import aiohttp
        async with aiohttp.ClientSession() as session:
            async with session.ws_connect('http://127.0.0.1:8188/ws?clientId='+client) as ws:
                attached.set()
                while not done.is_set() and not HALT.is_set():
                    try: msg=await ws.receive(timeout=1.5)
                    except asyncio.TimeoutError: continue
                    if msg.type==aiohttp.WSMsgType.BINARY: continue
                    if msg.type!=aiohttp.WSMsgType.TEXT: return
                    event=msg.json();d=event.get('data')
                    if not isinstance(d,dict) or d.get('prompt_id')!=pid or done.is_set(): continue
                    node=g.get(str(d.get('node')),{}).get('class_type','')
                    if event['type']=='progress' and d.get('max'):
                        LIVE[job]=dict(value=d['value'],max=d['max'],label=node or '节点进度')
                    elif event['type']=='executing':
                        LIVE.pop(job,None)
                        if node: change(job,stage='ComfyUI · '+node)
    def observe():
        with contextlib.suppress(Exception): asyncio.run(report())
    threading.Thread(target=observe,daemon=True).start();attached.wait(3)
    try: return run_graph(job,g,output_node,suffix,metrics,stage,client,pid)
    finally: done.set(); LIVE.pop(job,None)

def run_graph(job,g,output_node,suffix,metrics,stage,client,pid):
    pid=comfy('/prompt',{'prompt':g,'client_id':client,'prompt_id':pid},timeout=90)['prompt_id']
    change(job,prompt_id=pid,stage=stage)
    while not HALT.wait(2):
        if cancelled(job): return
        metrics.append(GPU.copy())
        hist=comfy('/history/'+pid,timeout=90).get(pid)
        if not hist: continue
        if hist['status']['status_str']!='success':
            for event,det in hist['status'].get('messages',[]):
                if event=='execution_error':
                    raise ValueError(f"推理失败，节点 {det.get('node_type')}，{det.get('exception_type')}。请查阅本机引擎日志")
            raise ValueError('ComfyUI 执行中断')
        break
    else: raise ValueError('服务已停止')
    change(job,prompt_id=None,stage='核验输出文件')
    file=hist['outputs'][output_node]['images'][0]
    src=(OUTPUT/file['subfolder']/file['filename']).resolve()
    if file['type']!='output' or not src.is_relative_to(OUTPUT) or not src.name.startswith(job) or src.suffix!=suffix:
        raise ValueError('输出路径或格式不符合预期')
    return src

def generate(job,d,metrics):
    validate('generate',d)
    if d['engine']=='tela':
        g=tela.recipe(d); dest=ROOT/'tmp'/('render-'+job+'.mp4')
        src=tela.render(SERVICE,job,d,g,metrics,dest)
        if not src: return
        result=finish(job,d,g,src,False)
        dest.unlink(missing_ok=True)
        return result
    mod=recipe(d)
    g=compute.apply(mod.build(graph_params(d)),d)
    img=is_image(d)
    src=execute_graph(job,g,mod.OUTPUT_NODE,'.png' if img else '.mp4',metrics,'ComfyUI 生成图片' if img else 'ComfyUI 处理音视频')
    if not src: return
    return finish(job,d,g,src,img)

def finish(job,d,g,src,img):
    ref_hashes={n:assets._sha(ref_file(n)) for n in d['refs']}
    hashes={m['path']:m['sha256'] for m in LOCK if Path(m['path']).name in json.dumps(g)}
    if not img:
        info=assets._probe(src)
        if not info['has_audio'] or any(info[k]!=d[k] for k in ('width','height','frames')) or abs(info['fps']-24)>.01 or abs(info['duration']-info['audio_duration'])>.15:
            raise ValueError('输出尺寸、帧数、帧率或音轨不符合请求，已保留引擎原始输出')
    steps,sampler,scheduler=sampler_info(d)
    meta={**d,'request':d,'workflow':g,'backend':d['engine'],'version':tela.VERSION if d['engine']=='tela' else '0.48.0','torch_build':compute.BUILD if d['engine']=='comfyui' else None,'technical_pass':True,
          'kind':'image' if img else 'video','model_hashes':hashes,'ref_hashes':ref_hashes,'steps':steps,
          'sampler':sampler,'scheduler':scheduler,'reserve_vram_gb':compute.RESERVE if d['engine']=='comfyui' else None,'review':'needs_review'}
    return assets.import_take(src,meta)['id']

def relay(job,d,metrics):
    validate('master',d)
    src=assets.media_path(d['id'],'video')
    name='relay_'+job+'.mp4'
    temp=INPUT/name
    if temp.exists() or temp.resolve()!=temp: raise ValueError('暂存目录异常')
    try:
        shutil.copyfile(src,temp)
        if assets._sha(temp)!=assets.get_take(d['id'])['sha256']: raise ValueError('原片校验失败')
        if d.get('engine')=='tela':
            out=ROOT/'tmp'/('upscale-'+job+'.mp4')
            g=tela.upscale(SERVICE,job,temp,out,metrics)
            result=assets.import_master(d['id'],out,g)['id']
            out.unlink(missing_ok=True)
            return result
        import seedvr_graph
        module=seedvr_graph if d['size']=='seedvr2' else relay_graph
        g=module.build(name,'h3/'+job)
        out=execute_graph(job,g,relay_graph.OUTPUT_NODE,'.mp4',metrics,('SeedVR2' if d['size']=='seedvr2' else 'RelayVSR')+' X2 处理锁定视频')
        if not out: return
        return assets.import_master(d['id'],out,g)['id']
    finally:
        temp.unlink(missing_ok=True)

def worker():
    while not HALT.wait(.4):
        with MUTEX,db() as c:
            row=c.execute("SELECT * FROM jobs WHERE status='queued' ORDER BY created LIMIT 1").fetchone()
            if not row or CLOSING:
                if tela.PARKED and (time.monotonic()-tela.PARKED>600 or GPU.get('ram_free',0)<12288 or not tela.alive()): tela.stop()
                if tela.LEASE and not CLOSING:
                    with contextlib.suppress(Exception): tela.release(SERVICE)
                continue
            job,kind,d=row['id'],row['kind'],json.loads(row['request'])
            if (kind=='generate' or d.get('size') in ('relay','seedvr2')) and not READY: continue
            start=time.time()
            change(job,status='running',stage={'import':'分析视频','master':'高清处理与校验','generate':'检查配置'}[kind],start=start)
        take=mid=None
        metrics=[]
        try:
            if (tela.LEASE or tela.PARKED) and d.get('engine')!='tela': tela.release(SERVICE)
            if kind=='generate': take=generate(job,d,metrics)
            elif kind=='import':
                take=assets.import_take(ref_file(d['name']),{**d,'backend':'import','workflow':{'source':'local_mp4'}})['id']
            elif kind=='master':
                take=d['id']
                mid=relay(job,d,metrics) if d['size'] in ('relay','seedvr2') else assets.make_master(take,d['size'],d.get('fit','pad'))['id']
            with MUTEX:
                if not cancelled(job): change(job,status='succeeded',stage='已完成',end=time.time(),take_id=take,master_id=mid)
        except Exception as exc:
            with MUTEX:
                if not cancelled(job): change(job,status='failed',stage='失败',end=time.time(),error=str(exc)[:650])
        finally:
            LIVE.pop(job,None);LOAD_STAGE.pop(job,None)
            if tela.LEASE:
                with db() as c:
                    nxt=c.execute("SELECT request FROM jobs WHERE status='queued' ORDER BY created LIMIT 1").fetchone()
                if not nxt or json.loads(nxt[0]).get('engine')!='tela' or cancelled(job) or not take or kind!='generate':
                    try: tela.release(SERVICE,keep=bool(not nxt and kind=='generate' and take and not cancelled(job)))
                    except Exception as ex: tela.log('release error',type(ex).__name__)
            if kind=='generate':
                try:
                    with MUTEX,db() as c:
                        result=c.execute("SELECT * FROM jobs WHERE id=?",(job,)).fetchone()
                        if result: benchmark(job,d,dict(result),metrics)
                except Exception as exc:
                    with (ROOT/'logs/benchmark-errors.log').open('a',encoding='utf-8') as f:
                        print(job,type(exc).__name__,file=f)

COLUMNS='run_id,task_id,backend,backend_revision,base_sha256,adapter_sha256,precision,attention,sampler,steps,seed,width,height,frames,fps,reference_hash,cold_warm,model_load_s,encode_s,dit_s,decode_s,audio_s,write_s,total_s,peak_vram_mib,peak_ram_mib,gpu_temp_c,mem_temp_c_if_available,power_w,success,error,quality_scores,selected,output_path'.split(',')
def benchmark(job,d,r,samples):
    path=ROOT/'benchmark/results.csv'
    def peak(k): return max((row[k] for row in samples if row.get(k) is not None),default='')
    def sha(name): return next((m['sha256'] for m in LOCK if Path(m['path']).name==name),'')
    out=''
    img=is_image(d)
    if r['take_id']: out=str(assets.media_path(r['take_id'],'image' if img else 'video').relative_to(ROOT))
    steps,sampler,scheduler=sampler_info(d)
    main=recipe(d).MODEL if img else (graph.REF_MODEL if d['mode']=='ref2va' else graph.FL_MODEL)
    adapters={**graph.ADAPTERS,**piflow_graph.ADAPTERS,**compute.ANY}
    if d['preset']=='any4w4': main=compute.FILES['w4a8']
    if d['preset']=='singularity': main=compute.FILES['singularity']
    adapters.update({k:compute.FILES[k] for k in compute.FUSION})
    adapters.update(singularity=graph.ADAPTERS['ref4'],any4int8=compute.ANY['any4'],any4w4=compute.ANY['any4'])
    data=dict(run_id=job,task_id=d['mode'],backend=d.get('engine','comfyui'),backend_revision=tela.VERSION if d.get('engine')=='tela' else '0.48.0/'+compute.BUILD,
              base_sha256=sha(main),
              adapter_sha256=sha(adapters.get(d['preset'])),precision='BF16' if d['preset']=='zimage' else 'W4A8' if d['preset']=='any4w4' else 'INT8 ConvRot',attention=d.get('attention','pytorch'),
              sampler=sampler,steps=steps,seed=d['seed'],width=d['width'],
              height=d['height'],frames=d.get('frames',''),fps='' if img else 24,total_s=round(r['end']-r['start'],3),
              peak_vram_mib=peak('used'),peak_ram_mib=peak('ram_used'),gpu_temp_c=peak('temp'),
              power_w=peak('power'),success=r['status']=='succeeded',error=r['error'],output_path=out)
    if r['take_id']:
        take=assets.get_take(r['take_id']);wf=take.get('workflow',{})
        data.update(cold_warm=wf.get('cache','') if d.get('engine')=='tela' else '',
                    reference_hash='|'.join(take.get('ref_hashes',{}).values()))
    with path.open('a',encoding='utf-8-sig',newline='') as f:
        writer=csv.DictWriter(f,fieldnames=COLUMNS)
        if not f.tell(): writer.writeheader()
        writer.writerow(data)
