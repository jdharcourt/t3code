import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time

REPO = "jdharcourt/t3code"
ASSET = "t3code-web.tar.gz"
TAG = re.compile(r"t3code-(?:main|v\d+\.\d+\.\d+-nightly\.\d{8}\.\d+)-[0-9a-f]{12}")
ROOT = Path.home() / "Library/Application Support/T3 Code Frontend"
MIB = 1024 * 1024


def fetch(url, limit, destination):
    subprocess.run([
        "curl", "-q", "--fail", "--silent", "--show-error", "--location",
        "--proto", "=https", "--proto-redir", "=https", "--max-redirs", "4",
        "--max-filesize", str(limit), "--retry", "2", "--max-time", "180",
        "--output", str(destination), url
    ], check=True)
    if destination.stat().st_size > limit:
        raise ValueError("Download exceeds its size limit")


def digest(path):
    checksum = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(MIB), b""):
            checksum.update(chunk)
    return "sha256:" + checksum.hexdigest()


def unpack(archive, expected, staging):
    if not expected or digest(archive) != expected:
        raise ValueError("Release digest mismatch")
    total = 0
    with tarfile.open(archive, "r|gz") as bundle:
        for index, member in enumerate(bundle):
            path = Path(member.name)
            total += member.size
            if (index >= 8000 or total > 512 * MIB or member.size < 0
                    or path.is_absolute() or ".." in path.parts
                    or not re.fullmatch(r"[a-zA-Z0-9._/+@=-]{1,400}", member.name)):
                raise ValueError("Unexpected archive path or size")
            if member.isdir():
                continue
            if not member.isfile() or not path.parts:
                raise ValueError("Only regular files are supported")
            target = staging / path
            target.parent.mkdir(parents=True, exist_ok=True)
            with bundle.extractfile(member) as source, target.open("xb") as output:
                shutil.copyfileobj(source, output, MIB)
    html = (staging / "index.html").read_text()
    entries = re.findall(r'<script\b[^>]*\bsrc="/([a-zA-Z0-9._/+@=-]+)"', html)
    if ("<title>T3 Code" not in html or not entries or not any(name.startswith("assets/") for name in entries)
            or not all((staging / name).is_file() for name in entries)):
        raise ValueError("Incomplete T3 Code build")


def install(staging, root, tag):
    web = root / "web"
    current = web / "index.html"
    if web.is_symlink() or current.is_symlink():
        raise ValueError("Unexpected link at installation path")
    if current.exists() and "<title>T3 Code" not in current.read_text():
        raise ValueError("The chosen folder contains another application")
    files = [file for file in staging.rglob("*") if file.is_file()]
    for path in files:
        dest = web / path.relative_to(staging)
        if any(parent.is_symlink() for parent in dest.parents if parent.is_relative_to(web)):
            raise ValueError("Unexpected link in installation path")
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists() and not dest.is_file():
            raise ValueError("Unexpected directory in installation path")

    state = root / "installed.json"
    previous = json.loads(state.read_text()) if state.exists() else {}
    managed = {str(f.relative_to(staging)): digest(f) for f in files}
    for path in files:
        if path != staging / "index.html":
            path.replace(web / path.relative_to(staging))
    (staging / "index.html").replace(current)
    for name, old_digest in previous.get("files", {}).items():
        if name in managed or not re.fullmatch(r"assets/[a-zA-Z0-9._+@=-]+", name):
            continue
        path = web / name
        if not path.is_symlink() and path.is_file() and digest(path) == old_digest:
            path.unlink()
    record = staging / "installed.json"
    record.write_text(json.dumps({"tag": tag, "files": managed}))
    record.replace(state)


def update(root, *, automatic=False):
    if root.is_symlink():
        raise ValueError("Unexpected link at T3 Code root")
    root.mkdir(exist_ok=True, parents=True, mode=0o700)
    with tempfile.TemporaryDirectory(dir=root) as work:
        tmp = Path(work)
        metadata = tmp / "release.json"
        fetch(f"https://api.github.com/repos/{REPO}/releases/latest", MIB, metadata)
        release = json.loads(metadata.read_text())
        tag = release["tag_name"]
        if not TAG.fullmatch(tag) or release["draft"] or release["prerelease"]:
            raise ValueError("Unexpected T3 Code release")
        state = root / "installed.json"
        if state.exists() and (root / "web/index.html").is_file() and json.loads(state.read_text()).get("tag") == tag:
            print(f"Already running {tag}")
            return
        if automatic:
            # Do not install stale releases, manual uploads or unmerged branch builds.
            head = tmp / "main.json"
            fetch(f"https://api.github.com/repos/{REPO}/git/ref/heads/main", MIB, head)
            sha = json.loads(head.read_text())["object"]["sha"]
            if (release["author"]["login"] != "github-actions[bot]"
                    or release["target_commitish"] != sha or not tag.endswith("-" + sha[:12])):
                raise ValueError("Waiting for a tested release of current main")
        assets = [asset for asset in release["assets"] if asset["name"] == ASSET]
        if len(assets) != 1 or not 0 < assets[0]["size"] <= 192 * MIB:
            raise ValueError("Missing or oversized frontend")
        archive = tmp / ASSET
        fetch(f"https://github.com/{REPO}/releases/download/{tag}/{ASSET}", assets[0]["size"], archive)
        staging = tmp / "staging"
        unpack(archive, assets[0]["digest"], staging)
        if automatic and not (staging / "cloud-agent.mjs").stat().st_size:
            raise ValueError("Missing cloud bridge")
        install(staging, root, tag)
        print(f"Installed {tag} in {root / 'web'}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Install the latest tested T3 Code frontend on this Mac.")
    parser.add_argument("--follow", action="store_true", help="Check every 30 minutes until you close this command.")
    parser.add_argument("--automatic", choices=["Waypost", "T3 Code Frontend"])
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("Use the web archive from the T3 Code release on this platform.")
    os.umask(0o077)
    while True:
        try:
            if args.automatic:
                update(ROOT.parent / args.automatic, automatic=True)
            else:
                update(ROOT)
        except (OSError, KeyError, TypeError, ValueError, tarfile.TarError, subprocess.CalledProcessError) as error:
            print(f"T3 Code update failed. {error}", file=sys.stderr)
            if not args.follow:
                sys.exit(1)
        if not args.follow:
            break
        time.sleep(1800)
