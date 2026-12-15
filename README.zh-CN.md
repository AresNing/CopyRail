# CopyRail

[访问 CopyRail 官网](https://aresning.github.io/CopyRail/)

[English](README.md) · **简体中文**

**在本机保存、查找和整理复制内容的 macOS 剪贴板工作区。**

**[下载 CopyRail 1.0.0（Apple Silicon）](https://github.com/AresNing/CopyRail/releases/download/v1.0.0/CopyRail_1.0.0_aarch64.dmg)** · [全部发布文件](https://github.com/AresNing/CopyRail/releases/tag/v1.0.0) · [安装说明](docs/installation.md)

需要 macOS 13 或更新版本。安装包采用本地签名，未经 Apple Developer ID 签名和公证，首次打开方式见安装说明。

CopyRail 把复制过的内容保存在可搜索的卡片轨道中。查找文本、预览图片，把常用内容整理到分类（Pinboard），再粘贴回正在使用的应用。软件使用 Rust、Tauri 和 Leptos 构建，历史记录保存在本机 SQLite 数据库中。

![CopyRail 主界面：测试笔记、链接、插画、颜色和代码](docs/images/clipboard-dark.png)

*演示界面使用 English、**50% 背景透明度**，配合合成测试数据和演示背景。[截图说明](docs/images/README.md)。*

## 可以做什么

- **查找复制过的内容。** 搜索历史，并按内容类型、来源应用、设备或时间筛选。
- **整理常用片段。** 创建分类，重命名条目、编辑文本，调整保存内容的顺序。
- **选择打开时的位置。** 设置 → 通用 → 打开时定位，可选择“最新内容”（默认）或“上次停留的位置”。后者记住选中的卡片及搜索、筛选和分类上下文，重启后仍可恢复；新增内容不会替换记住的卡片。内容已删除或过期时回到最新历史。选项自动保存，下次唤起生效。
- **保留主界面的预览。** 在卡片轨道上方打开紧凑阅读窗，用方向键切换条目。
- **处理多种内容。** 支持纯文本、HTML、链接、图片、文件、PDF 和颜色。
- **按顺序逐条粘贴。** 把卡片加入待粘贴列表，按指定顺序填写多个输入框，也可输出纯文本。
- **选择界面语言。** 默认跟随系统语言：中文系统使用简体中文，其他系统使用 English。在「设置 → 通用 → 语言」可选择跟随系统、简体中文或 English，手动选择会立即保存并在下次启动时保留。
- **决定保留哪些内容。** 暂停采集、忽略指定应用、设置保留上限，以及导出和恢复本地备份。
- **使用键盘操作。** `⇧⌘V` 打开主界面，左右方向键选择，`Space` 预览，`⌘C` 复制。

### 在卡片上方预览

阅读较长文本时，下方仍保留剪贴板历史。

![CopyRail 紧凑预览与下方卡片轨道](docs/images/preview-dark.png)

### 按用途分组的设置

设置分为通用、快捷键、历史与隐私、备份和高级。采集控制和快捷键说明集中在设置中。

在 **通用 → 语言** 切换界面语言会立即生效。设置自动保存：开关点击即生效，数字和应用列表在输入短暂停顿后保存；无效输入会提示并保留原有设置，无需点击保存按钮。“跟随系统”会在启动时读取 macOS 首选语言，可随时切回以取消手动指定。复制内容、分类名称和用户输入不会被翻译。

在 **通用 → 背景透明度** 调整主界面、设置页和预览页的毛玻璃背景：0% 为不透明，100% 为通透的 macOS 毛玻璃，默认 50%，本文截图使用 50%。调整自动保存，文字和按钮保持清晰；系统的减少透明度设置优先。设置页统一使用系统字体和标题、正文、说明三级字号。

![CopyRail 通用设置与语言选项](docs/images/language-dark.png)

![CopyRail 历史与隐私设置，使用测试默认值](docs/images/settings-dark.png)

## 快速使用

1. 在其他应用中复制内容。CopyRail 运行期间会保存新出现的、受支持的剪贴板内容。
2. 按 `⇧⌘V` 打开卡片轨道，搜索或选中一张卡片。
3. 按 `Space` 预览，或按 `⌘C` 复制选中的内容，然后在目标应用中正常粘贴。
4. 若要直接粘贴，先把光标放入目标输入框，再用 `⇧⌘V` 打开 CopyRail，按 `Return`。此功能需要 macOS 辅助功能权限。

使用顺序粘贴时，按所需顺序点击卡片上的 **+**。把光标放到第一个目标输入框，打开 CopyRail 并按 `Return`；之后在下一个输入框重复操作。成功发送粘贴请求后，待粘贴数量会减少；仅复制或请求失败不会移出该条。点击「顺序粘贴」可清空待粘贴列表，不会删除历史记录。

隐藏主界面后，采集仍会继续。可以在设置或菜单栏中暂停采集，或退出 CopyRail 停止采集。

## 当前状态与平台

CopyRail **1.0.0** 是首个提供下载安装包的 Apple Silicon macOS 版本。DMG 和 ZIP 包含同一个优化构建的应用，并提供 SHA-256 校验值和发布清单；沿用现有本地数据格式与应用身份。

以上功能已经实现，但不代表完成了所有日常使用场景的验收。跨应用粘贴和拖放、复杂富文本保真、全屏 Spaces、多显示器以及 VoiceOver 仍有待验收项目。共享分类、多设备同步和移动客户端不在1.0 版本范围内。具体检查范围见[验证记录](docs/verification.md)。

## 从源码运行

需要 macOS、Xcode Command Line Tools、[Rustup](https://rustup.rs/) 和 Trunk。仓库固定 Rust **1.98.0**，已验证的 Trunk 版本为 **0.21.14**。首次构建会下载公开依赖。

```sh
git clone https://github.com/AresNing/CopyRail.git
cd CopyRail
rustup target add wasm32-unknown-unknown
cargo install trunk --version 0.21.14 --locked
./scripts/dev.sh
```

开发脚本将刚编译的前端嵌入调试版，无需启动 Trunk 服务器。脚本默认关闭实验性的 CloudKit 传输。运行 `./scripts/dev.sh --native-ui-test` 可用合成数据检查原生窗口。

### 本地更新与验收

在 Apple Silicon Mac 上安装 Node.js 22+ 和 Google Chrome 后，从仓库根目录执行以下命令。首次使用 `--setup` 下载 WASM 目标并按需安装 Trunk 和 Tauri CLI。

```sh
node scripts/update-local.mjs --setup
```

请在已登录 macOS 桌面的终端运行更新脚本。脚本在临时目录中构建工作区源码，运行脚本测试、Rust 测试、Clippy、原生渲染和编译后的界面检查，然后验证签名、架构及版本。剪贴板测试使用新建的私有测试板，不读写系统通用剪贴板。成功后只保留最新的 `output/local/CopyRail.app`，退出时清理本轮临时构建与测试文件。该应用使用正式版的数据目录，打开前请先退出其他副本。

要直接更新 `/Applications/CopyRail.app`，请先退出 CopyRail，再运行 `node scripts/update-local.mjs --setup --install`。脚本会检查源码是否在构建期间变化，安装后再次校验，失败时尝试恢复原版本。脚本不会自动启动应用。

## 本地数据与隐私

- 历史数据库位于 `~/Library/Application Support/io.pasters.desktop/history.db`。内部应用标识暂时保留，以兼容早期 PasteRS 数据。
- 软件**不会对历史记录和备份额外加密**。升级前应退出应用并备份数据；恢复备份会替换现有数据。
- 默认跳过机密和瞬态剪贴板类型。可以通过忽略应用和暂停采集进一步限制记录范围。
- 提供面向明确授权客户端的本地 stdio MCP 接口，默认关闭，不开放网络监听端口。

安全模型与问题反馈方式见 [SECURITY.md](SECURITY.md)。成功复制内容与确认其他应用接收了直接粘贴，是两个不同的结果。

## 开发与验证

```sh
./scripts/check.sh
node --test scripts/*.test.mjs
```

检查包括格式、Rust 测试、严格的主机与 WASM Clippy，以及前端构建。脚本测试需要 Node.js 22 或更高版本。编译后界面检查使用独立的无头 Chrome 配置和合成 IPC，需要在 macOS 默认位置安装 Google Chrome。

```sh
node scripts/check-copyrail-design-ui.mjs
node scripts/check-workspace-interactions-ui.mjs
node scripts/check-toolbar-settings-ui.mjs
node scripts/check-language-ui.mjs
node scripts/capture-readme-ui.mjs
```

截图命令使用正式界面的语言设置和文档测试数据，不读取真实剪贴板历史，也不修改编译后的应用资源。详见[截图生成说明](docs/images/README.md)。

构建前端后，可使用临时合成数据库进行原生测试：

```sh
cargo run -p pasters-desktop --no-default-features --locked -- --native-ui-test
```

此调试模式拒绝真实采集、写入系统剪贴板以及云端和账户操作。浏览器测试不能替代原生验收。内置 PDF 阅读器另有[测试样本与验证说明](apps/desktop/src-tauri/fixtures/README.md)。

手动打包的发行版总共保留三个版本，包含当前版本。清理前先预览，再删除旧交付组和可重新生成的构建产物；保留源码、测试样本、用户数据和验收证据。

## 项目结构

| 路径 | 用途 |
| --- | --- |
| `apps/desktop` | Leptos/WASM 界面和样式 |
| `apps/desktop/src-tauri` | 桌面外壳、原生窗口、预览、编辑和 MCP |
| `crates/paste-domain`、`paste-core`、`paste-storage` | 领域类型、用例、SQLite 历史和搜索 |
| `crates/paste-platform` | macOS 剪贴板、权限和窗口集成 |
| `crates/paste-sync`、`paste-cloudkit` | 实验性同步组件，不属于 MVP 承诺范围 |
| `scripts` | 构建辅助、合成界面检查和产物维护 |

[架构](docs/architecture.md) · [验证](docs/verification.md) · [依赖](docs/dependencies.md)

## 许可证与独立性

Copyright 2026 CopyRail contributors。除另有说明外，项目自有代码、文档和原创图形采用 **[Apache-2.0](LICENSE)** 许可证。署名信息见 [NOTICE](NOTICE)，第三方条款见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

早期研究参考过 Paste 等剪贴板工具。CopyRail 目前采用自身的卡片轨道标识和设计基线，是独立项目，与 Paste Team ApS 无隶属或背书关系。本仓库许可证不授予第三方名称、商标或素材的使用权。

## 构建安装包

GitHub Release 说明统一先放完整 **English**，再放 **简体中文**，使用对应语言标题分段。两段的版本事实、安装要求和限制应一致。发布或编辑后，从 GitHub 重新读取正文核实顺序；仅修改发布说明不重建安装包或改动 tag。

在 Apple Silicon Mac 安装 Cargo Tauri 和 Python 3.11+ 后，先运行 `./scripts/check.sh`，再运行 `./scripts/build-release.sh`。检查优化构建的前端后，运行 `python3 scripts/package-release.py`，即可在 `output/CopyRail-<version>/downloads/` 生成 DMG、ZIP 和校验文件。打包脚本不会安装或发布应用；公共构建关闭实验性 CloudKit，且不申请 iCloud 权限。
