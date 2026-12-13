#!/usr/bin/env python3
"""Secrets audit for this folder: fails (exit 1) on anything that looks like a credential, a private key, an internal host or a
filled-in env file. Run before every commit: python3 scripts/audit-secrets.py"""
import os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIP_DIRS = {".git", "node_modules"}
SKIP_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".mp4"}
PATTERNS = [
    ("CoinGecko key", re.compile(r"\bCG-[A-Za-z0-9]{20,}\b")),
    ("generic api key assignment", re.compile(r"(?i)\b(api[_-]?key|secret|token|password|passwd|bearer)\b\s*[:=]\s*['\"][^'\"\s]{12,}['\"]")),
    ("env assignment with a value", re.compile(r"^(?:[A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD))=\S+", re.M)),
    ("PEM private key", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("hex private key (64 hex)", re.compile(r"\b0x[0-9a-fA-F]{64}\b")),
    ("Solana secret key array", re.compile(r"\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]")),
    ("AWS key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("GitHub token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b")),
    ("Slack token", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b")),
    ("JWT", re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b")),
    ("private IP address", re.compile(r"\b(?:10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)\b")),
    ("private provider env name", re.compile(r"\b(?:HELIUS|QUICKNODE|METASTREAMS|PRIVY|SHYFT|ALCHEMY|BIRDEYE|CODEX|GMGN)_[A-Z_]*\b")),
]
ALLOW = [re.compile(r"^COINGECKO_API_KEY=$"), re.compile(r"^X_POSTS=$")]

def main() -> int:
    findings = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            path = os.path.join(dirpath, name)
            rel = os.path.relpath(path, ROOT)
            if os.path.splitext(name)[1].lower() in SKIP_EXT or rel == os.path.join("scripts", "audit-secrets.py"):
                continue
            if name == ".env":
                findings.append((rel, 0, "a .env file is present (never commit it)"))
                continue
            try:
                text = open(path, encoding="utf-8").read()
            except (UnicodeDecodeError, OSError):
                continue
            for label, rx in PATTERNS:
                for m in rx.finditer(text):
                    line = text.count("\n", 0, m.start()) + 1
                    snippet = text.splitlines()[line - 1].strip() if text else ""
                    if any(a.match(snippet) for a in ALLOW):
                        continue
                    findings.append((rel, line, label))
    for rel, line, label in findings:
        print(f"FOUND {label}: {rel}:{line}")  # the match itself is never printed
    print(f"audit-secrets: {len(findings)} finding(s) in {ROOT}")
    return 1 if findings else 0

if __name__ == "__main__":
    sys.exit(main())
