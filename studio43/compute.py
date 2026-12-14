"""Validated generator choices. Stored requests always name the actual engine and precision."""
from pathlib import Path
import json, math, os, sys, importlib.metadata as metadata
import graph, image_graph, piflow_graph
ROOT=Path(__file__).resolve().parents[1]
CFG=ROOT/'versions/compute.json'
BUILD=metadata.version('torch')
INT8='qwen3vl_32b_minimax_h3_int8_convrot.safetensors'
ANY={'any4':'anyflow2_h3_t2va_33b_4step_bf16.safetensors','anyref':'anyflow2_h3_ref2va_33b_4step_bf16.safetensors'}
P1=json.loads((ROOT/'models/manifests/p1.json').read_text('utf8'))
FILES={m['phase']:Path(m['path']).name for m in P1}
FUSION={m['phase']:m['steps'] for m in P1 if m['phase'].startswith('fusion')}
REF_EXTRA={**FUSION,'singularity':4}
BRANCH={'any4int8','any4w4'}
STEPS={**REF_EXTRA,'any4int8':4,'any4w4':4,'any4':4,'anyref':4,**graph.STEPS,**piflow_graph.STEPS,'image':6,'zimage':8}

def settings():
    try:
        reserve=json.loads(CFG.read_text('utf-8'))['reserve']
        if type(reserve) is int and 2<=reserve<=8: return reserve
    except (OSError,ValueError,KeyError,TypeError): pass
    return 3
RESERVE=settings()
def set_reserve(value):
    if type(value) is not int or not 2<=value<=8: raise ValueError('桌面显存保留量须为 2–8 GiB 的整数')
    tmp=CFG.with_suffix('.new'); tmp.write_text(json.dumps(dict(reserve=value)),'utf8'); os.replace(tmp,CFG)
    return {'reserve':value}

def defaults(p,engine):
    pi=p in piflow_graph.STEPS
    sampler=('piflow' if pi else 'euler' if p in ('turbo8','any4','anyref',*BRANCH) else 'res_multistep') if engine=='tela' else ('euler' if pi or p=='image' or p in REF_EXTRA else 'res_multistep')
    return dict(steps=STEPS[p],sampler=sampler,shift=6 if engine=='tela' and p=='turbo8' else 12,audio_shift=3,
                precision='bf16' if p=='zimage' else 'int8' if engine=='tela' else 'nvfp4',
                attention='spark' if p in ANY else 'dense' if engine=='tela' else 'pytorch',budget='auto')
def stock(d):
    return all(d.get(k,v)==v for k,v in defaults(d['preset'],d.get('engine','comfyui')).items())

def validate(d,ck,int8,tela_ready,sparse=False):
    p=d['preset']; engine=d.setdefault('engine','comfyui')
    if engine not in ('comfyui','tela') or p not in STEPS: raise ValueError('无效引擎或预设')
    native=engine=='tela'; pi=p in piflow_graph.STEPS; image=p in ('image','zimage')
    if native and (image or not tela_ready): raise ValueError('teLa 视频引擎或所需 INT8 编码器暂不可用')
    if p in REF_EXTRA and (native or d['mode']!='ref2va'): raise ValueError('该预设只支持 ComfyUI 多参考')
    if p in BRANCH and (not native or d['mode']!='t2v'): raise ValueError('量化对照仅支持 teLa 文生视频')
    if p in ANY and (not native or d['mode']!=('ref2va' if p=='anyref' else 't2v')): raise ValueError('AnyFlow 仅支持对应 teLa 模式')
    if pi and d['mode']!='t2v': raise ValueError('当前 pi-H3 工作台适配仅开放文生视频')
    base=defaults(p,engine)
    for key,v in base.items(): d.setdefault(key,v)
    if d['precision'] not in ([base['precision']] if native or p=='zimage' else ['int8','nvfp4']): raise ValueError('精度和引擎不匹配')
    if d['precision']=='int8' and not int8: raise ValueError('INT8 编码器尚未校验通过')
    if d['attention'] not in (['dense','spark'] if native else ['pytorch']+(['ck'] if ck and not image else [])+(['spark','sol'] if sparse and not image else [])): raise ValueError('当前运行时不支持该注意力实现')
    if d['budget'] not in (['auto','18gb','20gb','22gb'] if native else ['auto']): raise ValueError('当前引擎不支持此显存预算')
    if d['sampler'] not in ([base['sampler']] if pi or image or p in ANY or p in REF_EXTRA or p in BRANCH else ['euler','res_multistep']): raise ValueError('采样器与预设不匹配')
    if type(d['steps']) is not int or not 1<=d['steps']<=40 or (p!='base' and d['steps']!=base['steps']) or (p=='base' and d['steps']<4): raise ValueError('步数与模型不匹配')
    for key in ('shift','audio_shift'):
        v=d[key]
        if type(v) not in (int,float) or not math.isfinite(v) or not .01<=v<=100 or (image or pi or p in ANY or p in BRANCH or p in REF_EXTRA) and v!=base[key]: raise ValueError('Shift 超出范围或该模型已固定 Shift')
    if not image and d.get('fps',24)!=24: raise ValueError('仅支持原生 24 FPS')
    if native and d['prompt'].lstrip().startswith('@'): raise ValueError('teLa 不接受 @ 文件提示词，请直接输入文字')

def apply(g,d):
    p=d['preset']
    if p in REF_EXTRA:
        if p=='singularity': g['127']['inputs']['unet_name']=FILES[p]
        else: g['134']['inputs']['lora_name']=FILES[p]
    if d['precision']=='int8':
        for n in g.values():
            if n['class_type']=='CLIPLoader': n['inputs']['clip_name']=INT8
    if d['preset'] in ('image','zimage'): return g
    if d['preset'] not in piflow_graph.STEPS:
        g['123']['inputs']['sampler_name']=d['sampler']; g['124']['inputs']['steps']=d['steps']
        if (d['shift'],d['audio_shift'])!=(12,3):
            g['161']={'class_type':'MiniMaxH3SigmaShift','inputs':dict(model=g['126']['inputs']['model'],shift_video=d['shift'],shift_audio=d['audio_shift'])}
            for k in ('124','126'): g[k]['inputs']['model']=['161',0]
    if d['attention'] in ('spark','sol'):
        method={'selection':'spark-attn','selection.keep_percent':20.0} if d['attention']=='spark' else {'selection':'sol-attn','selection.tau':1.3}
        g['163']={'class_type':'BlockSparseAttention','inputs':dict(model=g['126']['inputs']['model'],start_percent=0.0,end_percent=1.0,dense_blocks='',min_tokens=12288,extra_tokens=256,sink_conditioning='exact_kv_and_rows',verbose=True,**method)}
        g['126']['inputs']['model']=['163',0]
    if d['attention']=='ck':
        g['162']={'class_type':'ModelAttentionBackend','inputs':{'model':g['126']['inputs']['model'],'attention':'comfy kitchen attention'}}
        g['126']['inputs']['model']=['162',0]
    return g
