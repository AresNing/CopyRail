import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import release_ci as ci


class ReleaseTests(unittest.TestCase):
    def test_version(self):
        tags = ["v1.0.0", "v1.1.9", "v1.1.10", "v2.0.0-beta.1", "other"]
        self.assertEqual(ci.choose_tag("1.1.0", [], []), "v1.1.0")
        self.assertEqual(ci.choose_tag("1.1.0", tags, []), "v1.1.11")
        self.assertEqual(ci.choose_tag("1.1.0", tags, ["v1.1.10"]), "v1.1.10")
        self.assertEqual(ci.choose_tag("1.2.0", tags, []), "v1.2.0")

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.tag = "v1.1.1"
        self.sha = "f" * 40
        self.assets = {}
        for suffix in ("aarch64.dmg", "aarch64.zip", "third-party-sources.zip"):
            path = self.dir / ("CopyRail_1.1.1_" + suffix)
            path.write_bytes(b"test")
            self.assets[path.name] = dict(sha256=hashlib.sha256(b"test").hexdigest(), bytes=4)
        (self.dir / "RELEASE_MANIFEST.json").write_text(json.dumps(dict(
            version="1.1.1", architecture="arm64", minimumMacOS="13.0",
            appIdentifier="io.pasters.desktop", notarized=False, developerIDSigned=False,
            assets=self.assets)))
        sums = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in self.dir.iterdir()}
        (self.dir / "SHA256SUMS").write_text("".join(f"{sums[n]}  {n}\n" for n in sorted(sums)))
        env = patch.dict(os.environ, GITHUB_REPOSITORY=ci.REPO, GITHUB_REF="refs/heads/main",
                         GITHUB_EVENT_NAME="push", GITHUB_SHA=self.sha)
        env.start()
        self.addCleanup(env.stop)

    def test_tampered_download(self):
        ci.validate(self.dir, self.tag)
        next(self.dir.glob("*.dmg")).write_bytes(b"oops")
        with self.assertRaisesRegex(RuntimeError, "Asset mismatch"):
            ci.validate(self.dir, self.tag)

    def test_pull_request_cannot_publish(self):
        with patch.dict(os.environ, GITHUB_EVENT_NAME="pull_request"), patch.object(ci, "api") as api:
            with self.assertRaises(RuntimeError):
                ci.publish(self.tag, self.dir)
            api.assert_not_called()

    def simulate(self, mode):
        hashes = ci.validate(self.dir, self.tag)
        release = dict(id=1, html_url="mock", assets=[], tag_name=self.tag, prerelease=False)
        calls = []
        def run(*args):
            if args[0] == "git":
                return self.sha
            if args[1] == "api":
                return json.dumps([[release]] if "draft" in release else [[]])
            self.assertEqual(args[:3], ("gh", "release", "upload"))
            self.assertTrue(release["draft"])
            calls.append("upload")
            release["assets"] = [dict(name=n, digest="sha256:" + h) for n, h in hashes.items()]
            if mode == "corrupt":
                release["assets"].pop()
        def api(path, **kwargs):
            if path == "git/ref/heads/main":
                return {"object": {"sha": "other" if mode == "stale" else self.sha}}
            if path.startswith("git/matching-refs"):
                return []
            if path.startswith("commits/"):
                return {"sha": self.sha}
            if kwargs:
                calls.append("draft" if kwargs["draft"] else "publish")
                release.update(kwargs)
            return release
        with patch.object(ci, "run", run), patch.object(ci, "api", api):
            if mode == "corrupt":
                with self.assertRaisesRegex(RuntimeError, "digest mismatch"):
                    ci.publish(self.tag, self.dir)
            else:
                ci.publish(self.tag, self.dir)
                ci.publish(self.tag, self.dir)
        return calls

    def test_publish_once(self):
        self.assertEqual(self.simulate("ok"), ["draft", "upload", "publish"])

    def test_failed_upload_stays_draft(self):
        self.assertEqual(self.simulate("corrupt"), ["draft", "upload"])

    def test_superseded_main_skips_publish(self):
        self.assertEqual(self.simulate("stale"), [])
