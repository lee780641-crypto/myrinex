"""Local H3 take library. Only committed UUID directories are visible to readers."""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path, PureWindowsPath

ROOT = Path(__file__).resolve().parents[1] / "projects"
_MUTEX = threading.RLock()
_ID = re.compile(r"[a-f0-9]{32}")
_NAME = re.compile(r"[\w -]{1,40}")


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def _name(value):
    if (not isinstance(value, str) or not _NAME.fullmatch(value)
            or value != value.strip() or not value or PureWindowsPath(value).is_reserved()):
        raise ValueError("项目、场景和镜头名限 1–40 个汉字、字母、数字、空格、横线或下划线，不能使用系统保留名")
    return value


def _safe(path):
    # ROOT is already absolute. Reject any symlink or junction in the asset path.
    if path.resolve() != path or not path.is_relative_to(ROOT):
        raise ValueError("拒绝访问重定向的素材路径")
    return path


def _read(folder):
    return json.loads(_safe(folder / "manifest.json").read_text(encoding="utf-8"))


def _json(path, data):
    blob = json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False, default=str)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", delete=False,
                                     dir=path.parent, suffix=".tmp") as f:
        tmp = Path(f.name)
        f.write(blob)
        f.flush()
        os.fsync(f.fileno())
    try:
        tmp.replace(_safe(path))
    finally:
        tmp.unlink(missing_ok=True)


def _sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def _run(*args, timeout=3600):
    result = subprocess.run(
        [str(a) for a in args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        timeout=timeout, check=False,
    )
    if result.returncode:
        message = result.stderr.decode("utf-8", "replace").strip()[-700:]
        raise RuntimeError(f"{args[0]} 失败，退出码 {result.returncode}。{message}")
    return result.stdout


def _input(path):
    # Accept local, self-contained MP4/MOV only. No URLs, playlists or remote media.
    return ["-protocol_whitelist", "file", "-f", "mov", "-i", path]


def _ff(*args):
    return _run("ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
                "-xerror", "-n", *args)


def _probe(path):
    info = json.loads(_run("ffprobe", "-v", "error", "-count_frames", "-show_streams",
                           "-show_format", "-of", "json", *_input(path), timeout=900))
    videos = [s for s in info["streams"] if s["codec_type"] == "video"
              and not s.get("disposition", {}).get("attached_pic")]
    audio = [s for s in info["streams"] if s["codec_type"] == "audio"]
    if len(videos) != 1 or len(audio) > 1:
        raise ValueError("仅支持一条视频轨及最多一条音轨的 MP4")
    v = videos[0]
    w, h = int(v["width"]), int(v["height"])
    sar = v.get("sample_aspect_ratio", "1:1")
    sar = Fraction(sar.replace(":", "/")) if sar not in ("N/A", "0:1") else Fraction(1)
    for side in v.get("side_data_list", []):
        if int(side.get("rotation", 0)) % 180 == 90:
            w, h, sar = h, w, 1 / sar
            break
    frames = int(v.get("nb_read_frames") or 0)
    duration = float(v.get("duration") or info["format"]["duration"])
    fps = v.get("avg_frame_rate")
    fps = Fraction(fps if fps and fps != "0/0" else v["r_frame_rate"])
    if min(w, h, frames, fps, sar, duration) <= 0 or not math.isfinite(duration):
        raise ValueError("无有效视频帧或时长")
    if v.get("nb_frames", "N/A") != "N/A" and int(v["nb_frames"]) != frames:
        raise ValueError("有视频帧未能解码，已拒绝导入")
    result = dict(width=w, height=h, frames=frames, duration=duration,
                  fps=float(fps), frame_rate=str(fps), sample_aspect_ratio=str(sar),
                  video_codec=v["codec_name"], has_audio=bool(audio),
                  sha256=_sha(path), bytes=path.stat().st_size)
    if audio:
        a = audio[0]
        if int(a.get("nb_read_frames") or 0) < 1:
            raise ValueError("音轨无法解码")
        audio_hash = _ff(*_input(path), "-map", "0:a:0", "-c:a", "copy",
                         "-f", "hash", "-hash", "sha256", "-").decode().strip()
        result.update(audio_codec=a["codec_name"], sample_rate=int(a["sample_rate"]),
                      channels=int(a["channels"]), audio_duration=float(a["duration"]),
                      audio_offset_s=float(a.get("start_time", 0)) - float(v.get("start_time", 0)),
                      audio_sha256=audio_hash.split("=")[-1])
    return result


def _thumb(path, dest, info):
    _ff(*_input(path), "-map", "0:V:0", "-vf",
        f"select=eq(n\\,{info['frames']//3}),scale=480:-2,setsar=1",
        "-frames:v", "1", "-q:v", "3", dest)
    if not dest.is_file() or not dest.stat().st_size:
        raise ValueError("未能提取视频缩略图")


def _folders():
    _safe(ROOT)
    for project in ROOT.glob("*"):
        if not project.is_dir() or project.resolve() != project:
            continue
        scenes = project / "scenes"
        if scenes.resolve() != scenes:
            continue
        for scene in scenes.glob("*"):
            shots = scene / "shots"
            if shots.resolve() != shots:
                continue
            for shot in shots.glob("*"):
                takes = shot / "takes"
                if takes.resolve() != takes:
                    continue
                for folder in takes.glob("*"):
                    if (_ID.fullmatch(folder.name) and folder.resolve() == folder
                            and (folder / "manifest.json").is_file()):
                        yield folder


def _folder(id, mid=None):
    for key in (id,) if mid is None else (id, mid):
        if not isinstance(key, str) or not _ID.fullmatch(key):
            raise ValueError("素材 ID 无效")
    for f in _folders():
        if f.name == id:
            if mid is not None:
                f = _safe(f / "masters" / mid)
                if not (f / "manifest.json").is_file():
                    raise FileNotFoundError("找不到该派生版本")
            return f
    raise FileNotFoundError("找不到该样片")


def _take(folder):
    data = _read(folder)
    data["masters"] = sorted(
        (_read(m) for m in _safe(folder / "masters").glob("*")
         if _ID.fullmatch(m.name) and (m / "manifest.json").is_file()),
        key=lambda m: m["created_at"], reverse=True)
    return data


def list_takes() -> list[dict]:
    return sorted((_take(f) for f in _folders()), key=lambda t: t["created_at"], reverse=True)


def get_take(id: str) -> dict:
    return _take(_folder(id))


def move_takes(ids, project):
    """Move complete take directories on the same volume. Preserve generation provenance."""
    import backend
    import library
    project = _name(project)
    if not isinstance(ids, list) or not ids:
        raise ValueError("请选择要移动的作品")
    selected = {library._id(tid) for tid in ids}
    if len(selected) != len(ids):
        raise ValueError("作品编号重复")
    with backend.MUTEX, _MUTEX, library._database() as db:
        if backend.CLOSING:
            raise ValueError("工作台正在停止")
        db.execute("BEGIN IMMEDIATE")
        for row in db.execute("SELECT take_id,request FROM jobs WHERE status IN ('queued','running')"):
            request = json.loads(row["request"])
            if (row["take_id"] in selected or request.get("id") in selected
                    or any(ref == "h3_" + tid + ".png" for ref in request.get("refs", []) for tid in selected)):
                raise ValueError("所选作品仍有运行或排队任务，请等待任务结束")
        hidden = library._hidden(db)
        sources = {}
        for folder in _folders():
            if folder.name in selected:
                if folder.name in sources:
                    raise ValueError("存在重复作品目录，无法安全移动")
                sources[folder.name] = folder
        if sources.keys() != selected:
            raise ValueError("未找到全部作品，请刷新后重试")
        target = _safe(ROOT / project)
        if target.exists():
            library._check(target, directory=True)
            project = target.resolve().name
        plan = []
        for tid in ids:
            src = sources[tid]
            data = library._record(src)
            old, scene, shot = (_name(data[k]) for k in ("project", "scene", "shot"))
            rel = Path("scenes", scene, "shots", shot, "takes", tid)
            if src != ROOT / old / rel:
                raise ValueError("作品归档位置与记录不匹配")
            media = "original.png" if data.get("kind") == "image" else "original.mp4"
            library._collect(src, None, media, {}, [])
            dst = _safe(target / rel)
            if src == dst:
                continue
            if os.path.lexists(dst):
                raise ValueError("目标作品目录已存在")
            plan.append((src, dst, data))
        for _, dst, _ in plan:
            parent = ROOT
            for component in dst.parent.relative_to(ROOT).parts:
                parent = parent / component
                parent.mkdir(exist_ok=True)
                library._check(parent, directory=True)
        moved = []
        try:
            for src, dst, data in plan:
                library._check(src, directory=True)
                library._check(dst.parent, directory=True)
                src.rename(dst)
                moved.append((src, dst, data))
                _json(dst / "manifest.json", dict(data, project=project))
                for key, label in hidden.items():
                    if key == "t:" + src.name or key.startswith("m:" + src.name + ":"):
                        db.execute("UPDATE library_hidden SET label=? WHERE key=?",
                                   (project + label[len(data["project"]):], key))
            db.commit()
        except Exception as exc:
            failed = []
            for src, dst, data in reversed(moved):
                try:
                    dst.rename(src)
                    if _read(src) != data:
                        _json(src / "manifest.json", data)
                except Exception:
                    failed.append(src.name)
            if failed:
                raise ValueError("移动回滚未完成，请核查作品 " + "、".join(failed)) from exc
            raise ValueError("移动失败，已撤销本批更改。请检查文件占用及写入权限") from exc
        return {"moved": [src.name for src, _, _ in moved], "project": project}


def import_take(src: Path, meta: dict) -> dict:
    project, scene, shot = [_name(meta.get(k) or default) for k, default in
                            (("project", "demo"), ("scene", "scene01"), ("shot", "shot01"))]
    base = _safe(ROOT / project / "scenes" / scene / "shots" / shot / "takes")
    base.mkdir(parents=True, exist_ok=True)
    key = uuid.uuid4().hex
    with tempfile.TemporaryDirectory(dir=base, prefix=".import-") as temp:
        folder = Path(temp) / key
        (folder / "masters").mkdir(parents=True)
        original = folder / ("original.png" if meta.get("kind")=="image" else "original.mp4")
        shutil.copyfile(src, original)
        if meta.get("kind")=="image":
            from PIL import Image
            with Image.open(original) as im:
                if im.format!="PNG" or im.size!=(meta["width"],meta["height"]):
                    raise ValueError("图片尺寸或格式与任务不符")
                rgb=im.convert("RGB")
                if not any(hi>lo for lo,hi in rgb.getextrema()):
                    raise ValueError("输出为单色图，请检查推理兼容性")
                rgb.thumbnail((640,640),Image.Resampling.LANCZOS)
                rgb.save(folder/"thumbnail.jpg","JPEG",quality=91)
                info=dict(width=im.width,height=im.height,sha256=_sha(original),bytes=original.stat().st_size,has_audio=False)
        else:
            info = _probe(original)
            _thumb(original, folder / "thumbnail.jpg", info)
        if info["has_audio"]:
            _ff(*_input(original), "-map", "0:a:0", "-c:a", "pcm_s24le", folder / "audio.wav")
        prompt = str(meta.get("prompt") or "")
        (folder / "prompt.txt").write_text(prompt, encoding="utf-8")
        _json(folder / "workflow.json", meta.get("workflow", {}))
        data = {"latent": "unavailable", **meta, **info, "id": key, "project": project,
                "scene": scene, "shot": shot, "created_at": _now(), "locked": False,
                "rating": 0, "favorite": False, "prompt": prompt, "seed": meta.get("seed")}
        data.pop("masters", None)
        _json(folder / "manifest.json", data)
        folder.rename(base / key)
    return _take(base / key)


def update_take(id: str, fields: dict) -> dict:
    if not isinstance(fields, dict) or fields.keys() - {"favorite", "rating", "locked"}:
        raise ValueError("只允许修改收藏、评分和锁定状态")
    for key, value in fields.items():
        if key == "rating":
            if type(value) is not int or not 0 <= value <= 5:
                raise ValueError("评分须为 0 到 5 的整数")
        elif type(value) is not bool:
            raise ValueError("收藏及锁定状态须为布尔值")
    with _MUTEX:
        folder = _folder(id)
        data = _read(folder)
        if data["locked"] and fields.get("locked") is False:
            raise ValueError("样片锁定后不可解除")
        if not data["locked"] and fields.get("locked"):
            if _sha(media_path(id, "image" if data.get("kind")=="image" else "video")) != data["sha256"]:
                raise ValueError("原片校验失败，无法锁定")
            data["locked_at"] = _now()
        data.update(fields)
        _json(folder / "manifest.json", data)
        return _take(folder)


def _fit(info, w, h, fit="pad"):
    dar = Fraction(info["width"], info["height"]) * Fraction(info["sample_aspect_ratio"])
    if fit == "crop":
        sw = max(w, 2 * math.ceil(h * dar / 2))
        sh = max(h, 2 * math.ceil(w / dar / 2))
        return f"scale={sw}:{sh}:flags=lanczos,setsar=1,crop={w}:{h}:(iw-ow)/2:(ih-oh)/2"
    if fit != "pad": raise ValueError("请选择加边或裁切")
    sw = min(w, max(2, 2 * round(h * dar / 2)))
    sh = min(h, max(2, 2 * round(w / dar / 2)))
    return f"scale={sw}:{sh}:flags=lanczos,setsar=1,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black"


def _contact(original, master, dest, info, other):
    frames = sorted({round((info["frames"] - 1) * i / 3) for i in range(4)})
    select = "+".join(f"eq(n\\,{n})" for n in frames)
    filters = []
    for i, media in enumerate((info, other)):
        filters.append(f"[{i}:V:0]select={select},{_fit(media, 512, 288)},"
                       f"tile=1x{len(frames)},setpts=PTS-STARTPTS[v{i}]")
    filters.append("[v0][v1]hstack=inputs=2[out]")
    _ff(*_input(original), *_input(master), "-filter_complex", ";".join(filters),
        "-map", "[out]", "-frames:v", "1", "-q:v", "2", dest)
    if not dest.is_file() or not dest.stat().st_size:
        raise ValueError("未能生成对照图")
    return frames


def _derive(id, size, src=None, workflow=None, fit="pad"):
    folder = _folder(id)
    take = _read(folder)
    if not take["locked"]:
        raise ValueError("请先锁定样片")
    original = media_path(id, "video")
    if _sha(original) != take["sha256"]:
        raise ValueError("原片校验失败，已停止高清处理")
    targets = {"x2": (2 * take["width"], 2 * take["height"]),
               "1080p": (1920, 1080), "1440p": (2560, 1440)}
    if size not in targets:
        raise ValueError("高清规格仅支持 x2、1080p 或 1440p")
    w, h = targets[size]
    key = uuid.uuid4().hex
    base = _safe(folder / "masters")
    with tempfile.TemporaryDirectory(dir=base, prefix=".derive-") as temp:
        target = Path(temp) / key
        target.mkdir()
        output = target / "master.mp4"
        if src is None:
            method = "Lanczos"
            scale = _fit(take, w, h, fit)
            options = [*_input(original), "-map", "0:V:0", "-map", "0:a:0?",
                       "-vf", scale, "-fps_mode", "passthrough", "-c:v", "libx264",
                       "-crf", "16", "-preset", "fast", "-pix_fmt", "yuv420p"]
            workflow = {"filter": scale, "codec": "libx264", "crf": 16, "preset": "fast"}
        else:
            method = "SeedVR2 X2" if any(isinstance(n,dict) and n.get("class_type")=="SeedVR2Conditioning" for n in workflow.values()) else "RelayVSR X2"
            options = [*_input(src), *_input(original), "-map", "0:V:0", "-map", "1:a:0?",
                       "-c:v", "copy"]
        _ff(*options, "-c:a", "copy", "-movflags", "+faststart", output)
        info = _probe(output)
        if (info["width"], info["height"]) != (w, h) or info["frames"] != take["frames"]:
            raise ValueError("派生版本的尺寸或帧数不符合要求")
        tolerance = max(0.01, 0.5 / take["fps"])
        if (abs(info["duration"] - take["duration"]) > tolerance or
                abs(info["fps"] - take["fps"]) > 0.01):
            raise ValueError("派生版本改变了时长或帧率")
        if (info.get("audio_sha256") != take.get("audio_sha256") or
                abs(info.get("audio_offset_s", 0) - take.get("audio_offset_s", 0)) > tolerance or
                abs(info.get("audio_duration", 0) - take.get("audio_duration", 0)) > tolerance):
            raise ValueError("未能完整保留原音轨或音画时间关系")
        _thumb(output, target / "thumbnail.jpg", info)
        frames = _contact(original, output, target / "contact.jpg", take, info)
        data = {**info, "id": key, "parent_id": id, "parent_sha256": take["sha256"],
                "size": size, "fit": fit, "method": method, "workflow": workflow, "created_at": _now(),
                "status": "needs_review", "audio_mode": "copy" if take["has_audio"] else "none"}
        if src is not None:
            data["engine_sha256"] = _sha(src)
        _json(target / "comparison.json", {"left": "original", "right": "master",
              "sample_frames": frames, "parent_sha256": take["sha256"], "sha256": info["sha256"],
              "duration_delta_s": info["duration"] - take["duration"], "frames_delta": 0,
              "audio_offset_delta_s": info.get("audio_offset_s", 0) - take.get("audio_offset_s", 0),
              "audio_hash_match": True if take["has_audio"] else None})
        _json(target / "manifest.json", data)
        target.rename(base / key)
    return _read(base / key)


def make_master(id: str, size: str, fit="pad") -> dict:
    return _derive(id, size, fit=fit)


def import_master(id: str, src: Path, workflow: dict) -> dict:
    """Attach externally upscaled video while remuxing the locked take's own audio."""
    return _derive(id, "x2", Path(src).resolve(strict=True), workflow)


def review(id: str, mid: str, status: str) -> dict:
    if status not in ("needs_review", "passed", "rejected") or mid is None:
        raise ValueError("派生版本或审核状态无效")
    with _MUTEX:
        folder = _folder(id, mid)
        data = _read(folder)
        if status == "passed" and _sha(media_path(id, "video", mid)) != data["sha256"]:
            raise ValueError("派生版本校验失败")
        data.update(status=status, reviewed_at=_now())
        _json(folder / "manifest.json", data)
        return data


def media_path(id: str, kind: str, mid: str | None = None) -> Path:
    folder = _folder(id, mid)
    files = {"video": "master.mp4" if mid else "original.mp4",
             "thumb": "thumbnail.jpg", "audio": "audio.wav"}
    if not mid:
        files["image"] = "original.png"
    if mid:
        files["contact"] = "contact.jpg"
        if kind == "audio":
            folder = _folder(id)  # Masters have the same verified soundtrack.
    if kind not in files:
        raise ValueError("素材类型无效")
    path = _safe(folder / files[kind])
    if not path.is_file():
        raise FileNotFoundError("该素材文件不存在")
    return path
