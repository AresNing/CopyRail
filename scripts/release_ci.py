"""Version the disposable Actions checkout and publish only verified packages."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tomllib

REPO = "AresNing/CopyRail"
API = f"repos/{REPO}"
STABLE = re.compile(r"v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)")


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def run(*args):
    return subprocess.check_output(args, text=True).strip()


def version(tag):
    match = STABLE.fullmatch(tag)
    require(match, f"Invalid stable tag {tag}")
    return tuple(map(int, match.groups()))


def choose_tag(base, tags, current):
    floor = version("v" + base)
    stable = {version(tag): tag for tag in tags if STABLE.fullmatch(tag)}
    existing = [v for v, tag in stable.items() if tag in current]
    if existing:
        return stable[max(existing)]
    if not stable or max(stable) < floor:
        return "v" + base
    major, minor, patch = max(stable)
    return f"v{major}.{minor}.{patch + 1}"


def stamp(root, new):
    version("v" + new)
    cargo = root / "Cargo.toml"
    tauri = root / "apps/desktop/src-tauri/tauri.conf.json"
    lock = root / "Cargo.lock"
    base = tomllib.loads(cargo.read_text())["workspace"]["package"]["version"]
    require(json.loads(tauri.read_text())["version"] == base, "Tauri/Cargo version mismatch")
    data = lock.read_text().split("[[package]]")
    for i in range(1, len(data)):
        pkg = tomllib.loads(data[i])
        if "source" not in pkg:
            require(pkg["version"] == base, f"Workspace version mismatch: {pkg['name']}")
            data[i] = data[i].replace(f'version = "{base}"', f'version = "{new}"', 1)
    lock.write_text("[[package]]".join(data))
    cargo.write_text(cargo.read_text().replace(f'version = "{base}"', f'version = "{new}"', 1))
    config = json.loads(tauri.read_text())
    config["version"] = new
    tauri.write_text(json.dumps(config, indent=2, ensure_ascii=False) + "\n")


def prepare():
    base = tomllib.loads(Path("Cargo.toml").read_text())["workspace"]["package"]["version"]
    tags = run("git", "tag", "--list").splitlines()
    current = run("git", "tag", "--points-at", "HEAD").splitlines()
    # A failed upload may leave a draft without a Git tag. Reserve its number.
    if os.environ.get("GITHUB_REF") == "refs/heads/main" and os.environ.get("GH_TOKEN"):
        for release in list_releases():
            name = release["tag_name"]
            tags.append(name)
            if release["draft"] and release["target_commitish"] == os.environ["GITHUB_SHA"]:
                current.append(name)
    tag = choose_tag(base, tags, current)
    stamp(Path("."), tag[1:])
    with open(os.environ["GITHUB_OUTPUT"], "a") as out:
        print(f"tag={tag}\nversion={tag[1:]}", file=out)
    print(f"Testing and packaging CopyRail {tag}")


def validate(directory, tag):
    version(tag)
    prefix = "CopyRail_" + tag[1:]
    names = {prefix + suffix for suffix in ("_aarch64.dmg", "_aarch64.zip", "_third-party-sources.zip")}
    require({p.name for p in directory.iterdir()} == names | {"SHA256SUMS", "RELEASE_MANIFEST.json"},
            "Unexpected or missing files in downloads")
    require(all(p.is_file() and not p.is_symlink() and p.stat().st_size for p in directory.iterdir()),
            "Invalid release file")
    manifest = json.loads((directory / "RELEASE_MANIFEST.json").read_text())
    require(manifest["version"] == tag[1:] and manifest["architecture"] == "arm64"
            and manifest["minimumMacOS"] == "13.0" and manifest["appIdentifier"] == "io.pasters.desktop"
            and manifest["notarized"] is False and manifest["developerIDSigned"] is False,
            "Release metadata mismatch")
    hashes = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in directory.iterdir()}
    require(manifest["assets"] == {n: {"sha256": hashes[n], "bytes": (directory / n).stat().st_size}
                                   for n in names}, "Asset mismatch")
    sums = "".join(f"{hashes[n]}  {n}\n" for n in sorted(names | {"RELEASE_MANIFEST.json"}))
    require((directory / "SHA256SUMS").read_text() == sums, "Invalid checksums")
    return hashes


def api(path, **fields):
    args = ["gh", "api", f"{API}/{path}"]
    if fields:
        args.extend(["--method", "PATCH" if path.startswith("releases/") else "POST",
                     "--input", "-"])
    return json.loads(subprocess.check_output(args, input=json.dumps(fields).encode() if fields else None))


def list_releases():
    pages = json.loads(run("gh", "api", "--paginate", "--slurp", API + "/releases?per_page=100"))
    return [release for page in pages for release in page]


def notes(tag, sha, previous):
    url = f"https://github.com/{REPO}"
    changes = f"{url}/compare/{previous}...{tag}" if previous else f"{url}/commit/{sha}"
    return f"""## English

CopyRail {tag} for Apple Silicon, macOS 13 or later. [Changes]({changes}) · [Installation]({url}/blob/{sha}/docs/installation.md)

Download the DMG or ZIP. Verify the files with SHA256SUMS. The application is ad-hoc signed without Developer ID or Apple notarization.

## 简体中文

CopyRail {tag} 适用于 Apple Silicon 和 macOS 13 及以上版本。[本版变更]({changes}) · [安装指南]({url}/blob/{sha}/docs/installation.md)

可下载 DMG 或 ZIP，使用 SHA256SUMS 校验文件。应用采用本地签名，未经 Developer ID 签名或 Apple 公证。"""


def publish(tag, directory):
    sha = os.environ["GITHUB_SHA"]
    require(os.environ["GITHUB_REPOSITORY"] == REPO and os.environ["GITHUB_REF"] == "refs/heads/main"
            and os.environ["GITHUB_EVENT_NAME"] in ("push", "workflow_dispatch")
            and run("git", "rev-parse", "HEAD") == sha, "Only tested main commits can publish")
    hashes = validate(directory, tag)
    if api("git/ref/heads/main")["object"]["sha"] != sha:
        print("Superseded by a newer main commit")
        return
    items = list_releases()
    previous = [r["tag_name"] for r in items if not r["draft"] and not r["prerelease"]
                and STABLE.fullmatch(r["tag_name"])]
    matches = [r for r in items if r["tag_name"] == tag]
    require(len(matches) <= 1, "Ambiguous release")
    if matches and not matches[0]["draft"]:
        require(api("commits/" + tag)["sha"] == sha, "Existing release belongs to another commit")
        print(f"{tag} already published for this commit")
        return
    last = max(previous, key=version, default=None)
    require(not last or version(last) < version(tag), "Refusing to move Latest backwards")
    body = notes(tag, sha, last)
    title = f"CopyRail {tag}"
    if matches:
        draft = matches[0]
        require(draft["target_commitish"] == sha and draft["name"] == title and
                draft["author"]["login"] == "github-actions[bot]", "Unrelated draft")
    else:
        draft = api("releases", tag_name=tag, target_commitish=sha, draft=True, name=title, body=body)
    path = f"releases/{draft['id']}"
    run("gh", "release", "upload", tag, *[str(directory / n) for n in sorted(hashes)], "--clobber")
    uploaded = api(path)
    require(uploaded["draft"] and {a["name"]: a["digest"] for a in uploaded["assets"]}
            == {n: "sha256:" + h for n, h in hashes.items()}, "Draft asset digest mismatch")
    require(api("git/ref/heads/main")["object"]["sha"] == sha, "main moved during upload")
    refs = api("git/matching-refs/tags/" + tag)
    if any(ref["ref"] == "refs/tags/" + tag for ref in refs):
        require(api("commits/" + tag)["sha"] == sha, "Tag collision")
    api(path, draft=False, make_latest="true", body=body)
    release = api("releases/latest")
    require(release["id"] == draft["id"] and release["body"].replace("\r\n", "\n").strip() == body
            and api("commits/" + tag)["sha"] == sha, "Published release verification failed")
    print(release["html_url"])


if __name__ == "__main__":
    if sys.argv[1:] == ["prepare"]:
        prepare()
    elif len(sys.argv) == 4 and sys.argv[1] == "publish":
        publish(sys.argv[2], Path(sys.argv[3]))
    else:
        sys.exit("Expected prepare or publish TAG DIRECTORY")
