<h1 align="center">
  <img src="./src-tauri/icons/icon.png" alt="Clash Verge Scale" width="112" />
  <br />
  Clash Verge Scale
</h1>

<p align="center">
  <b>基于 <a href="https://github.com/clash-verge-rev/clash-verge-rev">Clash Verge Rev</a> (v2.6.0-rc) 构建的增强扩展版 Mihomo (Clash Meta) 桌面客户端</b>
</p>

<p align="center">
  <a href="https://github.com/GamePlayer-404/clash-verge-scale/releases"><img src="https://img.shields.io/github/v/release/GamePlayer-404/clash-verge-scale?include_prereleases&style=flat-square" alt="Release" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blue?style=flat-square" alt="License" /></a>
  <img src="https://img.shields.io/badge/Tauri-v2-24C8DB?style=flat-square" alt="Tauri v2" />
  <img src="https://img.shields.io/badge/Rust-Tokio-orange?style=flat-square" alt="Rust" />
  <img src="https://img.shields.io/badge/Platform-Windows%20x64-0078D6?style=flat-square" alt="Windows" />
</p>

---

## 项目简介

**Clash Verge Scale**（Scale 意为“扩展 / 尺度”）在完整保留上游 **Clash Verge Rev** 原版 UI 视觉、明暗主题配色及 Mihomo 内核能力的基础上，原生集成了一系列面向高阶网络可视化、专线入口探测与多端便携运行而设计的扩展能力：

- **100% 保持原版 Clash Verge Rev 配色与交互风格**（明亮 `#F5F5F5/#FFFFFF`、暗色 `#2E303D/#282A36`，所有扩展页面原生联动 MUI 主题色板）。
- **零侵入便携隔离模式**：支持通过环境变量或 `.portable` 标记实现完全独立的目录、命名管道与防冲突端口，可与原版 Clash Verge **双开共存**。
- **纯离线高精度流量地图** & **Rust Tokio 原生并发入口探活 / 局域网订阅工作台**。

---

## 核心扩展特性

### 1. 流量地图（Traffic Map）
> 源码位置：[traffic-map.tsx](./src/pages/traffic-map.tsx) · [geo-routing.ts](./src/utils/geo-routing.ts) · [world-map-data.ts](./src/assets/world-map-data.ts)

- **离线 50m Natural Earth 等角矢量世界地图**：无需外部瓦片服务，断网/弱网环境同样清晰流畅。
- **实时联动 Mihomo 内核**：自动追踪当前选中的代理节点，实时读取上传/下载速率动态驱动弧线及流向三角形（`▶`）动画速度。
- **多跳中转与双向流向可视化**：支持自由切换本机起点城市，支持勾选 **IEPL 国内中转多跳** 与 **双向回程绿流**，提供 **自动聚焦 / 东亚专线 / 全球视图** 三种视角。
- **地图直切节点**：支持直接点击地图节点圆点或底部按钮切换当前活动代理，同步计算大圆直线距离与理论光纤往返下限（RTT）。

### 2. 专线工作台（Relay Hub）
> 前端：[relay-hub.tsx](./src/pages/relay-hub.tsx) · Rust 原生后端：[relay_hub.rs](./src-tauri/src/cmd/relay_hub.rs)

- **Rust Tokio 异步并发入口探活**：自动从当前激活的 Clash 配置（或本地工作区快照 + 可选对照组配置 `compare_entries.json`）提取全部独立入口 `host:port`，并发执行 4 次 TCP 握手，精准统计在线率、最小/平均延迟与重传次数。
- **内置安全局域网订阅服务（默认端口 `8383`）**：
  - 纯 Rust 异步 HTTP/1.1 实现，**严格限制仅放行私网/回环 IP（LAN only）**，非私网访问返回 `403 Forbidden`。
  - 支持自动检测并联动外部托管订阅服务，防止端口冲突。
  - 内置 **iOS Shadowrocket / 安卓 Clash / 局域网 Clash** 实时高清二维码，局域网设备扫码即用，支持一键导入本机 Clash Verge 订阅。
- **可选本地订阅脚本联动**：通过环境变量配置工作目录后，支持静默触发自定义更新脚本、日志查看与脱敏 Token 管理。

### 3. 纯便携隔离与原版双开共存
> 源码位置：[dirs.rs](./src-tauri/src/utils/dirs.rs) · [env.rs](./src-tauri/src/core/runstate/env.rs) · [lifecycle.rs](./src-tauri/src/core/manager/lifecycle.rs) · [state.rs](./src-tauri/src/core/manager/state.rs)

- 支持 `CLASH_VERGE_DATA_DIR` 环境变量或程序同级 `.portable` 标记文件将全部配置、日志、Geo 数据重定向至自定义目录。
- 便携隔离模式下自动启用独立 Windows 命名管道（`-portable-`）、独立默认端口（`17897 / 17898 / 17899`，控制器 `19097`）与纯 Sidecar 运行路径，**无需关闭系统已运行的原版 Clash Verge 即可直接共存试用**。

---

## 快速使用（Windows x64 便携版）

前往 [Releases](https://github.com/GamePlayer-404/clash-verge-scale/releases) 下载 `Clash-Verge-Scale-*-windows-x64-portable.zip` 并解压到任意目录：

- **独立便携试用（推荐，不影响现有 Clash Verge）**：双击 `Start-Portable.bat`
  - 所有配置、缓存与 WebView2 数据均保存在解压目录内的 `portable-data/` 与 `portable-webview/`，默认监听 `127.0.0.1:17897`。
- **作为日常主力使用（共享系统默认 Clash Verge 配置）**：先完全退出原版 Clash Verge，再双击 `Start-ClashVergeScale.bat`。
  - 提示：如果系统之前安装过旧版 Clash Verge（如 2.5.x）的服务，首次切换后可在「设置 → Clash 设置 → 服务模式」中重新安装配套的 `v2.8.2` 服务，或继续以 Sidecar 模式运行。

---

## 可选环境变量配置（隐私安全）

所有私人目录、外部脚本与对照入口均通过环境变量或本地未跟踪文件注入，源码本身不含任何硬编码路径、Token 或节点域名：

| 环境变量 / 本地文件 | 说明 |
| :--- | :--- |
| `CLASH_VERGE_DATA_DIR` | 指定独立数据目录（同时启用便携隔离模式与防冲突端口 `17897`） |
| `WEBVIEW2_USER_DATA_FOLDER` | 重定向 WebView2 缓存目录 |
| `CLASH_VERGE_SCALE_WORK_DIR` | 可选：指定本地订阅脚本工作目录（也支持在程序同级放置 UTF-8 文本文件 `.scale-work-dir`） |
| `CLASH_VERGE_SCALE_PYTHON` | 可选：指定执行 `update_sub.py` 的 Python 路径（默认 `python`） |
| `<WORK_DIR>/compare_entries.json` | 可选：自定义入口探活对照组，格式 `[{"label":"入口名","host":"example.com","port":443}]` |

---

## 从源码构建

### 环境要求
- **Node.js** `>= 20` & **pnpm** `>= 10`
- **Rust** `>= 1.95`（Windows 下支持 `x86_64-pc-windows-msvc` 或 MinGW-W64 `x86_64-pc-windows-gnu` + `CMake` + `Ninja`）

### 构建步骤

```bash
# 1. 安装前端依赖
pnpm install

# 2. 准备 Mihomo 内核与 Geo 资源（或手动放入 src-tauri/sidecar 与 src-tauri/resources）
pnpm run prebuild

# 3. 构建前端静态资源
pnpm run web:build

# 4. 编译桌面端 Release（以 Windows GNU 工具链为例）
cargo build --release -p clash-verge --bin clash-verge --target x86_64-pc-windows-gnu
```

> 若使用 Windows GNU (`x86_64-pc-windows-gnu`) 构建，运行时需将 `WebView2Loader.dll` 与 `verge-mihomo.exe`、`resources/` 目录放置于 `clash-verge.exe` 同级目录。

---

## 致谢与开源协议

- 本项目基于优秀的开源项目 **[clash-verge-rev/clash-verge-rev](https://github.com/clash-verge-rev/clash-verge-rev)** 与 **[MetaCubeX/mihomo](https://github.com/MetaCubeX/mihomo)** 二次开发扩展。
- 地图矢量轮廓数据基于公有领域数据集 **[Natural Earth (50m)](https://www.naturalearthdata.com/)**。
- 本项目遵循 **[GNU General Public License v3.0 (GPL-3.0)](./LICENSE)** 开源协议。
