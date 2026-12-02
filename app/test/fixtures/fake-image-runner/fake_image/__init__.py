"""Stands in for an image model's runner in tests: takes the same flags, writes a small PNG."""
import argparse
import json
import os
import struct
import sys
import zlib
from pathlib import Path


def png(width, height, rgb):
    raw = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="command", required=True)
    g = sub.add_parser("generate")
    g.add_argument("--models", type=Path, required=True)
    g.add_argument("--output", type=Path, required=True)
    g.add_argument("--prompt", required=True)
    g.add_argument("--width", type=int, default=1024)
    g.add_argument("--height", type=int, default=1024)
    g.add_argument("--seed", type=int, default=42)
    g.add_argument("--precision", default="int8")
    g.add_argument("--reference", type=Path, action="append", default=[])
    a = p.parse_args()
    weights = a.models / "weights.bin"
    if not weights.is_file():
        print(f"Missing model file: {weights}", file=sys.stderr)
        return 1
    if "fail" in a.prompt:
        print('{"stage": "text"}', file=sys.stderr)
        print("The model ran out of memory", file=sys.stderr)
        return 1
    a.output.write_bytes(png(a.width // 64, a.height // 64, (255, 200, 0)))
    log = os.environ.get("FAKE_IMAGE_LOG")
    if log:
        Path(log).write_text(json.dumps({"prompt": a.prompt, "width": a.width, "height": a.height, "precision": a.precision, "references": [str(r) for r in a.reference]}))

    print(a.output)
    return 0
