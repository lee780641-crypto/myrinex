# Run only after checking all queues and closing competing GPU workloads.
from plan import ROOT, busy_ports
import json, os, sys, time
if busy_ports():
    raise SystemExit('Occupied ports. Keep existing services intact.')
import torch, torchvision, comfy_kitchen as ck
runtime=sys.argv[1]
expected={'cu126':'12.6','cu130':'13.0'}[runtime]
if torch.version.cuda!=expected or not torch.cuda.is_available():
    raise RuntimeError('PyTorch CUDA build or GPU incompatible')
x=torch.full((1024,1024),0.5,device='cuda',dtype=torch.float16);y=x@x;torch.cuda.synchronize();assert y.amin().item()==y.amax().item()==256
r=dict(torch=torch.__version__,torchvision=torchvision.__version__,cuda=torch.version.cuda,gpu=torch.cuda.get_device_name(),archs=torch.cuda.get_arch_list(),capability=torch.cuda.get_device_capability(),fp16_matmul='passed',time=time.time())
q=torch.randn((1,2,2048,128),device='cuda',dtype=torch.bfloat16)
for name,fn in [('sdpa',lambda:torch.nn.functional.scaled_dot_product_attention(q,q,q)),('ck',lambda:ck.int8_attention(q,q,q)),('sol',lambda:ck.sol_attn(*([q.transpose(1,2).contiguous()]*3),tau=1.3)),('spark',lambda:ck.sol_attn(*([q.transpose(1,2).contiguous()]*3),topk_ratio=.2,key_order_from=0))]:
    if runtime=='cu126' and name!='sdpa':continue
    try:
        if name=='ck': assert ck.int8_attention_is_available(q.device),'INT8 CUDA kernel unavailable'
        if name in ('sol','spark'):assert ck.sol_attn_is_available(q.device),'sparse CUDA kernel unavailable'
        out=fn();torch.cuda.synchronize();assert torch.isfinite(out).all().item() and out.numel()==q.numel();r[name]='passed'
    except Exception as e:r[name]=str(e)[:275]
assert r['sdpa']=='passed'

print(r,flush=True)
dest=ROOT/'logs'/('gpu-cu130.json' if runtime=='cu130' else 'gpu-ready.json')
tmp=dest.with_suffix('.tmp')
tmp.write_text(json.dumps(r,indent=2),'utf8')
os.replace(tmp,dest)
