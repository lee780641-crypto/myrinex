"""CPU checks for candidate routing and local workflow construction."""
import sys, json
from check import ROOT
sys.path.insert(0,str(ROOT/'studio43'))
import graph, compute, backend, seedvr_graph, tela_adapter
from unittest.mock import patch

available=dict.fromkeys(compute.STEPS,True)
available.update(int8=True,seedvr2=True)
def request(p):
    multi=p in compute.REF_EXTRA
    return dict(mode='ref2va' if multi else 't2v',preset=p,engine='comfyui' if multi else 'tela',
                width=864,height=480,frames=124,seed=20261212,refs=['h3_'+'a'*32+'.png'] if multi else [],prompt='湖面')
with patch.object(backend,'ff_ready',return_value=True),patch.object(tela_adapter,'EXE') as exe,patch.object(backend,'model_state',return_value=([],available)),patch.object(backend,'ref_file',return_value=ROOT/'benchmark/ref-0.png'):
    exe.is_file.return_value=True
    for p in [*compute.REF_EXTRA,*compute.BRANCH]:
        d=request(p)
        backend.validate('generate',d)
        assert (d['sampler'],d['shift'],d['audio_shift'])==('euler',12,3)
        if p in compute.REF_EXTRA:
            g=compute.apply(graph.build(backend.graph_params(d)),d)
            assert g['124']['inputs']['steps']==compute.REF_EXTRA[p]
            assert g['123']['inputs']['sampler_name']=='euler'
            assert g['134']['inputs']['lora_name']==(graph.ADAPTERS['ref4'] if p=='singularity' else compute.FILES[p])
            assert g['127']['inputs']['unet_name']==(compute.FILES[p] if p=='singularity' else graph.REF_MODEL)
            assert len([n for n in g.values() if n['class_type']=='LoraLoaderModelOnly'])==1
        else:
            g=tela_adapter.recipe(d)
            args=g['start']
            assert ('dit=w4a8' in args)==(p=='any4w4')
            assert args[args.index('--checkpoint')+1]==(compute.FILES['w4a8'] if p=='any4w4' else graph.FL_MODEL)
            assert args[args.index('--lora')+1]==compute.ANY['any4']+':1.0:branch'
            assert 'text=int8' in args and '--dwd-adapter' not in args
        for k,v in [('steps',6),('sampler','res_multistep'),('shift',10),('engine','tela' if d['engine']=='comfyui' else 'comfyui')]:
            try:backend.validate('generate',{**d,k:v})
            except ValueError:pass
            else:raise AssertionError((p,k,v))
        print('PASS',p)
g=seedvr_graph.build('demo.mp4','h3/demo')
assert g['104']['class_type']=='SeedVR2PostProcessing' and g['105']['inputs']['images']==['104',0]
assert g['6']['inputs']['negative']==['5',1]
assert not any('RelayVSR' in n['class_type'] for n in g.values())
print('PASS SeedVR2 native graph')
