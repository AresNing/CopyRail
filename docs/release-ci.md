# CopyRail release automation

The **macOS source checks** workflow runs the **check** job on PRs to main, merge queue entries, updates to main and manual runs. Configure the main branch ruleset to require **check** to block merging failed PRs. The workflow itself blocks publication on any failed check.

The macOS job tests a disposable checkout with read-only repository permissions. It runs the script tests, Rust tests and Clippy, private pasteboard and AppKit checks, the compiled browser suites, and packaging. Only downloads from a successful main build reach the separate write-enabled publish job. No personal token is required.

Each main update, including direct pushes, can publish. When main advances during a build, the outdated run skips publication. A newer queued run may replace a pending one. The workspace version is the minimum version. Stable tags advance numerically by one patch unless the workspace sets a higher version. Only the workflow checkout receives the computed version in Cargo.toml, Cargo.lock and Tauri configuration. To reproduce a tagged package, run `python3 scripts/release_ci.py prepare` in a disposable full checkout of that tag with GITHUB_OUTPUT pointing to a temporary file, then follow the build instructions.

The release contains the arm64 DMG, ZIP, third-party source archive, manifest and SHA256SUMS. It uses ad-hoc signing without Apple notarization. English and Chinese notes link to the exact changes. A draft is published only after GitHub asset digests match. The job reads back Latest and verifies the tag and notes.

To recover, rerun the failed jobs or dispatch the workflow on main. An existing release for that commit stays untouched. An incomplete automation draft for the same commit can resume. Never repoint a published tag. Check the Actions log and draft ownership before resolving a conflicting draft.

## 简体中文

PR 和合并队列运行 check。若要强制禁止未通过检查的合并，需在 main 分支规则中将 check 设为必需。合并或直接推送到 main 后，流水线会重新测试并打包，只有通过检查且仍为 main 最新提交的构建才能发布。可在 Actions 中对 main 手动重跑。

仓库版本作为下限，已有正式版本时自动递增补丁号。版本只写入构建副本，标签指向实际提交。重复执行保留已发布版本，上传中断可重试同一提交的自动化草稿。安装包仅采用本地签名，未经 Apple 公证。
