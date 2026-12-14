"""Dense pi-H3 1.5 DWD branch. Matches ComfyUI-piFlow v1.4.3."""

if __package__:
    from . import graph
else:
    import graph


OUTPUT_NODE = graph.OUTPUT_NODE
STEPS = {"pi2": 2, "pi4": 4}
ADAPTERS = {
    preset: f"pi_h3_1_5_{steps}step_dwd_adapter_int8_convrot.safetensors"
    for preset, steps in STEPS.items()
}
SAMPLER = "euler"
SCHEDULER = "pi-Flow Scheduler"


def build(req: dict) -> dict:
    """Return a /prompt node map, sharing FL2VA input, audio and output with graph.build."""
    preset = req.get("preset")
    if preset not in ("pi2", "pi4") or req.get("mode") not in ("t2v", "i2v", "fl2va"):
        raise ValueError("pi-H3 1.5 仅支持文生、图生或首尾帧视频，请选择 2 步或 4 步预设")

    nodes = graph.build({**req, "preset": "base"})
    by_type = {node["class_type"]: key for key, node in nodes.items()}
    adapter_id, shift_id = "150", "151"
    if adapter_id in nodes or shift_id in nodes:
        raise ValueError("原生工作流节点编号已更新，请重新核对 pi-H3 工作流")
    nodes[adapter_id] = {
        "class_type": "Load LakonLab Adapter",
        "inputs": {"model": [by_type["UNETLoader"], 0], "adapter_name": ADAPTERS[preset],
                   "adapter_strength": 1.0},
    }
    nodes[shift_id] = {
        "class_type": "MiniMaxH3SigmaShift",
        "inputs": {"model": [adapter_id, 0], "shift_video": 12.0, "shift_audio": 3.0},
    }
    # Bypass the sparse attention stage. Both paths must receive the same shifted model.
    nodes[by_type["BasicGuider"]]["inputs"]["model"] = [shift_id, 0]
    nodes[by_type["KSamplerSelect"]]["inputs"]["sampler_name"] = SAMPLER
    nodes[by_type["BasicScheduler"]] = {
        "class_type": SCHEDULER,
        "inputs": {"model": [shift_id, 0], "steps": STEPS[preset], "min_raw_t": 0.0,
                   "max_raw_t": 1.0, "final_step_size_scale": 0.5},
    }
    # DWD reads pixels attached by the final sampler step, not a video VAE latent.
    nodes[by_type["VAEDecode"]] = {
        "class_type": "DWD Decode",
        "inputs": {"samples": [by_type["SamplerCustomAdvanced"], 0]},
    }
    return nodes
