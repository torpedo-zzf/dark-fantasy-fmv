"""Compile multi-reference H3 requests, resume submitted jobs and render six-frame sheets."""

from concurrent.futures import ThreadPoolExecutor, as_completed
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.request import urlopen

import generate_h3_videos as h3
from chapter_validate import VOICES, save_json


def payload(shot, urls, model, voice_refs):
    prompt = [shot["prompt"], "锚点图按顺序使用：" + "、".join(
        f"图{i} {ref['kind']} ({Path(ref['file']).stem})" for i, ref in enumerate(shot["anchors"], 1))]
    for i, ref in enumerate(shot["anchors"], 1):
        if ref["kind"] == "prev_last_frame":
            prompt.append(f"0.00s 开场逐帧对齐图{i}（上一镜尾帧）的构图、光照和人物姿态，从该画面连续续拍。")
    if shot["type"] == "loop":
        prompt.append("固定机位，首尾构图一致，可循环播放。")
    voices = list(dict.fromkeys(line["voice"] for line in shot["dialogue"] if line["voice"] in voice_refs))
    for i, voice_id in enumerate(voices, 1):
        prompt.append(f"{VOICES[voice_id][0]}音色严格跟随参考音频{i}。")
    for line in shot["dialogue"]:
        name, voice = VOICES[line["voice"]]
        prompt.append(f"{line['start']:g}–{line['end']:g}s {name}（{voice}）以普通话完整说出：<d>{line['text']}</d>")
    if not shot["dialogue"]:
        prompt.append("全镜无对白。")
    prompt.extend(["同步生成对白和场内环境音效，无画面文字、字幕或配乐。", "non_diegetic_music: N/A"])
    content = [{"type": "text", "text": "\n".join(prompt)}]
    content.extend({"type": "image_url", "role": "reference_image", "image_url": {"url": url}} for url in urls)
    content.extend({"type": "audio_url", "role": "reference_audio", "audio_url": {"url": voice_refs[v]}} for v in voices)
    return {"model": model, "resolution": h3.RESOLUTION, "duration": shot["duration"],
            "ratio": "16:9", "fast_mode": False, "content": content}


def inspect_raw(raw, shot):
    info = h3.probe(raw)
    video = next((s for s in info["streams"] if s["codec_type"] == "video"), {})
    if video.get("width", 0) < 2048 or not any(s["codec_type"] == "audio" for s in info["streams"]):
        raise ValueError(f"{raw}: 需要带同期声的 2K 横屏原片")
    duration = float(video.get("duration") or info["format"]["duration"])
    if abs(duration - shot["duration"]) > 0.25:
        raise ValueError(f"{raw}: 实际 {duration:.3f}s，配置 {shot['duration']}s")
    return video, duration


def contact_sheet(raw, destination, video):
    n = video.get("nb_frames")
    if not n or n == "N/A":
        n = subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames",
                                     "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", str(raw)], text=True).strip()
    if int(n) < 6:
        raise ValueError(f"{raw}: 原片不足六帧")
    indices = [round(i * (int(n) - 1) / 5) for i in range(6)]
    select = "+".join(f"eq(n,{index})" for index in indices)
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(raw),
                    "-vf", f"select='{select}',scale=480:-2,tile=3x2", "-frames:v", "1",
                    "-q:v", "2", str(destination)], check=True)
    if not destination.is_file():
        raise ValueError(f"{raw}: 未生成六帧质检图")


def run_shot(shot, anchors, work, config, api, voice_refs):
    sid = shot["id"]
    files = [anchors / ref["file"] for ref in shot["anchors"]]
    hashes = [sha256(p.read_bytes()).hexdigest() for p in files]
    spec = [api.base_url, payload(shot, hashes, api.model, voice_refs)]
    signature = sha256(json.dumps(spec, sort_keys=True).encode()).hexdigest()
    receipt = work / "jobs" / f"{sid}.json"
    raw, sheet = work / "raw" / f"{sid}.mp4", work / "qa" / f"{sid}.jpg"
    state = json.loads(receipt.read_text()) if receipt.exists() else {}
    if state and state["signature"] != signature:
        raise ValueError(f"{sid}: 已有任务与配置不一致；新版本请使用新的 work_dir")
    with tempfile.TemporaryDirectory(dir=work) as scratch:
        tmp = Path(scratch)
        if not state:
            oss = h3.Oss(config)
            urls = []
            for i, path in enumerate(files):
                # The legacy signer verifies PNG bytes. Normalize JPEG cards and isolate object names.
                png = tmp / f"ref_{i + 1}.png"
                if path.suffix.lower() == ".png":
                    shutil.copyfile(path, png)
                else:
                    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(path),
                                    "-frames:v", "1", str(png)], check=True)
                urls.append(oss.stage(png))
            result = api.request("/video_generation", payload(shot, urls, api.model, voice_refs))
            task_id = result.get("task", {}).get("id") or result.get("task_id")
            if not task_id:
                raise RuntimeError(f"{sid}: H3 未返回任务 ID: {result}")
            state = {"signature": signature, "task_id": str(task_id)}
            save_json(receipt, state)
            print(f"{sid} submitted: {task_id}", flush=True)
        if state.get("ready") and raw.is_file():
            video, _ = inspect_raw(raw, shot)
            if not sheet.is_file():
                contact_sheet(raw, tmp / "sheet.jpg", video)
                (tmp / "sheet.jpg").replace(sheet)
            return
        url, _ = api.wait(sid, state["task_id"])
        staged = tmp / "raw.mp4"
        with urlopen(url, timeout=180) as response, staged.open("wb") as f:
            shutil.copyfileobj(response, f)
        video, _ = inspect_raw(staged, shot)
        contact_sheet(staged, tmp / "sheet.jpg", video)
        staged.replace(raw)
        (tmp / "sheet.jpg").replace(sheet)
        save_json(receipt, dict(state, ready=True))


def generate(doc, anchors, work, config, jobs, dry_run):
    voice_refs = doc.get("voice_references", {})
    if dry_run:
        requests = {}
        for shot in doc["shots"]:
            urls = [(anchors / ref["file"]).as_uri() for ref in shot["anchors"]]
            requests[shot["id"]] = payload(shot, urls, config.get("METASO_VIDEO_MODEL") or "MiniMax-H3", voice_refs)
        print(json.dumps(requests, ensure_ascii=False, indent=2))
        return
    for tool in ("ffmpeg", "ffprobe"):
        if not shutil.which(tool):
            raise ValueError(f"缺少 {tool}")
    api = h3.Metaso(config)
    for folder in ("raw", "jobs", "qa"):
        (work / folder).mkdir(parents=True, exist_ok=True)
    failures = []
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        pending = {pool.submit(run_shot, s, anchors, work, config, api, voice_refs): s["id"] for s in doc["shots"]}
        for job in as_completed(pending):
            try:
                job.result()
            except Exception as exc:
                reason = h3.http_error(exc) if isinstance(exc, h3.HTTPError) else str(exc)
                failures.append(f"{pending[job]}: {reason}")
    if failures:
        raise RuntimeError("\n".join(failures))
