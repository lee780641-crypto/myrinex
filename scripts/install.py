"""Assisted fresh Win64 install. Review selection and licenses before --confirmed."""
import argparse, hashlib, json, os, re, shutil, subprocess, sys, tempfile, time, zipfile
from pathlib import Path
from urllib.request import build_opener, ProxyHandler
from plan import ROOT, LOCK, PROFILES, selection, hardware, needed, url, guide, busy_ports

CACHE = ROOT / "cache"
ENG = ROOT / "engines"
TELA = {"any4","anyref","w4a8","tela"}
LOCAL = build_opener(ProxyHandler({}))

def digest(path):
    with path.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest()

def fetch(address, path, sha, size=None):
    if not address.startswith("https://") or not re.fullmatch("[a-f0-9]{64}",sha):
        raise ValueError("Missing HTTPS or digest")
    if not path.resolve().is_relative_to(ROOT) or path.resolve()!=path:
        raise ValueError("Unexpected output path")
    path.parent.mkdir(parents=True,exist_ok=True)
    part=path.with_name(path.name+".part")
    if part.is_symlink() or part.resolve()!=part:
        raise ValueError("Refusing redirected partial file")
    if not path.exists():
        if not part.exists() or not size or part.stat().st_size<size:
            print("GET",path.name,flush=True)
            subprocess.run(["curl.exe","-q","-fLsS","--proto","=https","--proto-redir","=https",
                "--connect-timeout","25","--retry","3","--speed-limit","8192","--speed-time","100",
                "-C","-","-o",str(part),address],check=True)
        candidate=part
    else:
        candidate=path
    if (size and candidate.stat().st_size!=size) or digest(candidate)!=sha:
        raise ValueError(f"Checksum mismatch. Preserved for inspection: {candidate.name}")
    if candidate==part:
        part.rename(path)
    return path

def weight(item):
    dest=ROOT/"models"/item["path"]
    if dest.suffix!=".safetensors" or not dest.resolve().is_relative_to(ROOT/"models"):
        raise ValueError("Unexpected model path")
    fetch(url(item),dest,item["sha256"],item["bytes"])
    marker=ROOT/"models/manifests"/(dest.stem+".verified.json")
    tmp=marker.with_suffix(".tmp")
    tmp.write_text(json.dumps(dict(sha256=item["sha256"],mtime_ns=dest.stat().st_mtime_ns)),"utf8")
    tmp.replace(marker)
    print("SHA256 OK",dest.name,flush=True)

def unpack(archive, target, strip=True):
    with tempfile.TemporaryDirectory(dir=ROOT/"tmp") as staging:
        with zipfile.ZipFile(archive) as z:
            for member in z.namelist():
                if not (Path(staging)/member).resolve().is_relative_to(staging):
                    raise ValueError("Unsafe archive member")
            z.extractall(staging)
        src=Path(staging)
        if strip:
            (src,)=src.iterdir()
        # The checkout already contains our two ComfyUI integration files.
        for f in src.rglob("*"):
            if not f.is_file():
                continue
            dest=target/f.relative_to(src)
            if dest.resolve()!=dest or not dest.is_relative_to(ENG):
                raise ValueError("Unsafe engine path")
            if dest.exists():
                if digest(f)!=digest(dest):
                    raise ValueError("Use a fresh installation directory. Conflict: "+dest.name)
                continue
            dest.parent.mkdir(parents=True,exist_ok=True)
            f.rename(dest)

def setup(runtime, profiles):
    comfy=LOCK["comfyui"]
    engine=ENG/"comfyui"
    archive=fetch(comfy["source"],CACHE/"comfy.zip",comfy["sha256"])
    if not (engine/"main.py").exists():
        unpack(archive,engine)
    (engine/"input").mkdir(exist_ok=True)
    (engine/"output").mkdir(exist_ok=True)
    for group in ("diffusion_models","text_encoders","vae","loras","upscalers"):
        (ROOT/"models"/group).mkdir(exist_ok=True)
    if not (engine/"extra_model_paths.yaml").is_file() or not (engine/"custom_nodes/h3_studio_gate.py").is_file():
        raise RuntimeError("Missing studio integration files")
    if digest(engine/"requirements.txt")!=comfy["requirements_sha256"]:
        raise ValueError("Unexpected ComfyUI requirements")
    if runtime=="cu126":
        subprocess.run([sys.executable,"scripts/compat.py"],check=True)
    elif digest(engine/comfy["local_attention_compat"]["path"])!=comfy["local_attention_compat"]["original_sha256"]:
        raise ValueError("Use unmodified ComfyUI attention with this fresh cu130 installation")
    if not (ENG/"ffmpeg/bin/ffmpeg.exe").exists():
        f=LOCK["ffmpeg"]
        unpack(fetch(f["source"],CACHE/"ffmpeg.zip",f["sha256"]),ENG/"ffmpeg")
    if "pi" in profiles:
        p=LOCK["piflow"]
        address="https://codeload.github.com/"+p["plugin"]+"/zip/"+p["revision"]
        unpack(fetch(address,CACHE/"pi.zip",p["sha256"]),engine/"custom_nodes/ComfyUI-piFlow")
    if TELA.intersection(profiles):
        t=LOCK["tela"]
        address=t["source"].replace("/tag/","/download/")+"/"+t["asset"]
        unpack(fetch(address,CACHE/t["asset"],t["sha256"],t["bytes"]),ROOT/t["folder"],False)
    env=ENG/("venv-"+runtime)
    exe=env/"Scripts/python.exe"
    if not exe.exists():
        subprocess.run([sys.executable,"-m","venv",str(env)],check=True)
    meta=LOCK["cuda13"] if runtime=="cu130" else LOCK
    wheels=[fetch(meta["wheel_source"]+m["name"].replace("+","%2B"),CACHE/m["name"],m["sha256"],m["bytes"])
            for m in meta["wheels"]]
    pip=[str(exe),"-m","pip","--disable-pip-version-check"]
    subprocess.run(pip+["install","--only-binary=:all:","--index-url","https://pypi.org/simple",
                        "-r","requirements-win.txt",*map(str,wheels)],check=True)
    subprocess.run(pip+["check"],check=True)
    if busy_ports():
        raise RuntimeError("A local service started during setup. Keep it running and retry when idle.")
    subprocess.run([str(exe),"-X","utf8","scripts/preflight.py",runtime],check=True)
    if TELA.intersection(profiles):
        tela=next((ROOT/LOCK["tela"]["folder"]).rglob("tela.exe"))
        subprocess.run([str(tela),"doctor","--models","models","--json"],check=True,timeout=120)
    return exe

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profiles",nargs="+",choices=sorted(PROFILES))
    parser.add_argument("--runtime",choices=["cu126","cu130"],required=True)
    parser.add_argument("--confirmed",action="store_true")
    parser.add_argument("--weights-only",action="store_true")
    args=parser.parse_args()
    os.chdir(ROOT)
    onboarding=guide()
    h=hardware()
    files=selection(args.profiles)
    additional=sum(map(needed,files))
    print(json.dumps(dict(hardware=h,models=[m["path"] for m in files],expected_bytes=additional,
                          runtime=args.runtime,confirmed=args.confirmed),indent=2))
    if not args.confirmed:
        print("Dry run only. Discuss plans, extra models, target and licenses before confirmation.")
        return
    if h["os"]!="Windows" or h["arch"].lower() not in ("amd64","x86_64") or sys.version_info[:2]!=(3,12) or sys.maxsize<2**32:
        raise SystemExit("Fresh setup requires Win64 and CPython 3.12 x64")
    if not shutil.which("curl.exe") or not h["cards"]:
        raise SystemExit("Check curl.exe and the NVIDIA driver")
    cap=tuple(map(int,(h["driver_cuda"] or "0.0").split(".")))
    if cap<((13,0) if args.runtime=="cu130" else (12,6)):
        raise SystemExit("Driver compatibility not confirmed")
    if not args.weights_only and (ROOT/"projects/queue.sqlite").exists():
        raise SystemExit("Existing studio detected. Reuse its launcher or inspect the queue before migration.")
    if TELA.intersection(args.profiles) and (args.runtime!="cu130" or cap<(13,4)):
        raise SystemExit("Use ComfyUI only here. teLa profile requires separate compatibility review")
    if not args.weights_only and h["occupied_ports"]:
        raise SystemExit("Local services active. No changes made. Do not stop active queues.")
    if shutil.disk_usage(ROOT).free<additional+(5 if args.weights_only else 30)*10**9:
        raise SystemExit("Insufficient space including installation margin")
    import msvcrt
    for folder in ("cache","logs","tmp","benchmark","versions","projects"):
        (ROOT/folder).mkdir(exist_ok=True)
    os.environ.update(PIP_CACHE_DIR=str(CACHE/"pip"),TMP=str(ROOT/"tmp"),TEMP=str(ROOT/"tmp"),
                      PYTHONNOUSERSITE="1",PYTHONUTF8="1")
    with (ROOT/"tmp/install.lock").open("a+b") as guard:
        guard.seek(0)
        msvcrt.locking(guard.fileno(),msvcrt.LK_NBLCK,1)
        if not args.weights_only:
            exe=setup(args.runtime,args.profiles)
            if busy_ports():
                raise RuntimeError("Ports are occupied. Stop here without taking over another service.")
            with (ROOT/"logs/studio.log").open("ab") as log:
                proc=subprocess.Popen([str(exe),"-X","utf8","studio43/server.py","--no-browser"],
                                      stdin=subprocess.DEVNULL,stdout=log,stderr=log,creationflags=subprocess.CREATE_NO_WINDOW)
            for _ in range(90):
                if proc.poll() is not None:
                    raise RuntimeError("Check logs/studio.log")
                try:
                    with LOCAL.open("http://127.0.0.1:8197/api/health",timeout=2) as r:
                        if json.load(r).get("studio")=="MiniMax H3/1" and proc.poll() is None:
                            break
                except OSError:
                    pass
                time.sleep(1)
            else:
                raise RuntimeError("Studio not responding")
            print("http://127.0.0.1:8197/",flush=True)
        print(onboarding["steps"][4]["body"],flush=True)
        for item in files:
            weight(item)
        print("Verified all selected files. Check /api/state and generate a short sample before sign-off.")

if __name__=="__main__":
    main()
