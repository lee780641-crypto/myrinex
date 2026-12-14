"""Native Z-Image Turbo text-to-image graph for ComfyUI 0.48.0."""

if __package__:
    from .graph import _integer, _relative
else:
    from graph import _integer, _relative


MODEL = "z_image_turbo_bf16.safetensors"
TEXT_ENCODER = "qwen_3_4b.safetensors"
VAE = "ae.safetensors"
STEPS = 8
CFG = 1.0
SHIFT = 3.0
SAMPLER = "res_multistep"
SCHEDULER = "simple"
OUTPUT_NODE = "9"


def build(req: dict) -> dict:
    """Expand the bundled image_z_image_turbo subgraph into /prompt node IDs."""
    if req.get("mode") != "t2i" or req.get("preset") != "zimage":
        raise ValueError("Z-Image Turbo 仅支持文生图")
    refs = req.get("refs", [])
    if not isinstance(refs, (list, tuple)) or refs:
        raise ValueError("Z-Image Turbo 文生图不接收参考素材")
    prompt = req.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise ValueError("请填写图片提示词")
    width = _integer(req, "width", 16, 16384)
    height = _integer(req, "height", 16, 16384)
    if width % 16 or height % 16:
        raise ValueError("Z-Image Turbo 图片宽高必须是 16 的倍数")
    seed = _integer(req, "seed", 0, 2**64 - 1)
    prefix = _relative(req.get("prefix", "h3/zimage"))
    graph = {}

    def add(node_id, name, **inputs):
        graph[str(node_id)] = {"class_type": name, "inputs": inputs}
        return [str(node_id), 0]

    base = add(28, "UNETLoader", unet_name=MODEL, weight_dtype="default")
    clip = add(30, "CLIPLoader", clip_name=TEXT_ENCODER, type="lumina2", device="default")
    vae = add(29, "VAELoader", vae_name=VAE)
    model = add(11, "ModelSamplingAuraFlow", model=base, shift=SHIFT, sampling="flow")
    positive = add(27, "CLIPTextEncode", clip=clip, text=prompt)
    negative = add(33, "ConditioningZeroOut", conditioning=positive)
    latent = add(13, "EmptySD3LatentImage", width=width, height=height, batch_size=1)
    samples = add(3, "KSampler", model=model, positive=positive, negative=negative,
                  latent_image=latent, seed=seed, steps=STEPS, cfg=CFG,
                  sampler_name=SAMPLER, scheduler=SCHEDULER, denoise=1.0)
    decoded = add(8, "VAEDecode", samples=samples, vae=vae)
    add(OUTPUT_NODE, "SaveImage", images=decoded, filename_prefix=prefix)
    return graph
