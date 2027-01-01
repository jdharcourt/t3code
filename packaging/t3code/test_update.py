from io import BytesIO
from pathlib import Path
import json
import plistlib
import shutil
import tarfile
import tempfile
import unittest

from unittest.mock import patch

from automatic import configure, LABEL
from update import digest, install, unpack, update


class T3CodeRelease(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.archive = self.root / "t3code-web.tar.gz"

    def package(self, asset="assets/main.js", kind=tarfile.REGTYPE, bridge=False):
        with tarfile.open(self.archive, "w:gz") as bundle:
            for name, body in [
                ("./index.html", b'<title>T3 Code</title><script src="/assets/main.js"></script>'),
                ("./" + asset, b"example"),
                *([("./cloud-agent.mjs", b"bridge")] if bridge else []),
            ]:
                entry = tarfile.TarInfo(name)
                entry.size = len(body)
                if name != "./index.html":
                    entry.type = kind
                bundle.addfile(entry, BytesIO(body))
        return digest(self.archive)

    def test_only_complete_verified_builds_replace_the_entry_point(self):
        first = self.root / "first"
        unpack(self.archive, self.package(), first)
        install(first, self.root, "one")
        current = self.root / "web/index.html"
        original = current.read_bytes()
        with self.assertRaises(ValueError):
            unpack(self.archive, "sha256:wrong", self.root / "bad")
        with self.assertRaises(ValueError):
            unpack(self.archive, self.package("assets/other.js"), self.root / "broken")
        self.assertEqual(current.read_bytes(), original)
        self.assertEqual((self.root / "web/assets/main.js").read_bytes(), b"example")

    def test_rejects_parent_paths_and_links(self):
        for i, (name, kind) in enumerate([
            ("../escape", tarfile.REGTYPE), ("assets/link", tarfile.SYMTYPE),
            ("assets/link", tarfile.LNKTYPE)
        ]):
            with self.assertRaises(ValueError):
                unpack(self.archive, self.package(name, kind), self.root / str(i))
        self.assertFalse((self.root / "escape").exists())

    def test_rejects_existing_link_in_target(self):
        staging = self.root / "unpacked"
        unpack(self.archive, self.package(), staging)
        web = self.root / "web"
        web.mkdir()
        (web / "assets").symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(ValueError):
            install(staging, self.root, "two")
        self.assertFalse((self.root / "main.js").exists())

    def test_automatic_release_requires_current_main_and_refreshes_once(self):
        sha = "a" * 40
        release = {
            "tag_name": "t3code-main-" + sha[:12], "target_commitish": sha,
            "author": {"login": "github-actions[bot]"}, "draft": False, "prerelease": False,
            "assets": [{"name": self.archive.name, "digest": self.package(bridge=True),
                        "size": self.archive.stat().st_size}],
        }
        head = "b" * 40

        def fetch(url, limit, dest):
            if url.endswith("/latest"):
                dest.write_text(json.dumps(release))
            elif url.endswith("/heads/main"):
                dest.write_text(json.dumps({"object": {"sha": head}}))
            else:
                shutil.copyfile(self.archive, dest)

        with patch("update.fetch", side_effect=fetch):
            with self.assertRaises(ValueError):
                update(self.root, automatic=True)
            self.assertFalse((self.root / "web").exists())
            head = sha
            release["author"]["login"] = "another-publisher"
            with self.assertRaises(ValueError):
                update(self.root, automatic=True)
            release["author"]["login"] = "github-actions[bot]"
            update(self.root, automatic=True)
            self.assertEqual((self.root / "web/cloud-agent.mjs").read_bytes(), b"bridge")
            index = self.root / "web/index.html"
            before = index.stat().st_ino
            update(self.root, automatic=True)
            self.assertEqual(index.stat().st_ino, before)

    @patch("automatic.subprocess.run")
    def test_enable_and_disable_legacy_frontend(self, run):
        support = self.root / "Library/Application Support/Waypost"
        web = support / "web"
        web.mkdir(parents=True)
        (web / "index.html").write_text("<title>T3 Code</title>")
        run.return_value.returncode = 1
        configure(self.root, True)
        agent = self.root / "Library/LaunchAgents" / (LABEL + ".plist")
        job = plistlib.loads(agent.read_bytes())
        self.assertEqual(job["ProgramArguments"][-2:], ["--automatic", "Waypost"])
        self.assertTrue(Path(job["ProgramArguments"][2]).is_file())
        self.assertEqual(run.call_args.args[0][1], "bootstrap")
        run.return_value.returncode = 0
        configure(self.root, False)
        self.assertEqual(run.call_args.args[0][1], "bootout")
        self.assertFalse(agent.exists())
        self.assertTrue((web / "index.html").exists())
