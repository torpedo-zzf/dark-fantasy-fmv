"""Measure source audio, mix both renditions and export storyGraph subtitle arrays."""

import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from chapter_h3 import inspect_raw
from chapter_validate import FADE, VOICES, rooted, save_json
import generate_h3_videos as h3


# A single split-tone grade for the chapter. Preserve face luminance and keep
# the grain after the loop dissolve so its texture stays even through the seam.
DARK_GOTHIC_GRADE = (
    "eq=contrast=1.025:brightness=-0.003:saturation=0.95,"
    "colorbalance=rs=-0.018:gs=0.006:bs=0.016:rh=0.024:gh=0.009:bh=-0.018:pl=1,"
    "format=yuv420p,noise=c0s=3:c0f=t"
)


def ffmpeg(args, cwd=None, log=False):
    result = subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-y", "-loglevel",
                             "info" if log else "error", *map(str, args)],
                            cwd=cwd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    if result.returncode:
        raise RuntimeError(result.stderr[-3500:])
    return result.stderr


def active_regions(raw, duration):
    # Analyze the unmixed, speech-band signal before adding the score or ambience.
    log = ffmpeg(["-i", raw, "-map", "0:a:0", "-af",
                  "highpass=f=150,lowpass=f=3800,silencedetect=noise=-35dB:d=0.15",
                  "-f", "null", "-"], log=True)
    active = []
    cursor = 0
    for event, value in re.findall(r"silence_(start|end):\s*([\d.eE+-]+)", log):
        t = min(duration, max(0, float(value)))
        if event == "start":
            if t > cursor:
                active.append((cursor, t))
            cursor = duration
        else:
            cursor = t
    if cursor < duration:
        active.append((cursor, duration))
    return active


def subtitles(raw, shot, duration):
    active = active_regions(raw, duration) if shot["dialogue"] else []
    cues = []
    for line in shot["dialogue"]:
        start, end = line["start"], min(line["end"], duration)
        hits = [(max(a, start), min(b, end)) for a, b in active if min(b, end) - max(a, start) >= 0.08]
        if hits and hits[-1][1] - hits[0][0] >= 0.2:
            lo, hi = hits[0][0], hits[-1][1]
            if lo <= start + 0.001 and hi >= end - 0.001:
                print(f"{shot['id']} {start:g}s: 时间窗内持续有声，验收时请核听对白边界", file=sys.stderr)
            start, end = lo, hi
        else:
            print(f"{shot['id']} {start:g}s: 未检出可靠活动，采用分镜时间窗，请核听", file=sys.stderr)
        name = "守墓大祭司" if line["voice"] == "high_priest" else VOICES[line["voice"]][0]
        if end > start:
            cues.append((start, end, name, line["text"]))
    return cues


def output_cues(cues, duration, loop):
    if not loop:
        return cues
    # Mix the tail over the first 450 ms. Move any tail dialogue to that same overlap.
    seam = duration - FADE
    result = []
    for start, end, name, text in cues:
        if start < seam:
            result.append((start, min(end, seam), name, text))
        if end > seam:
            result.append((max(0, start - seam), end - seam, name, text))
    return sorted(result)


def mix_audio(raw, score, ambience, duration, loop, cues, tmp, target):
    length = duration - FADE if loop else duration
    args = ["-i", raw]
    if ambience:
        args += ["-stream_loop", "-1", "-i", ambience]
    else:
        args += ["-f", "lavfi", "-i", "anoisesrc=color=brown:amplitude=0.05:seed=42:r=48000"]
    fmt = f"aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration={duration},asetpts=PTS-STARTPTS"
    graph = [f"[0:a:0]{fmt}[native]", f"[1:a:0]{fmt},lowpass=f=1000,volume=0.2[room]"]
    if score is None:
        graph.append("[native][room]amix=inputs=2:normalize=0:duration=first[mixed]")
    else:
        args += ["-stream_loop", "-1", "-i", score]
        gate = "+".join(f"between(t,{a:.6f},{b:.6f})" for a, b, _, _ in cues) or "0"
        graph.extend(["[native]asplit[scene][key]", f"[2:a:0]{fmt},volume=0.22[music]",
                      f"[key]highpass=f=150,lowpass=f=3800,volume='if({gate},1,0)':eval=frame[voice]",
                      "[music][voice]sidechaincompress=threshold=0.02:ratio=8:attack=15:release=350[ducked]",
                      "[scene][ducked][room]amix=inputs=3:normalize=0:duration=first[mixed]"])
    if loop:
        graph.extend(["[mixed]asplit=2[a][b]",
                      f"[a]atrim=start={length},asetpts=PTS-STARTPTS[tail]",
                      f"[b]atrim=end={length},asetpts=PTS-STARTPTS[body]",
                      f"[tail][body]acrossfade=d={FADE}:c1=tri:c2=tri[out]"])
    else:
        graph.append("[mixed]anull[out]")
    wav = tmp / "premix.wav"
    ffmpeg([*args, "-filter_complex", ";".join(graph), "-map", "[out]", "-c:a", "pcm_f32le", wav])
    return wav, normalization_filter(wav, target)


def normalization_filter(wav, target):
    norm = f"loudnorm=I={target}:TP=-1.5:LRA=11"
    report = ffmpeg(["-i", wav, "-af", norm + ":print_format=json", "-f", "null", "-"], log=True)
    stats = json.loads(report[report.rindex("{"):report.rindex("}") + 1])
    measured = {"measured_I": "input_i", "measured_LRA": "input_lra", "measured_TP": "input_tp",
                "measured_thresh": "input_thresh", "offset": "target_offset"}
    for option, key in measured.items():
        if not math.isfinite(float(stats[key])):
            raise ValueError("预混音响度无法测量，请检查输入音轨")
        norm += f":{option}={stats[key]}"
    # Rebuild PTS from samples after loudnorm's internal resampling. Its
    # dynamic fallback can otherwise leave an audible gap in the AAC track.
    return norm + ":linear=true,aresample=48000,asetpts=N/SR/TB"


def ass_time(seconds):
    t = round(seconds * 100)
    return f"{t // 360000}:{t // 6000 % 60:02}:{t // 100 % 60:02}.{t % 100:02}"


def write_ass(path, cues):
    header = """[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0
ScaledBorderAndShadow: yes
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Songti SC,44,&H00E6EEF5,&H000000FF,&H00080A0D,&H96000000,1,0,0,0,100,100,1.5,0,1,2.2,1.6,2,120,120,58,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    rows = [f"Dialogue: 0,{ass_time(a)},{ass_time(b)},Default,,0,0,0,,"
            + r"{\c&H6CB4D8&}" + name + "：" + r"{\c&HE6EEF5&}" + text
            for a, b, name, text in cues]
    path.write_text(header + "\n".join(rows) + "\n", encoding="utf-8")


def verify_loudness(game, wav, norm, length, target):
    gain = 0.0
    for attempt in range(3):
        report = ffmpeg(["-i", game, "-vn", "-af", "loudnorm=print_format=json",
                         "-f", "null", "-"], log=True)
        stats = json.loads(report[report.rindex("{"):report.rindex("}") + 1])
        loudness = float(stats["input_i"])
        if not math.isfinite(loudness):
            raise ValueError(f"{game}: 成片响度无法测量")
        error = target - loudness
        if abs(error) <= 0.5:
            return loudness
        if attempt == 2:
            break

        # Re-encode from the premix each time, retaining the first pass's video.
        gain += error
        print(f"{game.name}  {loudness:.2f} LUFS  第 {attempt + 1} 次增益修正 {error:+.2f} dB")
        corrected = game.with_suffix(".adjusted.mp4")
        limiter = "aresample=192000,alimiter=limit=0.841395:level=false:latency=true,aresample=48000,asetpts=N/SR/TB"
        ffmpeg(["-i", game, "-i", wav, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy",
                "-af", f"{norm},volume={gain:.3f}dB,{limiter}", "-t", f"{length:.6f}",
                "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", corrected])
        corrected.replace(game)
    raise ValueError(f"{game}: 成片响度超差 {loudness:.2f} LUFS")


def video_filters(loop, length, grade):
    fit = ("scale=1920:1080:force_original_aspect_ratio=decrease:force_divisible_by=2,"
           "pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1")
    finish = DARK_GOTHIC_GRADE if grade else "format=yuv420p"
    if loop:
        graph = (f"[0:v:0]{fit},fps=30,settb=AVTB,split[a][b];"
                 f"[a]trim=start={length:.6f},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration={FADE}[tail];"
                 f"[b]trim=end={length:.6f},setpts=PTS-STARTPTS[body];"
                 f"[tail][body]xfade=duration={FADE}:offset=0,{finish}[v]")
        return ["-filter_complex", graph, "-map", "[v]"]
    return ["-map", "0:v:0", "-vf", f"{fit},{finish}"]


def render(shot, raw, score, ambience, tmp, game, preview, *, grade=True):
    _, duration = inspect_raw(raw, shot)
    loop = shot["type"] == "loop"
    length = duration - FADE if loop else duration
    original = subtitles(raw, shot, duration)
    cues = output_cues(original, duration, loop)
    target_lufs = -22 if loop else -15.5
    wav, norm = mix_audio(raw, score, ambience, duration, loop, original, tmp, target_lufs)
    video = video_filters(loop, length, grade)
    encode = ["-c:v", "libx264", "-crf", "20", "-preset", "fast", "-pix_fmt", "yuv420p"]
    ffmpeg(["-i", raw, "-i", wav, *video, "-map", "1:a:0", "-af", norm,
            "-t", f"{length:.6f}", *encode, "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", game])
    loudness = verify_loudness(game, wav, norm, length, target_lufs)
    if cues:
        write_ass(tmp / "dialogue.ass", cues)
        ffmpeg(["-i", game, "-map", "0:v:0", "-map", "0:a:0", "-vf", "ass=dialogue.ass", *encode,
                "-c:a", "copy", "-movflags", "+faststart", preview], cwd=tmp)
    else:
        shutil.copyfile(game, preview)
    for target in (game, preview):
        streams = h3.probe(target)["streams"]
        video = next(s for s in streams if s["codec_type"] == "video")
        audio = next(s for s in streams if s["codec_type"] == "audio")
        if (video["width"], video["height"], video["codec_name"], audio["codec_name"]) != (1920, 1080, "h264", "aac"):
            raise ValueError(f"{target}: 编码规格不符")
        if any(abs(float(s["duration"]) - length) > 0.1 for s in (video, audio)):
            raise ValueError(f"{target}: 音视频轨时长与预期 {length:.3f}s 不符")
    print(f"{shot['id']}  {length:.3f}s  {loudness:.2f} LUFS")
    return [{"start": round(a, 3), "end": round(b, 3), "text": f"{name}：{text}"} for a, b, name, text in cues]


def mix(doc, work, publish, *, grade=True, bgm=True):
    score = rooted(doc.get("bgm", "public/audio/sanctuary_score.mp3")) if bgm else None
    ambience = rooted(doc["ambience"]) if doc.get("ambience") else None
    for source in [score, *([ambience] if ambience else []), *(work / "raw" / (s["id"] + ".mp4") for s in doc["shots"])]:
        if source is not None and not source.is_file():
            raise FileNotFoundError(source)
    publish.mkdir(parents=True, exist_ok=True)
    previews = work / "preview"
    previews.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=work) as staging, tempfile.TemporaryDirectory(dir=publish) as out:
        tmp = Path(staging)
        timelines = {}
        for shot in doc["shots"]:
            name = shot["id"] + ".mp4"
            timelines[shot["node"]] = {"subtitles": render(shot, work / "raw" / name, score, ambience,
                                                          tmp, Path(out) / name, tmp / name, grade=grade)}
        for shot in doc["shots"]:
            name = shot["id"] + ".mp4"
            (Path(out) / name).replace(publish / name)
            (tmp / name).replace(previews / name)
        save_json(work / "subtitles.json", {"nodes": timelines})
    print(f"游戏版 {publish}\n验收版 {previews}\n字幕 {work / 'subtitles.json'}")
