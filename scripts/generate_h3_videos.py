#!/usr/bin/env python3
"""Generate the Nightwatch clips through Metaso and publish verified web MP4s."""

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from email.utils import formatdate
from fractions import Fraction
import hmac
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4
from xml.etree import ElementTree


ROOT = Path(__file__).resolve().parents[1]
FRAMES = ROOT / "assets_raw/comfy_frames"
RAW = ROOT / "assets_raw/muse_videos"
PUBLIC = ROOT / "public/videos"
DEFAULT_API = "https://metaso.cn/api/minimax/v2"
DURATION = 5
RESOLUTION = "2K"  # MiniMax-H3 supports 768P and 2K generation.
LOOP_FADE = 0.5
POLL_INTERVAL = 15
POLL_TIMEOUT = 45 * 60


@dataclass(frozen=True)
class Clip:
    filename: str
    frame: str
    prompt: str
    loop: bool = True


CLIPS = (
    Clip(
        "muse_intro_sanctuary.mp4", "kf_01_sanctuary_hub_cloak.png",
        "Locked static camera, seamless ambient idle loop inside a rain-slicked sunken Gothic cathedral: "
        "gentle rain falls outside and ripples in wet stone puddles, warm amber firelight flickers inside "
        "the wrought-iron lantern, subtle draft gently stirs the Nightwatch woman's dark bob hair and weathered "
        "obsidian cloak as she breathes calmly, faint glowing embers drift off the runed greatsword on the right "
        "altar. Atmospheric cathedral rain and quiet fire crackle.",
    ),
    Clip(
        "outfit_ash_regalia.mp4", "kf_02_wardrobe_ash_regalia.png",
        "Locked static camera, seamless ambient idle loop inside a rain-slicked sunken Gothic cathedral: "
        "gentle rain ripples across wet flagstones, warm amber firelight flickers inside the wrought-iron lantern, "
        "subtle air current gently stirs the Nightwatch woman's dark bob hair and silver-embroidered ceremonial "
        "ash coat as she breathes calmly, faint glowing embers drift off the runed greatsword on the right altar.",
    ),
    Clip(
        "outfit_travel_mantle.mp4", "kf_03_wardrobe_travel_mantle.png",
        "Locked static camera, seamless ambient idle loop inside a rain-slicked sunken Gothic cathedral: "
        "gentle rain ripples across wet flagstones, warm amber firelight flickers inside the wrought-iron lantern, "
        "subtle draft gently stirs the Nightwatch woman's dark bob hair, fur-trimmed collar, and weathered leather "
        "travel mantle as she breathes calmly, faint glowing embers drift off the runed greatsword on the right altar.",
    ),
    Clip(
        "secret_door_awakening.mp4", "kf_04_secret_door_awakening.png",
        "Dramatic 3A dark-fantasy game cutscene: the Nightwatch woman strains and wrenches the blazing amber-runed "
        "broken greatsword upward out of the cracked stone altar, sparks and ash bursting into the rain-filled air; "
        "behind her, the colossal carved Gothic basalt secret door groans and splits wider open with blinding golden "
        "ember light and billowing mist, intense cinematic rim lighting, thunderous ancient stone rumble and metallic resonance.",
        loop=False,
    ),
)


def load_config():
    config = {}
    env_path = ROOT / ".env"
    if env_path.exists():
        for line in env_path.read_text().splitlines():
            key, sep, raw = line.strip().removeprefix("export ").partition("=")
            key = key.strip()
            if sep and key.startswith(("METASO_", "OSS_")):
                try:
                    config[key] = " ".join(shlex.split(raw, comments=True))
                except ValueError:
                    raise ValueError(f"Invalid quoting for {key} in .env") from None
    config.update({k: v for k, v in os.environ.items() if k.startswith(("METASO_", "OSS_"))})
    return config


def redact(message, config):
    for name in ("METASO_API_KEY", "OSS_ACCESS_KEY_ID", "OSS_ACCESS_KEY_SECRET", "OSS_SECURITY_TOKEN"):
        secret = config.get(name)
        if secret:
            message = message.replace(secret, "[redacted]").replace(quote(secret, safe=""), "[redacted]")
    return re.sub(r'https?://[^\s<>"\']+', "[URL redacted]", message)


def https_url(value):
    url = value.rstrip("/")
    if "://" not in url:
        url = "https://" + url
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password:
        raise ValueError("Expected an HTTPS URL without user credentials")
    return url


def http_error(error):
    body = error.read(8192).decode(errors="replace").strip()
    try:
        xml = ElementTree.fromstring(body)
    except ElementTree.ParseError:
        return f"HTTP {error.code}: {body or error.reason}"
    fields = [xml.findtext(name) for name in ("Code", "Message", "RequestId")]
    return f"HTTP {error.code}: {' | '.join(field for field in fields if field) or error.reason}"


class Oss:
    def __init__(self, config):
        self.bucket = config["OSS_BUCKET"]
        self.access_key = config["OSS_ACCESS_KEY_ID"]
        self.secret = config["OSS_ACCESS_KEY_SECRET"].encode()
        self.token = config.get("OSS_SECURITY_TOKEN", "")
        self.ttl = int(config.get("OSS_SIGNED_GET_TTL_SECONDS") or "3600")
        if not 0 < self.ttl <= 32400:
            raise ValueError("OSS_SIGNED_GET_TTL_SECONDS must be between 1 and 32400")
        host = urlsplit(https_url(config["OSS_ENDPOINT"])).netloc
        if not host.startswith(f"{self.bucket}."):
            host = f"{self.bucket}.{host}"
        self.endpoint = "https://" + host
        self.download_endpoint = https_url(config.get("OSS_CUSTOM_DOMAIN") or self.endpoint)
        prefix = (config.get("OSS_STAGING_PREFIX") or "metaso-staging").strip("/")
        self.prefix = f"{prefix}/nightwatch-h3/{uuid4().hex}"

    def sign(self, value):
        return base64.b64encode(hmac.digest(self.secret, value.encode(), "sha1")).decode()

    def stage(self, frame):
        key = f"{self.prefix}/{frame.name}"
        path = "/" + quote(key, safe="/")
        resource = f"/{self.bucket}/{key}"
        date = formatdate(usegmt=True)
        headers = {"Content-Type": "image/png", "Date": date}
        oss_headers = ""
        if self.token:
            headers["x-oss-security-token"] = self.token
            oss_headers = f"x-oss-security-token:{self.token}\n"
        signature = self.sign(f"PUT\n\nimage/png\n{date}\n{oss_headers}{resource}")
        headers["Authorization"] = f"OSS {self.access_key}:{signature}"
        request = Request(self.endpoint + path, frame.read_bytes(), headers, method="PUT")
        with urlopen(request, timeout=90):
            pass

        expires = int(time.time()) + self.ttl
        params = {"OSSAccessKeyId": self.access_key, "Expires": expires}
        if self.token:
            params["security-token"] = self.token
            resource += f"?security-token={self.token}"
        params["Signature"] = self.sign(f"GET\n\n\n{expires}\n{resource}")
        url = f"{self.download_endpoint}{path}?{urlencode(params)}"
        with urlopen(Request(url, headers={"Range": "bytes=0-7"}), timeout=45) as response:
            if response.read(8) != b"\x89PNG\r\n\x1a\n":
                raise RuntimeError("OSS signed GET did not return a PNG")
        return url


class Metaso:
    def __init__(self, config):
        self.base_url = https_url(config.get("METASO_BASE_URL") or DEFAULT_API)
        if urlsplit(self.base_url).path.rstrip("/").endswith("/api/minimax"):
            self.base_url += "/v2"
        self.model = config.get("METASO_VIDEO_MODEL") or "MiniMax-H3"
        self.headers = {
            "Authorization": f"Bearer {config['METASO_API_KEY']}",
            "Accept": "application/json",
            "Content-Type": "application/json",
        }

    def request(self, path, payload=None):
        data = json.dumps(payload).encode() if payload is not None else None
        request = Request(self.base_url + path, data, self.headers)
        with urlopen(request, timeout=60) as response:
            return json.load(response)

    def submit(self, clip, image):
        content = [{"type": "text", "text": clip.prompt}]
        for role in ("first_frame", "last_frame") if clip.loop else ("first_frame",):
            content.append({"type": "image_url", "image_url": {"url": image}, "role": role})
        result = self.request("/video_generation", {
            "model": self.model, "content": content, "resolution": RESOLUTION,
            "duration": DURATION, "ratio": "adaptive", "fast_mode": False,
        })
        task_id = result.get("task", {}).get("id") or result.get("task_id")
        if not task_id:
            raise RuntimeError(f"Metaso submission returned no task ID: {result}")
        return str(task_id)

    def wait(self, filename, task_id):
        deadline = time.monotonic() + POLL_TIMEOUT
        previous = None
        while time.monotonic() < deadline:
            try:
                result = self.request("/query/video_generation/" + quote(task_id, safe=""))
            except HTTPError as error:
                if error.code not in (429, 500, 502, 503, 504):
                    raise
                error.close()
            except (URLError, TimeoutError):
                pass
            else:
                task = result.get("task", {})
                status = task.get("status")
                if status != previous:
                    print(f"{filename} task {task_id}: {status}", flush=True)
                    previous = status
                if status == "succeeded":
                    url = task.get("content", {}).get("url")
                    if not url:
                        raise RuntimeError(f"Metaso returned an empty video URL: {task}")
                    return https_url(url)
                if status not in ("queued", "pending", "preparing", "processing", "running", "submitted"):
                    raise RuntimeError(f"Metaso task {task_id}: {result}")
            time.sleep(POLL_INTERVAL)
        raise TimeoutError(f"Metaso task {task_id} did not finish within {POLL_TIMEOUT // 60} minutes")


def probe(path):
    return json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path),
    ]))


def transcode(clip, source, target):
    fit = (
        "scale=1920:1080:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,"
        "pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1"
    )
    video_args = ["-map", "0:v:0", "-vf", fit]
    if clip.loop:
        video = next(stream for stream in probe(source)["streams"] if stream["codec_type"] == "video")
        duration = float(video["duration"])
        fade_start = duration - LOOP_FADE - float(3 / Fraction(video["avg_frame_rate"]))
        # H3 can drift from the final reference. Hold the first frame for the last two frames.
        video_args = [
            "-filter_complex",
            f"[0:v:0]{fit},split[body][head];"
            "[head]trim=end_frame=1,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop=-1[anchor];"
            f"[body][anchor]xfade=transition=fade:duration={LOOP_FADE}:offset={fade_start:.6f}[loop]",
            "-map", "[loop]", "-t", str(duration),
        ]
    subprocess.run([
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", str(source),
        *video_args, "-map", "0:a:0", "-c:v", "libx264", "-crf", "23", "-preset", "medium", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(target),
    ], check=True)


def verify(target):
    result = probe(target)
    video = next(stream for stream in result["streams"] if stream["codec_type"] == "video")
    audio = next(stream for stream in result["streams"] if stream["codec_type"] == "audio")
    duration = float(result["format"]["duration"])
    if (video["width"], video["height"], video["codec_name"], audio["codec_name"]) != (1920, 1080, "h264", "aac"):
        raise RuntimeError("Web encode is not 1920x1080 H.264 with AAC audio")
    # H3 can return a few additional frames at the requested duration.
    if abs(duration - DURATION) > 0.25:
        raise RuntimeError(f"Unexpected duration: {duration:.3f}s")
    return f"{target.stat().st_size:,} bytes, 1920x1080 H.264 + AAC, {duration:.3f}s"


def publish(clip, url):
    # Replace existing clips only after the staged encode passes ffprobe.
    with tempfile.TemporaryDirectory(dir=RAW) as raw_dir, tempfile.TemporaryDirectory(dir=PUBLIC) as web_dir:
        raw = Path(raw_dir) / clip.filename
        web = Path(web_dir) / clip.filename
        with urlopen(url, timeout=120) as response, raw.open("wb") as target:
            shutil.copyfileobj(response, target)
        transcode(clip, raw, web)
        description = verify(web)
        raw.replace(RAW / clip.filename)
        web.replace(PUBLIC / clip.filename)
        return description


def run_clip(clip, task_id, oss, metaso):
    if not task_id:
        try:
            image = oss.stage(FRAMES / clip.frame)
        except HTTPError as error:
            raise RuntimeError(f"OSS staging: {http_error(error)}") from None
        task_id = metaso.submit(clip, image)
        print(f"{clip.filename} submitted: {task_id}", flush=True)
    video_url = metaso.wait(clip.filename, task_id)
    description = publish(clip, video_url)
    return task_id, description


def main(config):
    filenames = [clip.filename for clip in CLIPS]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", action="append", choices=filenames, help="Generate only the named output")
    parser.add_argument("--resume", action="append", metavar="OUTPUT=TASK_ID", help="Fetch an existing task without resubmitting")
    args = parser.parse_args()
    resume = {}
    for entry in args.resume or []:
        filename, _, task_id = entry.partition("=")
        if filename not in filenames or not re.fullmatch(r"[A-Za-z0-9_-]+", task_id):
            parser.error("--resume requires a known filename and task ID")
        resume[filename] = task_id
    selected = set(args.only or []) | set(resume) or set(filenames)
    clips = [clip for clip in CLIPS if clip.filename in selected]
    new_clips = [clip for clip in clips if clip.filename not in resume]
    for tool in ("ffmpeg", "ffprobe"):
        if not shutil.which(tool):
            raise RuntimeError(f"Required tool: {tool}")
    for clip in new_clips:
        if not (FRAMES / clip.frame).is_file():
            raise FileNotFoundError(FRAMES / clip.frame)

    metaso = Metaso(config)
    oss = Oss(config) if new_clips else None
    balance = metaso.request("/credits/balance").get("balance")
    if not isinstance(balance, (int, float)):
        raise RuntimeError("Metaso balance response is missing a numeric balance")
    if new_clips and balance <= 0:
        raise RuntimeError(f"Metaso credit balance is {balance:g}")
    print(f"Metaso credit balance: {balance:g}", flush=True)
    RAW.mkdir(parents=True, exist_ok=True)
    PUBLIC.mkdir(parents=True, exist_ok=True)
    failures = 0
    with ThreadPoolExecutor(max_workers=len(clips)) as pool:
        pending = {pool.submit(run_clip, clip, resume.get(clip.filename), oss, metaso): clip for clip in clips}
        for future in as_completed(pending):
            clip = pending[future]
            try:
                task_id, description = future.result()
                print(f"{clip.filename} published from task {task_id}: {description}", flush=True)
            except Exception as error:
                failures += 1
                detail = http_error(error) if isinstance(error, HTTPError) else str(error)
                print(f"{clip.filename} failed: {redact(detail, config)}", file=sys.stderr, flush=True)
    return int(bool(failures))


if __name__ == "__main__":
    settings = {}
    try:
        settings = load_config()
        sys.exit(main(settings))
    except Exception as error:
        detail = http_error(error) if isinstance(error, HTTPError) else str(error)
        sys.exit(redact(detail, settings))
