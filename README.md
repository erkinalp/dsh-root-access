# dsh-root-access

[English](README.en.md) | 中文

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的**单个会话**提供真正的 root（uid 0）权限。切换 `root-access` 权限预设时，通过 `run0`（或 `pkexec`、`systemd-nspawn`、部署方提供的命令）认证一次，随后该会话的 bash 命令与文件变更都由同一个私有 root 代理执行；其他会话保持原有沙箱与进程身份。

> 这不是 `danger-full-access`。后者只取消 DSH 的文件策略，进程仍以启动 DSH 的用户身份运行；本插件会把该会话的进程提升到 uid 0。

## 安装

推荐用 DSH 自带的插件命令安装到目标 profile：

```sh
dsh --profile web plugin add "dsh-root-access@github:erkinalp/dsh-root-access#v0.2.0"
```

> 用 tag（如 `#v0.2.0`）或分支名固定版本。pnpm 无法把 64 位 SHA-256 提交号当作 GitHub 精确引用解析；需要不可变版本时使用 codeload tarball URL。

安装后**重启** `dsh`（Web 界面需要重启宿主进程），在权限选择器中选择 `root-access`，或在输入框执行 `/permission root-access`。第一次切换会弹出 polkit 认证对话框。

从源码安装 / 本地开发：

```sh
git clone https://github.com/erkinalp/dsh-root-access.git
cd dsh-root-access
npm install
npm run build
dsh --profile web plugin add "$PWD"
```

### 环境要求

- **Linux**。提权路径依赖 systemd 254+ 的 `run0`，或 polkit 的 `pkexec`，或已配置的 `systemd-nspawn` 根文件系统。
- 交互认证需要 polkit 代理。在图形会话中通常已由桌面环境提供；在纯终端/SSH 或无代理的宿主上，请先启动 polkit 代理（例如 `polkit-gnome-authentication-agent-1`），否则会在 `startupTimeoutMs` 后以 `ROOT_ACCESS_TIMEOUT` 失败。
- Windows 与 macOS 会挂载插件但不启用提权；选择该预设会以平台说明失败。
- Node.js ≥ 24.9，DSH `>=0.2.0 <0.4.0`（0.2.x 与 0.3.x）。

## 功能

- **一次认证，一个代理。** 选择预设时启动一个以 uid 0 运行的 broker 进程；认证只发生这一次。会话结束、切换预设或宿主退出时，代理被终止。
- **bash 命令走 root。** 普通的一次性命令通过用户侧 relay 转发给 broker，超时、输出捕获、kill 升级仍由 DSH 的 subprocess 机制负责。
- **文件变更走 root。** `write`、`edit`、`apply_patch` 的变更路径以及 `str_replace_editor` 的写操作按会话路由到 root 文件系统；`read` 与 `read_image` 也直接使用 root 提供者。broker 复用 `dsh-fs-local` 的 `LocalFileSystem`，因此路径身份、原子写入、版本守卫与错误码与本地实现一致。
- **失败即报错。** 认证被拒绝、超时、未取得 uid 0、找不到提权路径都会以结构化错误失败，并保留会话原来的预设；不会静默降级为普通用户执行。
- **跨重启保留。** `root-access` 是普通的权限预设，选择记录在会话日志里；恢复会话后第一次命令会重新触发认证。

## 配置

插件在 `cordis.patch.yml` 中挂载服务、bash 执行器与文件系统提供者，并加入预设。要调整配置，在 profile 自己的 `cordis.patch.yml` 里用**相同的行 id** 覆盖（同一行按 id 覆盖，不会重复挂载）：

```yaml
# ~/.dsh/profiles/web/cordis.patch.yml
- id: root-access
  name: dsh-root-access
  config:
    backend: run0
    startupTimeoutMs: 300000
    killGraceMs: 5000
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `backend` | `auto` | `auto` 依次探测 `run0`、`pkexec`、已配置的 `nspawn`；也可显式写 `run0` / `pkexec` / `nspawn` / `command` |
| `command` | `[]` | `backend: command` 的提权前缀，例如 `["sudo", "-n"]` 或站点包装脚本 |
| `nspawnDirectory` | 空 | `backend: nspawn` 或 `auto` 最后兜底的根文件系统目录 |
| `nspawnArgs` | `[]` | 传给 `systemd-nspawn` 的额外参数（例如为 Node 运行时加 `--bind-ro`） |
| `helperEntry` | 包内 `lib/helper.js` | broker 入口覆盖，通常不需要改 |
| `nodePath` | 当前 DSH 的 Node | broker 使用的 Node 可执行文件 |
| `startupTimeoutMs` | `180000` | 等待认证完成的超时 |
| `killGraceMs` | `5000` | 终止 root 命令组时 SIGTERM→SIGKILL 的宽限期 |

## 示例

在 Web 界面切换预设：

```text
/permission root-access
```

确认该会话确实以 root 运行：

```sh
id -u          # 0
whoami         # root
```

无头模式一次性任务：

```sh
dsh --profile headless --permission-mode root-access "安装 nginx 并启用 nginx.service"
```

安装后如果预设列表里没有 `root-access`，检查 profile 是否使用 base bundle，以及 `dsh` 是否已经重启。

## 安全说明

- root 权限可以修改整台主机。只在确实需要系统级变更的会话中启用；完成后切回 `workspace-write` 或 `danger-full-access`。
- broker 的生命周期等于会话。会话释放或切换预设后，代理被终止，root 命令不再可用。
- relay 套接字位于用户所有、权限 `0700` 的临时目录中；broker 与 DSH 之间的通道是私有管道，不会在磁盘上留下 root 所有的套接字。**但同一用户下的其他进程仍可访问该套接字并以 root 执行命令**——这与 DSH 进程本身属于同一信任边界。
- 认证由 `run0`/`pkexec` 的 polkit 对话框完成；插件不收集、不存储密码。
- 建议在专用或可重建的环境中使用，并在启用前备份重要数据。

## 已知限制

- **持久终端未提权。** 终端工具的 shell 仍以当前用户运行；root 命令请使用 bash 工具。
- **部分读取仍是用户侧。** `glob`、`grep` 是用户侧的 ripgrep 子进程；`apply_patch` 的预检读取与 `str_replace_editor` 的 `view` 也以当前用户读取。只有 root 可读的路径请通过 bash 读取。
- **仅 Linux 提权路径。** Windows 与 macOS 不支持，选择预设会明确失败。
- **relay 被杀。** 如果 relay 在转发 `kill` 之前被 SIGKILL，root 命令组会继续运行，直到会话的 broker 被释放。

## 相关插件

本插件目前没有同系列插件。更多 DSH 插件与开发文档见：

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
- [DSH 插件开发文档](https://github.com/deepseek-ai/deepseek-harness/tree/master/docs)

## AI 生成声明

本插件的初版代码由 DeepSeek Harness 的编码代理生成，并经人工审查后整理为可发布包。核心设计（逐会话 broker、复用 `LocalFileSystem`、按 `sandboxPolicy.sessionId` 路由变更）与测试均在真实 subprocess/沙箱组合上验证；发布前请根据你的环境重新运行 `npm test` 与 `npm run selfcheck`。

## 许可证

本插件以 **Mozilla Public License 2.0（MPL-2.0）** 发布，全文见 [LICENSE](LICENSE)。每个源文件都带有 MPL 声明头与 `SPDX-License-Identifier: MPL-2.0`。

DeepSeek Harness 及其 `@deepseek-ai/*` 包仍按各自许可证（MIT）发布；本插件只通过 `peerDependencies` 使用它们，不改变其许可证。
