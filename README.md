<h1 align="center">
  <img src="./src-tauri/icons/icon.png" alt="Clash Verge Scale" width="112" />
  <br />
  Clash Verge Scale
</h1>

<p align="center">
  <b>基于 <a href="https://github.com/clash-verge-rev/clash-verge-rev">Clash Verge Rev</a> (v2.6.0) 构建的增强扩展版 Mihomo (Clash Meta) 桌面客户端</b>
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

**Clash Verge Scale**（Scale 意为“扩展 / 尺度”）是基于上游 **[Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev)** 构建的增强扩展版桌面客户端，**可直接替代原版 Clash Verge Rev 日常使用**：

- **零迁移成本无缝替代**：100% 沿用原版配置目录、订阅结构、Mihomo 内核及明暗配色（明亮 `#F5F5F5/#FFFFFF`、暗色 `#2E303D/#282A36`），退出原版直接安装即可保留全部已有订阅与节点设置。
- **原生可视化与专线工具扩展**：内置纯离线 50m 高精度 **流量地图**、Rust Tokio 原生并发 **入口探活** 与局域网只读 **订阅共享工作台**。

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
- **内置零配置局域网订阅服务（默认端口 `8383`）**：
  - **开箱即用**：无需任何外部脚本或配置，启动后默认直接共享 Clash Verge 当前激活订阅（`/clash.yaml`、`/android.yaml`），并自动透传订阅名称、更新间隔与流量/到期信息（`Subscription-Userinfo`）。
  - **多协议自动转换 & 手机扫码**：Rust 原生将 Clash 节点（`Trojan`、`SS`、`VMess`、`VLESS Reality`、`Hysteria2`、`TUIC`、`AnyTLS`、`SSR` 等）自动转换为 iOS **Shadowrocket** Base64 订阅（`/sr.txt`）与通用链接串（`/links.txt`），内置高清二维码，同一 Wi-Fi 下手机扫码即用。
  - **严格局域网安全边界**：纯 Rust 异步 HTTP/1.1 实现，**严格限制仅放行私网/回环 IP（LAN only）**，非私网访问返回 `403 Forbidden`，并自动检测联动外部订阅服务防止端口冲突。
- **可选本地订阅脚本联动**：通过环境变量配置工作目录后，支持静默触发自定义更新脚本、日志查看与脱敏 Token 管理。

---

## 安装与使用（Windows x64）

前往 [Releases](https://github.com/GamePlayer-404/clash-verge-scale/releases) 下载 `Clash-Verge-Scale-*-x64-setup.exe` 安装包：

1. 先完全退出正在运行的原版 Clash Verge。
2. 双击运行安装包按向导完成安装（支持中英文界面、自选安装目录、桌面/开始菜单快捷方式与控制面板卸载，无需管理员权限）。
3. 启动后将**自动继承原有的全部订阅、节点与规则配置**：
   - **系统代理**：开箱即用，支持直接以 Sidecar 模式运行。
   - **TUN 虚拟网卡模式**：若原系统安装过旧版 Clash Verge（如 2.5.x）的服务，进入「设置 → Clash 设置 → 服务模式」点击一次 **重新安装服务**，即可升级为内置配套的 `v2.8.2` 服务程序。

---

## 可选环境变量配置（隐私安全）

所有外部脚本与自定义对照入口均通过环境变量或本地未跟踪文件注入，源码本身不含任何硬编码路径、Token 或节点域名：

| 环境变量 / 本地文件 | 说明 |
| :--- | :--- |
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

# 5. 使用 NSIS 打包 Windows x64 安装包
makensis /DPAYLOAD_DIR=./dist-app /DOUTPUT_EXE=./Clash-Verge-Scale-x64-setup.exe /DICON_FILE=./src-tauri/icons/icon.ico /DLICENSE_FILE=./LICENSE ./scripts/windows/clash-verge-scale-setup.nsi
```

> 若使用 Windows GNU (`x86_64-pc-windows-gnu`) 构建，运行时需将 `WebView2Loader.dll`、`verge-mihomo.exe` 及 `resources/` 目录放置于 `clash-verge.exe` 同级目录。

---

## 致谢与开源协议

- 本项目基于优秀的开源项目 **[clash-verge-rev/clash-verge-rev](https://github.com/clash-verge-rev/clash-verge-rev)** 与 **[MetaCubeX/mihomo](https://github.com/MetaCubeX/mihomo)** 二次开发扩展。
- 地图矢量轮廓数据基于公有领域数据集 **[Natural Earth (50m)](https://www.naturalearthdata.com/)**。
- 本项目遵循 **[GNU General Public License v3.0 (GPL-3.0)](./LICENSE)** 开源协议。
