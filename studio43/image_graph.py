"""MiniMax-H3-Image native PNG workflows for ComfyUI 0.48.0."""

from pathlib import PureWindowsPath

if __package__:
    from .graph import TEXT_ENCODER, _integer, _relative
else:
    from graph import TEXT_ENCODER, _integer, _relative


MODEL = "minimax_h3_image_pruned_int8_convrot.safetensors"
VAE = "minimax_h3_image_vae_fp16.safetensors"
OUTPUT_NODE = "9"
STEPS = 6
SAMPLER = "euler"
SCHEDULER = "simple"
CFG = 1.0


def build(req: dict) -> dict:
    """Return the node map for a local /prompt call. Keep the original prompt."""
    mode = req.get("mode")
    refs = req.get("refs", [])
    if mode not in ("t2i", "edit") or not isinstance(refs, (list, tuple)):
        raise ValueError("请选择文生图或图片编辑，并按顺序提供图片")
    if mode == "t2i" and refs:
        raise ValueError("文生图不接收参考图，请改用图片编辑")
    if mode == "edit" and not 1 <= len(refs) <= 16:
        raise ValueError("图片编辑需要 1 至 16 张图片，第一张是原图")
    prompt = req.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise ValueError("请填写图片提示词")
    width = _integer(req, "width", 32, 16384)
    height = _integer(req, "height", 32, 16384)
    if width % 32 or height % 32:
        raise ValueError("图片宽高必须是 32 的倍数")
    seed = _integer(req, "seed", 0, 2**64 - 1)
    prefix = _relative(req.get("prefix", "h3/MiniMax_H3_Image"))

    graph = {}

    def add(node_id, name, **inputs):
        graph[str(node_id)] = {"class_type": name, "inputs": inputs}
        return [str(node_id), 0]

    model = add(1, "UNETLoader", unet_name=MODEL, weight_dtype="default")
    clip = add(2, "CLIPLoader", clip_name=TEXT_ENCODER, type="minimax", device="default")
    vae = add(3, "VAELoader", vae_name=VAE)
    images = {}
    for index, name in enumerate(refs, 1):
        path = _relative(name)
        if PureWindowsPath(path).suffix.lower() not in {".png", ".jpeg", ".jpg", ".webp"}:
            raise ValueError(f"第 {index} 张图片必须为 PNG、JPEG 或 WebP")
        images[f"images.image_{index}"] = add(100 + index, "LoadImage", image=path)

    positive = add(5, "MiniMaxH3ImageConditioning", clip=clip, vae=vae, prompt=prompt,
                   width=width, height=height, **images)
    negative = add(6, "ConditioningZeroOut", conditioning=positive)
    samples = add(7, "KSampler", model=model, positive=positive, negative=negative,
                  latent_image=[positive[0], 1], seed=seed, steps=STEPS, cfg=CFG,
                  sampler_name=SAMPLER, scheduler=SCHEDULER, denoise=1.0)
    decoded = add(8, "VAEDecode", samples=samples, vae=vae)
    add(OUTPUT_NODE, "SaveImage", images=decoded, filename_prefix=prefix)
    return graph
