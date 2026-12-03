"""Copy only redacted text diagnostics from the synthetic accounting live tests."""
import argparse
import json
from pathlib import Path
import re


RUNS = ("accounting-payment-live", "accounting-create-live-chromium", "accounting-create-live-webkit")
FILES = ("backend.log", "browser.log", "browser.json", "session/server-first.log", "session/server-second.log")
SECRET_FIELDS = (r"authorization|proxy-authorization|cookie|set-cookie|"
                 r"[a-z0-9._-]*(?:token|password|secret|api[_-]?key)")
SECRET_LINE = re.compile(rf"(?im)(\b(?:{SECRET_FIELDS})\b[\"']?\s*[:=]\s*)[^\r\n]+")
BEARER = re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]+=*")
JWT = re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")
URL_CREDENTIALS = re.compile(r"(\b[a-z][a-z0-9+.-]*://)[^\s/@]+@", re.I)


def redact(text):
    text = URL_CREDENTIALS.sub(r"\1[redacted]@", text)
    text = JWT.sub("[redacted JWT]", text)
    text = BEARER.sub("Bearer [redacted]", text)
    return SECRET_LINE.sub(r"\1[redacted]", text)


def redact_report(value):
    if isinstance(value, str):
        return redact(value)
    if isinstance(value, list):
        return [redact_report(item) for item in value]
    if isinstance(value, dict):
        return {
            key: "[redacted]" if re.fullmatch(SECRET_FIELDS, key, re.I) else redact_report(item)
            for key, item in value.items()
            if key not in ("attachments", "stdout", "stderr")
        }
    return value


def collect(build, output):
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    for run in RUNS:
        source = build / run
        if not source.is_dir() or source.is_symlink():
            continue
        for relative_path in FILES:
            path = source / relative_path
            if path.parent.is_symlink() or not path.is_file() or path.is_symlink():
                continue
            text = path.read_text(encoding="utf-8", errors="replace")
            if path.name == "browser.json":
                try:
                    text = json.dumps(redact_report(json.loads(text)), ensure_ascii=False, indent=2) + "\n"
                except json.JSONDecodeError:
                    # Preserve the other diagnostics if Playwright was interrupted while writing JSON.
                    continue
            else:
                text = redact(text)
            dest = output / run / path.name
            dest.parent.mkdir(mode=0o700, exist_ok=True)
            dest.write_text(text, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    collect(args.build, args.output)
