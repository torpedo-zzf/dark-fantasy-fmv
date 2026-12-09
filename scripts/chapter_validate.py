"""Chapter manifest, fixed voices and dialogue timing budgets."""

import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile
import unicodedata
from urllib.request import Request, urlopen
from urllib.parse import urlsplit

import generate_h3_videos as h3


VOICES = {
    "vigilant_b": ("守夜人", "B 版，成熟女性沉冷低音，克制、锋利，气息平稳"),
    "high_priest": ("大祭司", "苍老男低音，沙哑、缓慢，尾音低沉"),
}
FADE = 0.45


def save_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, encoding="utf-8", delete=False) as f:
        tmp = Path(f.name)
        try:
            json.dump(value, f, ensure_ascii=False, indent=2, allow_nan=False)
            f.write("\n")
            f.close()
            tmp.replace(path)
        finally:
            tmp.unlink(missing_ok=True)


def identifier(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", value):
        raise ValueError(f"无效的 ID: {value!r}")
    return value


def rooted(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"需要非空路径: {value!r}")
    return (h3.ROOT / value).resolve()


def check_manifest(doc):
    chapter = identifier(doc["chapter"])
    shots = doc["shots"]
    if not isinstance(shots, list) or not shots:
        raise ValueError("shots 应为非空数组")
    ids, nodes = set(), set()
    anchors = rooted(doc.get("anchor_dir", "assets_raw/anchors"))
    work = rooted(doc.get("work_dir", f"assets_raw/chapters/{chapter}"))
    publish = rooted(doc.get("publish_dir", f"public/videos/{chapter}"))
    for voice, url in doc.get("voice_references", {}).items():
        if voice not in VOICES or urlsplit(url).scheme != "https":
            raise ValueError("voice_references 需要已知声线名和 HTTPS 音频地址")
        h3.https_url(url)
    if publish == work / "raw" or publish == work / "preview":
        raise ValueError("publish_dir 与 raw/preview 目录冲突")
    for shot in shots:
        sid, node = identifier(shot["id"]), identifier(shot["node"])
        if sid.casefold() in ids or node in nodes:
            raise ValueError(f"{sid}: 镜头 ID 和节点必须各自唯一")
        ids.add(sid.casefold())
        nodes.add(node)
        duration = shot["duration"]
        if type(duration) is not int or not 5 <= duration <= 15:
            raise ValueError(f"{sid}: H3 时长应为 5–15 整秒")
        if shot["type"] not in ("cutscene", "loop") or not isinstance(shot["prompt"], str) or not shot["prompt"].strip():
            raise ValueError(f"{sid}: 检查 type 和 prompt")
        refs = shot["anchors"]
        if not isinstance(refs, list) or not 1 <= len(refs) <= 9:
            raise ValueError(f"{sid}: 每镜需要 1–9 张参考图")
        kinds, files = set(), set()
        for ref in refs:
            kind = ref["kind"]
            p = (anchors / ref["file"]).resolve()
            if kind not in ("character", "scene", "prop", "prev_last_frame") or ref.get("role", "reference_image") != "reference_image":
                raise ValueError(f"{sid}: 无效参考图类型或 role")
            if kind == "prev_last_frame" and kind in kinds:
                raise ValueError(f"{sid}: 只能指定一张开场对齐的上一镜尾帧")
            if not p.is_relative_to(anchors) or not p.is_file() or p.suffix.lower() not in (".png", ".jpg", ".jpeg"):
                raise ValueError(f"{sid}: 参考图必须是 anchor_dir 内的 PNG/JPEG 文件: {p}")
            if p in files:
                raise ValueError(f"{sid}: 重复参考图 {p}")
            kinds.add(kind)
            files.add(p)
        if shot["type"] == "cutscene" and not {"character", "scene", "prop"} <= kinds:
            raise ValueError(f"{sid}: 过场需要角色三视图、场景四视角总卡、单件道具图")
        previous = 0
        if not isinstance(shot["dialogue"], list):
            raise ValueError(f"{sid}: dialogue 应为台词数组")
        for line in shot["dialogue"]:
            start, end = line["start"], line["end"]
            if not all(type(t) in (int, float) and math.isfinite(t) for t in (start, end)) or not previous <= start < end <= duration:
                raise ValueError(f"{sid}: 台词时间窗须按顺序排列，且位于镜头内")
            previous = end
            if line["voice"] not in VOICES or not isinstance(line["text"], str) or not line["text"].strip():
                raise ValueError(f"{sid}: 未知声线或空台词")
            if any(c in line["text"] for c in "{}\\\r\n"):
                raise ValueError(f"{sid}: 台词须为单行纯文本，不能含 ASS 控制符")
    return anchors, work, publish


def budget(text, window):
    # Count spoken letters/digits too, so mixed-language text cannot hide a voice overrun.
    chars = sum(c.isalnum() for c in text)
    pauses = sum(unicodedata.category(c).startswith("P") for c in text)
    required = chars / 3.8 + pauses * 0.35 + 1
    limit = max(0, math.floor((window - 1 - pauses * 0.35) * 3.8 + 1e-9))
    return chars, required, limit


def polish(text, limit, window, key):
    base = (os.environ.get("DEEPSEEK_BASE_URL") or "https://api.deepseek.com").rstrip("/")
    parts = urlsplit(base)
    if parts.scheme not in ("https", "http") or not parts.hostname:
        raise ValueError("DEEPSEEK_BASE_URL 需要完整的 API 地址")
    payload = {
        "model": os.environ.get("DEEPSEEK_MODEL") or "deepseek-flash",
        "messages": [
            {"role": "system", "content": f"精炼暗黑奇幻中文对白，保留原意，最多{limit}字，少用标点。"
             f"字数/3.8+标点数*0.35+1须在{window:.2f}秒内。只返回一句对白，不加引号或说明。"},
            {"role": "user", "content": text},
        ],
    }
    request = Request(base + "/chat/completions", json.dumps(payload).encode(),
                      {"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    with urlopen(request, timeout=60) as response:
        return json.load(response)["choices"][0]["message"]["content"].strip()


def validate_budget(doc, polish_dialogue=False):
    key = os.environ.get("DEEPSEEK_API_KEY")
    if polish_dialogue and not key:
        print("未设置 DEEPSEEK_API_KEY，跳过润色，继续本地校验。", file=sys.stderr)
    valid = True
    for shot in doc["shots"]:
        total = 0
        for i, line in enumerate(shot["dialogue"], 1):
            window = line["end"] - line["start"]
            chars, required, limit = budget(line["text"], window)
            if required > window + 1e-9 and polish_dialogue and key and limit:
                candidate = polish(line["text"], limit, window, key)
                new_chars, new_duration, new_limit = budget(candidate, window)
                if 0 < new_chars <= limit and new_duration <= window + 1e-9:
                    line["text"] = candidate
                    chars, required, limit = new_chars, new_duration, new_limit
            over = required > window + 1e-9
            valid &= not over
            total += required
            status = "超时" if over else "通过"
            print(f"{shot['id']} 台词 {i}: {status}，{chars} 字，需求 {required:.2f}s / "
                  f"预算 {window:.2f}s，按当前标点建议最多 {limit} 字", file=sys.stderr)
        print(f"{shot['id']} 全镜需求 {total:.2f}s / {shot['duration']}s", file=sys.stderr)
    if not valid:
        raise ValueError("台词超出预算，请缩短或调整时间窗")
