"""Read-only plan. Never installs packages, contacts a model host or runs a GPU workload."""
import csv, json, os, platform, re, shutil, socket, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCK = json.loads((ROOT / "versions.lock").read_text("utf8"))
MODELS = [m for n in ("h3", "tela", "p1") for m in
          json.loads((ROOT / "models/manifests" / (n + ".json")).read_text("utf-8-sig"))]
GROUPS = {}
for m in MODELS:
    GROUPS.setdefault(m["phase"], []).append(m)
SHARED = [m for m in GROUPS["base"] if not m["path"].startswith("diffusion_models/")]
ENC = [m for m in SHARED if m["path"].startswith("text_encoders/")]
def group(*keys):
    return [m for k in keys for m in GROUPS[k]]

PROFILES = {
    "zimage": group("zimage"), "image": ENC + group("image"),
    "base": group("base"), "video": group("base", "turbo"),
    "ref": SHARED + group("ref"), "pi": group("base", "pi"),
    "relay": group("relay"), "seedvr2": group("seedvr2"),
    "tela": group("base", "turbo", "tela"),
    "any4": group("base", "tela") + [m for m in group("anyflow") if "t2va" in m["path"]],
    "anyref": SHARED + group("ref", "tela") + [m for m in group("anyflow") if "ref2va" in m["path"]]
}
PROFILES["w4a8"] = PROFILES["any4"] + group("w4a8")
for key in ("fusion4", "fusion4lite", "fusion8", "fusion8lite", "singularity"):
    PROFILES[key] = PROFILES["ref"] + group(key)

def selection(names):
    return list({m["path"]: m for n in names for m in PROFILES[n]}.values())

def url(m):
    return "https://huggingface.co/{repo}/resolve/{revision}/".format(**m) + m.get("source_path", m["path"])

def needed(m):
    f = ROOT / "models" / m["path"]
    # Estimate only. A matching size never replaces the installer's hash check.
    if f.is_file() and f.stat().st_size == m["bytes"]:
        return 0
    part = f.with_suffix(".safetensors.part")
    return max(0, m["bytes"] - (part.stat().st_size if part.is_file() else 0))

def busy_ports():
    result = []
    for port in (8197, 8188, 8765):
        with socket.socket() as s:
            s.settimeout(0.3)
            if s.connect_ex(("127.0.0.1", port)) == 0:
                result.append(port)
    return result

def read(args):
    try:
        return subprocess.check_output(args, timeout=12, stderr=subprocess.DEVNULL,
                                       encoding="utf8", errors="replace").strip()
    except (OSError, subprocess.SubprocessError):
        return ""

def hardware():
    cards = []
    raw = read(["nvidia-smi","--query-gpu=name,memory.total,memory.free,driver_version,compute_cap",
                "--format=csv,noheader,nounits"])
    for row in csv.reader(raw.splitlines(), skipinitialspace=True):
        if len(row)==5 and row[1].isdigit() and row[2].isdigit():
            cards.append(dict(name=row[0], vram_mib=int(row[1]), free_mib=int(row[2]),
                              driver=row[3], capability=row[4]))
    match = re.search(r"CUDA (?:UMD )?Version:\s*([0-9.]+)", read(["nvidia-smi"]))
    ram = None
    if os.name == "nt":
        import ctypes
        buf = (ctypes.c_ulonglong*8)()
        buf[0] = 64
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(buf):
            ram = round(buf[1]/2**30, 1)
    elif hasattr(os, "sysconf"):
        try:
            ram = round(os.sysconf("SC_PAGE_SIZE")*os.sysconf("SC_PHYS_PAGES")/2**30, 1)
        except (OSError, ValueError):
            pass
    return dict(os=platform.system(), arch=platform.machine(), cpu=platform.processor(),
                threads=os.cpu_count(), ram_gib=ram, python=platform.python_version(),
                volume_free_gb=round(shutil.disk_usage(ROOT).free/1e9, 1), cards=cards,
                driver_cuda=match[1] if match else None, occupied_ports=busy_ports())

def options(hw):
    choices = ["preview"]
    if hw["os"]!="Windows" or hw["arch"].lower() not in ("amd64","x86_64") or not hw["cards"]:
        return choices
    if tuple(map(int,(hw.get("driver_cuda") or "0.0").split("."))) < (12,6):
        return choices
    vram=hw["cards"][0]["vram_mib"]
    ram=hw["ram_gib"] or 0
    candidates=[]
    if vram>=12000 and ram>=32:
        candidates.append(("image_trial", ["zimage"]))
    if vram>=20000 and ram>=64:
        candidates += [("edit",["image"]), ("video",["video"]), ("multi_reference",["ref"])]
    if vram>=24000 and ram>=64:
        candidates += [("studio",["video","ref","image","zimage"])]
        if tuple(map(int,(hw.get("driver_cuda") or "0.0").split("."))) >= (13,4):
            candidates += [("fast_video",["pi","any4"])]
    for name, profiles in candidates:
        files=selection(profiles)
        gb=round(sum(map(needed,files))/1e9,2)
        if hw["volume_free_gb"]>=gb+30:
            choices.append(dict(name=name, profiles=profiles, estimated_new_gb=gb))
    return choices

STAGES = ("hardware","choose","extend","confirm","install","verify")
PLAN_IDS = {"preview","image_trial","edit","video","multi_reference","studio","fast_video"}

def guide(path=ROOT / "onboarding/guide.zh-CN.json"):
    obj=json.loads(path.read_text("utf-8-sig"))
    if set(obj)!={"schema_version","title","intro","steps","plans"}:
        raise ValueError("Unexpected onboarding keys")
    if obj.get("schema_version") != 1 or [x["id"] for x in obj["steps"]]!=list(STAGES):
        raise ValueError("Unexpected onboarding schema or stage order")
    if set(obj["plans"])!=PLAN_IDS:
        raise ValueError("Plan labels and detector disagree")
    fields=[obj.get("title"), obj.get("intro"), *obj["plans"].values()]
    for s in obj["steps"]:
        if set(s)-{"id","title","body","question"}:
            raise ValueError("Only plain text and stage IDs belong in onboarding")
        fields.extend([s.get("title"),s.get("body")])
        if s["id"] in ("choose","extend","confirm") or "question" in s:
            fields.append(s.get("question"))
    if not all(isinstance(x,str) and x.strip() and len(x)<=1000 for x in fields):
        raise ValueError("Missing or invalid onboarding text")
    if "模型与设备" not in obj["steps"][4]["body"]:
        raise ValueError("Keep the model progress panel in the installation step")
    return obj

if __name__ == "__main__":
    if sys.argv[1:]==["--check-guide"]:
        guide()
        print("OK onboarding v1")
        sys.exit(0)
    if sys.argv[1:]==["--guide"]:
        h=hardware()
        print(json.dumps(dict(guide=guide(), hardware=h, candidates=options(h)),ensure_ascii=False,indent=2))
        sys.exit(0)
    if sys.argv[1:]:
        names=sys.argv[1:]
        if not set(names)<=set(PROFILES):
            raise SystemExit("Profiles: "+" ".join(PROFILES))
        files=selection(names)
        print(json.dumps(dict(files=[dict(path=m["path"],bytes=m["bytes"],url=url(m),
                          license=m["license"],sha256=m["sha256"]) for m in files],
                          estimated_new_gb=round(sum(map(needed,files))/1e9,3)),indent=2))
    else:
        h=hardware()
        print(json.dumps(dict(hardware=h, candidates=options(h), profiles=list(PROFILES),
             notice="Capacity estimates only. Review driver, licenses, available memory, additional models and user choice before setup."), indent=2))
