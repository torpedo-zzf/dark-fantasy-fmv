#!/usr/bin/env python3
"""《沉没圣堂的守夜人》章节制片 CLI。"""

import argparse
from contextlib import contextmanager
import fcntl
import json
from pathlib import Path
from urllib.error import HTTPError

import generate_h3_videos as h3
from chapter_validate import check_manifest, save_json, validate_budget


@contextmanager
def chapter_lock(work):
    work.mkdir(parents=True, exist_ok=True)
    with (work / ".pipeline.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError(f"另一项制片任务正在使用 {work}") from None
        yield


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=["validate", "generate", "mix", "run"])
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--dry-run", action="store_true", help="离线打印 H3 请求")
    parser.add_argument("--no-grade", action="store_true", help="混音导出时关闭全章暗黑哥特电影调色")
    parser.add_argument("--no-bgm", action="store_true", help="混音导出时仅保留同期声与环境底床")
    parser.add_argument("--jobs", type=int, default=2, help="并行 H3 任务数")
    parser.add_argument("--polish-dialogue", action="store_true")
    parser.add_argument("--output", type=Path, help="保存通过校验的润色配置")
    args = parser.parse_args()
    if args.jobs < 1 or (args.dry_run and args.stage not in ("generate", "run")):
        parser.error("请检查 --jobs 和 --dry-run")
    if args.output and not args.polish_dialogue:
        parser.error("--output 用于保存 --polish-dialogue 的结果")
    if args.polish_dialogue:
        if args.stage != "validate":
            parser.error("--polish-dialogue 适用于 validate 阶段")
        if not args.output:
            args.output = args.manifest.with_suffix(".polished.json")
        if args.output.resolve() == args.manifest.resolve():
            parser.error("--output 必须与原始 manifest 不同")
    config = {}
    try:
        doc = json.loads(args.manifest.read_text(encoding="utf-8"))
        anchors, work, publish = check_manifest(doc)
        validate_budget(doc, args.polish_dialogue)
        if args.output:
            check_manifest(doc)
            save_json(args.output, doc)
            print(f"已保存 {args.output}")
        if args.stage == "validate":
            return
        from chapter_h3 import generate
        from chapter_mix import mix
        if args.stage != "mix":
            config = h3.load_config()
        if args.dry_run:
            generate(doc, anchors, work, config, args.jobs, True)
            return
        with chapter_lock(work):
            if args.stage in ("generate", "run"):
                generate(doc, anchors, work, config, args.jobs, False)
            if args.stage in ("mix", "run"):
                mix(doc, work, publish, grade=not args.no_grade, bgm=not args.no_bgm)
    except Exception as exc:
        detail = h3.http_error(exc) if isinstance(exc, HTTPError) else str(exc)
        parser.exit(1, "失败: " + h3.redact(detail, config) + "\n")


if __name__ == "__main__":
    main()
