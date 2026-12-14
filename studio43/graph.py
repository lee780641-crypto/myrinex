"""MiniMax H3 native API graphs for the local ComfyUI 0.48.0 backend."""

import re
from pathlib import PureWindowsPath


FL_MODEL = "minimax_h3_fl2va_pruned_int8_convrot.safetensors"
REF_MODEL = "minimax_h3_ref2va_pruned_int8_convrot.safetensors"
TEXT_ENCODER = "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"
VIDEO_VAE = "minimax_h3_video_vae_int8_convrot.safetensors"
AUDIO_VAE = "minimax_h3_audio_vae_fp32.safetensors"
ADAPTERS = {
    "turbo8": "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",
    "ref4": "minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors",
}
STEPS = {"base": 20, "turbo8": 8, "ref4": 4}
MEDIA = {
    "image": {".png", ".jpeg", ".jpg", ".webp", ".bmp"},
    "video": {".mp4", ".mkv", ".mov", ".webm", ".m4v"},
    "audio": {".wav", ".flac", ".mp3", ".m4a", ".ogg", ".opus", ".aac"},
}
OUTPUT_NODE = "92"


def _relative(name: str) -> str:
    """Allow relative input filenames and output prefixes, without Comfy annotations."""
    if isinstance(name, str):
        name = name.replace("\\", "/")
        parts = name.split("/")
        if all(re.fullmatch(r"[\w .()-]+", part)
               and not part.endswith((" ", "."))
               and not PureWindowsPath(part).is_reserved()
               for part in parts):
            return name
    raise ValueError("请使用工作区内的相对文件名，不含特殊符号或上级路径")


def _integer(req, key, low, high):
    value = req.get(key)
    if isinstance(value, str) and value.isascii() and value.isdigit():
        value = int(value)
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{key} 必须是 {low} 至 {high} 之间的整数")
    return value


def build(req: dict) -> dict:
    """Return a node map for POST /prompt. No inference, model loading or I/O."""
    mode = req.get("mode")
    preset = req.get("preset", "base")
    is_ref = mode == "ref2va"
    refs = req.get("refs", [])
    if not isinstance(refs, (list, tuple)):
        raise ValueError("参考素材必须按顺序列出")
    if is_ref:
        if not 1 <= len(refs) <= 15:
            raise ValueError("多模态参考至少需要一份素材，最多 9 张图片、3 段视频、3 段音频")
    elif mode not in ("t2v", "i2v", "fl2va") or len(refs) != {"t2v": 0, "i2v": 1, "fl2va": 2}[mode]:
        raise ValueError("文生视频无需素材，图生视频需要首帧，首尾帧模式需要两张图片")
    if preset not in ("base", "ref4" if is_ref else "turbo8"):
        raise ValueError("当前任务与采样预设不匹配")
    prompt = req.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise ValueError("请填写视频提示词")
    width = _integer(req, "width", 32, 16384)
    height = _integer(req, "height", 32, 16384)
    frames = _integer(req, "frames", 5, 3600)
    seed = _integer(req, "seed", 0, 2**64 - 1)
    if width % 32 or height % 32:
        raise ValueError("H3 画面宽高必须是 32 的倍数")
    if frames % 17 != 5 or req.get("fps", 24) != 24:
        raise ValueError("H3 工作流固定每秒 24 帧，帧数须满足 17k+5")
    prefix = _relative(req.get("prefix", "video/MiniMax_H3"))

    graph = {}

    def add(node_id, name, **inputs):
        graph[str(node_id)] = {"class_type": name, "inputs": inputs}
        return [str(node_id), 0]

    base = add(127, "UNETLoader", unet_name=REF_MODEL if is_ref else FL_MODEL, weight_dtype="default")
    clip = add(128, "CLIPLoader", clip_name=TEXT_ENCODER, type="minimax", device="default")
    vae = add(119, "VAELoader", vae_name=VIDEO_VAE)
    audio_vae = add(120, "VAELoader", vae_name=AUDIO_VAE)
    model = base
    if preset in ADAPTERS:
        model = add(134, "LoraLoaderModelOnly", model=base, lora_name=ADAPTERS[preset], strength_model=1.0)

    condition = dict(clip=clip, vae=vae, prompt=prompt, width=width, height=height, length=frames)
    if is_ref:
        condition.update(audio_vae=audio_vae, ref_image_size="match")
    counts = {"image": 0, "video": 0, "audio": 0}
    for i, raw in enumerate(refs):
        path = _relative(raw)
        ext = PureWindowsPath(path).suffix.lower()
        kind = next((k for k, exts in MEDIA.items() if ext in exts), None)
        if not kind or (not is_ref and kind != "image"):
            raise ValueError(f"第 {i + 1} 份素材的格式不适用于当前任务")
        a = 200 + 2 * i
        if not is_ref:
            # The native first-frame path stretches its input. Fit by center crop first.
            source = add(a, "LoadImage", image=path)
            condition[("first_frame", "last_frame")[i]] = add(
                a + 1, "ImageScale", image=source, width=width, height=height,
                upscale_method="lanczos", crop="center")
            continue
        n = counts[kind]
        if n >= (9 if kind == "image" else 3):
            raise ValueError("参考上限为 9 张图片、3 段视频和 3 段独立音频")
        counts[kind] += 1
        if kind == "image":
            condition[f"ref_images.ref_image_{n}"] = add(a, "LoadImage", image=path)
        elif kind == "audio":
            condition[f"ref_audios.ref_audio_{n}"] = add(a, "LoadAudio", audio=path)
        else:
            source = add(a, "LoadVideo", file=path)
            decoded = add(a + 1, "GetVideoComponents", video=source)
            condition[f"ref_videos.ref_video_{n}"] = decoded
            condition[f"ref_video_audios.ref_video_audio_{n}"] = [decoded[0], 1]

    positive = add(131, "MiniMaxH3ReferenceToVideo" if is_ref else "MiniMaxH3ImageToVideo", **condition)
    noise = add(129, "RandomNoise", noise_seed=seed)
    guider = add(126, "BasicGuider", model=model, conditioning=positive)
    sampler = add(123, "KSamplerSelect", sampler_name="res_multistep")
    sigmas = add(124, "BasicScheduler", model=base if is_ref else model,
                 scheduler="simple", steps=STEPS[preset], denoise=1.0)
    av = add(125, "SamplerCustomAdvanced", noise=noise, guider=guider, sampler=sampler,
             sigmas=sigmas, latent_image=[positive[0], 1])
    images = add(122, "VAEDecode", samples=av, vae=vae)
    audio = add(121, "VAEDecodeAudio", samples=av, vae=audio_vae)
    video = add(130, "CreateVideo", images=images, audio=audio, fps=24.0, bit_depth=8, color_space="sRGB")
    # ComfyUI 0.48 uses nested DynamicCombo keys on the wire.
    add(OUTPUT_NODE, "SaveVideo", video=video, filename_prefix=prefix, format="mp4",
        **{"format.codec": "h264", "format.codec.encoding": "re-encode",
           "format.codec.encoding.crf": 16.0})
    return graph
