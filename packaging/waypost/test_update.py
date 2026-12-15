from io import BytesIO
from pathlib import Path
import tarfile
import tempfile
import unittest

from update import digest, install, unpack


class WaypostRelease(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.archive = self.root / "waypost-web.tar.gz"

    def package(self, asset="assets/main.js", kind=tarfile.REGTYPE):
        with tarfile.open(self.archive, "w:gz") as bundle:
            for name, body in [
                ("./index.html", b'<title>Waypost</title><script src="/assets/main.js"></script>'),
                ("./" + asset, b"example"),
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
