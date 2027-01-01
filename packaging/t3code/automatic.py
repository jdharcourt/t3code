"""Opt in to the fork's tested releases for this macOS user only."""
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile

LABEL = "com.jdharcourt.t3code.frontend"
FOLDERS = ("Waypost", "T3 Code Frontend")


def configure(home, enable):
    support = home / "Library/Application Support"
    agent = home / "Library/LaunchAgents" / (LABEL + ".plist")
    domain = f"gui/{os.getuid()}"
    service = f"{domain}/{LABEL}"
    folder = None
    if enable:
        matches = [name for name in FOLDERS if (support / name / "web/index.html").is_file()]
        if len(matches) != 1:
            raise ValueError("Expected one installed frontend (Waypost or T3 Code Frontend).")
        folder = matches[0]
        root = support / folder
        web = root / "web"
        if root.is_symlink() or web.is_symlink() or "<title>T3 Code" not in (web / "index.html").read_text():
            raise ValueError("Not a supported T3 installation")
        agent.parent.mkdir(parents=True, exist_ok=True)
        script = root / "release-updater.py"
        job = {
            "Label": LABEL,
            "ProgramArguments": [sys.executable, "-I", str(script), "--automatic", folder],
            "RunAtLoad": True,
            "StartInterval": 300,
            "ProcessType": "Background",
            "StandardOutPath": str(root / "frontend-updates.log"),
            "StandardErrorPath": str(root / "frontend-updates.log"),
        }
        with tempfile.TemporaryDirectory(dir=root) as work:
            staged = Path(work) / "update.py"
            shutil.copyfile(Path(__file__).with_name("update.py"), staged)
            staged.replace(script)
    if subprocess.run(["launchctl", "print", service], stdout=subprocess.DEVNULL,
                      stderr=subprocess.DEVNULL).returncode == 0:
        subprocess.run(["launchctl", "bootout", service], check=True)
    if enable:
        with tempfile.NamedTemporaryFile(dir=agent.parent, delete=False) as stream:
            plistlib.dump(job, stream)
        Path(stream.name).replace(agent)
        subprocess.run(["launchctl", "bootstrap", domain, str(agent)], check=True)
        print(f"Automatic updates enabled for {folder}.")
    else:
        agent.unlink(missing_ok=True)
        print("Automatic updates disabled. Your installed frontend is unchanged.")


if __name__ == "__main__":
    if sys.platform != "darwin" or sys.version_info < (3, 9) or sys.argv[1:] not in (["enable"], ["disable"]):
        sys.exit("Use Enable or Disable on macOS with Python 3.9 or later.")
    os.umask(0o077)
    configure(Path.home(), sys.argv[1] == "enable")
