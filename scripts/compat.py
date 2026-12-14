"""Reversible fix for ComfyUI 0.48.0 / comfy-kitchen 0.2.43 / torch cu126."""
import hashlib, sys, zipfile
from pathlib import Path
root=Path(__file__).resolve().parents[1]
relative='comfy/ldm/modules/attention.py'
f=root/'engines/comfyui'/relative
with zipfile.ZipFile(root/'cache/comfy.zip') as z: original=z.read('ComfyUI-0.48.0/'+relative)
if hashlib.sha256(original).hexdigest()!='f9d2fcb2748a1dc9ea711f9d58a6c844c321ab75f85e897b5171cf0f0a615031':
    raise ValueError('Unexpected source. No changes.')
before=b'COMFY_KITCHEN_INT8_ATTENTION_IS_AVAILABLE = comfy_kitchen.int8_attention_is_available()'
after=b"""# Local H3: CK's direct attention API ignores the backend disable in comfy.quant_ops.
# Match its CUDA version guard. Keep PyTorch SDPA when the extension lacks driver support.
_CK_ATTN_RUNTIME_OK = torch.version.cuda is None or int(torch.version.cuda.split('.')[0]) >= 13
COMFY_KITCHEN_INT8_ATTENTION_IS_AVAILABLE = _CK_ATTN_RUNTIME_OK and comfy_kitchen.int8_attention_is_available()"""
patched=original.replace(before,after).replace(b'if comfy_kitchen.sol_attn_is_available(',b'if _CK_ATTN_RUNTIME_OK and comfy_kitchen.sol_attn_is_available(')
if f.read_bytes() not in (original,patched): raise ValueError('Unexpected edits. No changes.')
content=original if '--undo' in sys.argv else patched
if content!=f.read_bytes():
    tmp=f.with_suffix('.h3tmp')
    tmp.write_bytes(content)
    tmp.replace(f)
print(f.name,hashlib.sha256(content).hexdigest())
