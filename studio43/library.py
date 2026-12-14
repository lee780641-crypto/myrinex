"""Hide, locate and remove individual local Studio assets."""
import ctypes
import json
import os
import re
import secrets
import stat
import subprocess
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path

import assets
import backend as b

ROOT = Path(__file__).resolve().parents[1]
_HEX = re.compile("[0-9a-f]{32}")
_PLANS = {}
_TTL = 120
_DONE = {"succeeded", "failed", "cancelled"}


def _id(value):
    if not isinstance(value, str) or not _HEX.fullmatch(value):
        raise ValueError("素材或任务编号无效")
    return value


def _key(d):
    if "job_id" in d:
        if "id" in d or "mid" in d:
            raise ValueError("每次只能处理一项")
        return "j:" + _id(d["job_id"])
    tid = _id(d.get("id"))
    return "t:" + tid if d.get("mid") is None else "m:" + tid + ":" + _id(d["mid"])


def _args(key):
    tag, *ids = key.split(":")
    if tag == "j":
        return {"job_id": _id(ids[0])}
    if tag == "m":
        return {"id": _id(ids[0]), "mid": _id(ids[1])}
    return {"id": _id(ids[0])}


def _check(path, directory=False):
    """Inspect the entire path without following a junction, including its ancestors."""
    parts = path.relative_to(ROOT).parts
    if ".." in parts:
        raise ValueError("非法目录")
    p = ROOT
    for i in range(len(parts) + 1):
        if i:
            p = p / parts[i - 1]
        s = p.lstat()
        if stat.S_ISLNK(s.st_mode) or (getattr(s, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            raise ValueError("不支持链接或重解析点")
        if i < len(parts) or directory:
            if not stat.S_ISDIR(s.st_mode):
                raise ValueError("素材目录异常")
        elif not stat.S_ISREG(s.st_mode) or s.st_nlink != 1:
            raise ValueError("不支持共享链接或特殊文件")
    return s


def _signature(s):
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_nlink


def _database():
    if b.ROOT != ROOT or assets.ROOT != ROOT / "projects":
        raise ValueError("工作区路径不一致")
    _check(assets.ROOT / "queue.sqlite")
    return b.db()


def _hidden(c):
    if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_hidden'").fetchone():
        return {}
    return {r[0]: r[1] for r in c.execute("SELECT key,label FROM library_hidden ORDER BY rowid DESC")}


def filter_state(takes, jobs):
    with _database() as c:
        hidden = _hidden(c)
    if not hidden:
        return takes, jobs

    def visible(tid, mid=None):
        return not tid or ("t:" + tid not in hidden and (not mid or "m:" + tid + ":" + mid not in hidden))

    visible_takes = [
        {**t, "masters": [m for m in t.get("masters", []) if visible(t["id"], m["id"])]}
        for t in takes if visible(t["id"])]
    visible_jobs = [j for j in jobs if "j:" + j["id"] not in hidden
                    and visible(j.get("take_id"), j.get("master_id"))]
    return visible_takes, visible_jobs


def _job(c, jid):
    row = c.execute("SELECT * FROM jobs WHERE id=?", (_id(jid),)).fetchone()
    if not row:
        raise ValueError("找不到任务")
    if row["status"] not in _DONE:
        raise ValueError("请等待任务结束或先取消任务")
    return row


def _target(c, key):
    """Use the recorded relationship, never a caller-supplied output filename."""
    args = _args(key)
    if "job_id" not in args:
        return args
    row = _job(c, args["job_id"])
    if not row["take_id"]:
        if row["master_id"] or row["status"] == "succeeded":
            raise ValueError("该任务缺少可核验的产物关联")
        return args
    if row["kind"] == "master" and not row["master_id"]:
        raise ValueError("缺少派生版本编号")
    target = {"id": _id(row["take_id"])}
    if row["master_id"]:
        target["mid"] = _id(row["master_id"])
    return target


def _record(folder, parent=None):
    _check(folder / "manifest.json")
    data = assets._read(folder)
    if data["id"] != folder.name or (parent is not None and data["parent_id"] != parent):
        raise ValueError("素材与记录不匹配")
    return data


def _asset(args):
    tid, mid = args["id"], args.get("mid")
    found = [f for f in assets._folders() if f.name == tid]
    if len(found) != 1:
        raise ValueError("找不到唯一的样片")
    base = found[0]
    take = _record(base)
    project, scene, shot = (assets._name(take[k]) for k in ("project", "scene", "shot"))
    if base != assets.ROOT / project / "scenes" / scene / "shots" / shot / "takes" / tid:
        raise ValueError("素材归档位置与记录不匹配")
    label = f"{project} · {scene} · {shot} · {tid[:8]}"
    if mid:
        folder = base / "masters" / mid
        _record(folder, tid)
        media = folder / "master.mp4"
        label += f" · 高清版 {mid[:8]}"
    else:
        media = base / ("original.png" if take.get("kind") == "image" else "original.mp4")
    _check(media)
    return take, media, label


def _collect(folder, parent, media_name, files, dirs):
    allowed = {"manifest.json", "thumbnail.jpg", media_name}
    if parent:
        allowed.update({"comparison.json", "contact.jpg"})
    else:
        allowed.update({"prompt.txt", "workflow.json"})
        if media_name == "original.mp4":
            allowed.add("audio.wav")
    _check(folder, directory=True)
    for item in sorted(folder.iterdir()):
        if item.name in allowed:
            state = _check(item)
            if getattr(state, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_READONLY:
                raise ValueError("存在只读文件，请先核查")
            files[item] = _signature(state)
        elif not parent and item.name == "masters":
            _check(item, directory=True)
            for child in sorted(item.iterdir()):
                _id(child.name)
                _record(child, folder.name)
                _collect(child, folder.name, "master.mp4", files, dirs)
            dirs.append(item)
        else:
            raise ValueError("素材目录中有额外文件或处理尚未完成，已停止删除")
    if folder / media_name not in files or folder / "manifest.json" not in files:
        raise ValueError("素材目录不完整，已停止删除")
    dirs.append(folder)


def _duplicate(row, take, media):
    """Only the exact generated file, linked by queue + manifest + content digest."""
    prefix = "h3/" + _id(row["id"])
    if row["status"] != "succeeded" or row["kind"] == "import":
        return None
    req = json.loads(row["request"])
    if row["master_id"]:
        if row["kind"] != "master" or req.get("size") not in ("relay", "seedvr2") or req.get("id") != take["id"]:
            return None
        base = media.parents[2] if media.name == "master.mp4" else media.parent
        folder = base / "masters" / _id(row["master_id"])
        master = _record(folder, take["id"])
        expected = master.get("engine_sha256")
        if (not expected or master.get("method") != {"relay": "RelayVSR X2", "seedvr2": "SeedVR2 X2"}[req["size"]]
                or not any(n.get("class_type") == "SaveVideo" and n["inputs"]["filename_prefix"] == prefix
                           for n in master.get("workflow", {}).values())):
            return None
    else:
        if (take.get("backend") != "comfyui" or req.get("prefix") != prefix
                or take.get("request", {}).get("prefix") != prefix):
            return None
        expected = take.get("sha256")
    path = ROOT / "engines/comfyui/output" / (prefix + "_00001_" + media.suffix)
    try:
        state = _check(path)
    except FileNotFoundError:
        return None
    if not row["master_id"] and (state.st_size != media.stat().st_size or assets._sha(media) != expected):
        return None
    if expected and assets._sha(path) == expected:
        return path, _signature(state)
    return None


def _plan(c, key):
    args = _target(c, key)
    target = _key(args)
    if "job_id" in args:
        jid = args["job_id"]
        return dict(key=key, target=target, paths={}, dirs=[], jobs=[jid], locked=False,
                    scope=f"仅永久删除未生成产物的任务记录 {jid[:8]}，保留所有文件。")
    tid, mid = args["id"], args.get("mid")
    take, media, label = _asset(args)
    files, dirs, jobs = {}, [], []
    _collect(media.parent, tid if mid else None, media.name, files, dirs)
    copies = 0
    for row in c.execute("SELECT * FROM jobs WHERE take_id=? OR status IN ('queued','running') ORDER BY id", (tid,)):
        if row["status"] not in _DONE:
            if row["take_id"] == tid or (row["kind"] == "master" and json.loads(row["request"]).get("id") == tid):
                raise ValueError("该样片仍有待处理或执行中的任务")
            continue
        if row["take_id"] != tid or (mid and row["master_id"] != mid):
            continue
        jobs.append(_id(row["id"]))
        copy = _duplicate(row, take, media)
        if copy:
            files[copy[0]] = copy[1]
            copies += 1
    if mid:
        scope = f"仅永久删除 {label} 及其对照和参数文件。保留原片与其他版本。"
    else:
        kind = "原图" if media.suffix == ".png" else "原片"
        count = sum(p.parent.name == "masters" for p in dirs)
        scope = f"永久删除 {label} 的{kind}、{count} 个派生版本以及附属文件。"
    scope += f"一并删除 {len(jobs)} 条关联队列记录和 {copies} 份已核验的引擎副本。保留上传素材。"
    return dict(key=key, target=target, paths=files, dirs=dirs, jobs=jobs,
                locked=bool(take.get("locked")), scope=scope)


@contextmanager
def _exclusive(paths):
    """Hold every file exclusively before marking any for deletion on Windows."""
    if not paths:
        yield
        return
    if os.name != "nt":
        raise ValueError("当前平台无法验证文件占用状态")
    import msvcrt
    from ctypes import wintypes as w
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    open_file = kernel.CreateFileW
    open_file.argtypes = (w.LPCWSTR, w.DWORD, w.DWORD, w.LPVOID, w.DWORD, w.DWORD, w.HANDLE)
    open_file.restype = w.HANDLE
    disposition = kernel.SetFileInformationByHandle
    disposition.argtypes = (w.HANDLE, ctypes.c_int, w.LPVOID, w.DWORD)
    disposition.restype = w.BOOL
    handles, marked = [], []
    with ExitStack() as opened:
        for path, expected in paths.items():
            if _signature(_check(path)) != expected:
                raise ValueError("文件发生变化，请重新确认")
            # GENERIC_READ | DELETE, no sharing, OPEN_EXISTING, OPEN_REPARSE_POINT
            h = open_file(str(path), 0x80010000, 0, None, 3, 0x00200000, None)
            if h == w.HANDLE(-1).value:
                raise ValueError("文件正在使用或无删除权限，请关闭预览或占用程序后重试")
            try:
                fd = msvcrt.open_osfhandle(h, os.O_RDONLY | os.O_BINARY)
            except Exception:
                kernel.CloseHandle(w.HANDLE(h))
                raise
            opened.callback(os.close, fd)
            if _signature(os.fstat(fd)) != expected:
                raise ValueError("文件已被替换，请重新确认")
            handles.append(h)
        try:
            for h in handles:
                # FileDispositionInfo. Delete only on the last handle close.
                if not disposition(h, 4, ctypes.byref(ctypes.c_ubyte(1)), 1):
                    raise ctypes.WinError(ctypes.get_last_error())
                marked.append(h)
            yield
        except BaseException:
            for h in marked:
                disposition(h, 4, ctypes.byref(ctypes.c_ubyte(0)), 1)
            raise


def _purge(c, token):
    saved = _PLANS.pop(token, None) if isinstance(token, str) else None
    if not saved or time.monotonic() >= saved[0]:
        raise ValueError("确认已过期或已使用，请重新确认")
    plan = saved[1]
    if _plan(c, plan["key"]) != plan:
        raise ValueError("记录或文件已变化，请重新确认删除范围")
    keys = {plan["target"], *("j:" + job for job in plan["jobs"])}
    if plan["target"].startswith("t:"):
        keys.update(k for k in _hidden(c) if k.startswith("m:" + plan["target"][2:] + ":"))
    with _exclusive(plan["paths"]):
        c.executemany("DELETE FROM jobs WHERE id=?", [(j,) for j in plan["jobs"]])
        c.executemany("DELETE FROM library_hidden WHERE key=?", [(k,) for k in keys])
        c.commit()
    # A directory gained after confirmation is never traversed or removed recursively.
    for directory in plan["dirs"]:
        try:
            _check(directory, directory=True)
            directory.rmdir()
        except (OSError, ValueError):
            pass
    return {"ok": True, "files": len(plan["paths"])}


def action(action, d):
    with b.MUTEX, assets._MUTEX, _database() as c:
        if action == "hidden":
            return {"items": [{**_args(key), "label": label} for key, label in _hidden(c).items()]}
        c.execute("BEGIN IMMEDIATE")
        c.execute("CREATE TABLE IF NOT EXISTS library_hidden(key TEXT PRIMARY KEY, label TEXT NOT NULL)")
        if action == "purge":
            return _purge(c, d.get("token"))
        key = _key(d)
        args = _args(key)
        if action == "restore":
            c.execute("DELETE FROM library_hidden WHERE key=?", (key,))
        elif action == "hide":
            if "job_id" in args:
                row = _job(c, args["job_id"])
                label = f"任务 {row['id'][:8]}"
            else:
                label = _asset(args)[2]
            c.execute("INSERT OR IGNORE INTO library_hidden VALUES(?,?)", (key, label))
        elif action == "plan-delete":
            plan = _plan(c, key)
            now = time.monotonic()
            for k in list(_PLANS):
                if _PLANS[k][0] <= now or len(_PLANS) >= 64:
                    _PLANS.pop(k)
            token = secrets.token_urlsafe(32)
            _PLANS[token] = now + _TTL, plan
            return dict(token=token, files=len(plan["paths"]), bytes=sum(s[2] for s in plan["paths"].values()),
                        scope=plan["scope"], locked=plan["locked"])
        elif action == "reveal":
            target = _target(c, key)
            if "job_id" in target:
                raise ValueError("该任务没有生成文件")
            path = _asset(target)[1]
            explorer = Path(os.environ["SystemRoot"]) / "explorer.exe"
            subprocess.Popen([str(explorer), "/select,", str(path)], close_fds=True)
        else:
            raise ValueError("未知素材操作")
        return {"ok": True}
