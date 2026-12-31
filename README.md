<h1 align="center">
  <img src="./src-tauri/icons/icon.png" alt="Clash Verge Scale" width="112" />
  <br />
  Clash Verge Scale
</h1>

<p align="center">
  <b>基于 <a href="https://github.com/clash-verge-rev/clash-verge-rev">Clash Verge Rev</a> (v2.6.0 内核) 深度扩展的 Mihomo (Clash Meta) 桌面客户端</b>
</p>

<p align="center">
  <a href="https://github.com/GamePlayer-404/clash-verge-scale/releases"><img src="https://img.shields.io/github/v/release/GamePlayer-404/clash-verge-scale?style=flat-square" alt="Release" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blue?style=flat-square" alt="License" /></a>
  <img src="https://img.shields.io/badge/Tauri-v2-24C8DB?style=flat-square" alt="Tauri v2" />
  <img src="https://img.shields.io/badge/Rust-Tokio-orange?style=flat-square" alt="Rust" />
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-0078D6?style=flat-square" alt="Platforms" />
</p>

---

## 项目简介

**Clash Verge Scale**（`v1.3.0`）是基于上游 **[Clash Verge Rev v2.6.0](https://github.com/clash-verge-rev/clash-verge-rev)** 构建的增强版桌面客户端，**可直接无缝替代原版 Clash Verge Rev 日常使用**：

- **零迁移成本无缝替代**：100% 沿用原版配置目录、订阅结构、Mihomo 内核及明暗主题配色（明亮 `#F5F5F5/#FFFFFF`、暗色 `#2E303D/#282A36`），退出原版直接安装即可完整继承原有订阅与规则设置。
- **独立安全自动更新**：内置 Clash Verge Scale 专属 Minisign 签名校验与更新源（支持 GitHub 主源与加速镜像），可在客户端内一键检查并平滑升级后续版本，不会被上游原版更新覆盖。
- **全链路可视化与真伪体检扩展**：原生集成 **离线 50m 矢量流量地图**、**三段链路断线红叉定位**、**真实出口 IP / 家宽真伪多维体检**、**首页智能订阅余量条** 以及 **零配置局域网订阅共享 & 手机扫码工作台**。

---

## 核心扩展特性

### 1. 流量地图 & 三段断线诊断 & 家宽真伪体检（Traffic Map）
> 前端：[traffic-map.tsx](./src/pages/traffic-map.tsx) · [geo-routing.ts](./src/utils/geo-routing.ts) · Rust 后端：[traffic_diag.rs](./src-tauri/src/cmd/traffic_diag.rs)

- **离线 50m Natural Earth 矢量世界地图 & 自动真实起点定位**：无需外部瓦片服务，断网/弱网环境同样秒开；默认直连自动识别本机真实所在城市、运营商与经纬度（即使开启 TUN 模式也不会被海外节点误导，同时支持一键刷新或手动切换城市），实时联动 Mihomo 上传/下载速率驱动双向流向动画，支持 **自动聚焦 / 东亚专线 / 全球视图** 与 **IEPL 国内中转多跳显示**。
- **三段链路断线红线 + 红叉精准定位**：一键并发探测 **「第 1 段：本机公网与本地代理端口 → 第 2 段：代理入口服务器 TCP 握手 → 第 3 段：海外代理隧道落地连通」**，断网时直接在地图对应故障段标出红色虚线与脉冲红叉（`✕`），一眼区分本机内核异常、入口被墙/失联还是海外落地故障。
- **真实出口 IP 定位与位置漂移修正**：通过当前代理隧道实测真实出口国家/城市与经纬度；若节点“挂羊头卖狗肉”（标称地区与实测不符），地图自动绘制「标称位置 → 实测出口」漂移虚线并高亮提醒。
- **四级家宽 / 机房 / 风控多维体检**：结合公开 IP 情报库（`ipapi.is` / `ip-api.com`）与本地交叉规则，综合评估 **双 ISP 一致性（归属 `Company` vs 路由 `ASN`）**、**运营商/云厂商 `PTR` 反向域名特征**、**机房/代理/VPN/高风控黑名单标记** 以及 **光纤物理光速 RTT 下限防伪校验**，透明列出每一条判定依据。

### 2. 首页智能三色订阅余量进度条（Smart Quota Bar）
> 源码位置：[home-profile-card.tsx](./src/components/home/home-profile-card.tsx)

- 在首页订阅卡片更新时间下方统一展示 **剩余余量 + 进度条 + 百分比 + `?` 悬浮图例**，并支持活动赠送超额余量（`>100%`，如 `150%`）显示与自定义常规套餐总量基线覆盖：
  - **蓝色条（订阅原生提供）**：机场返回标准 `Subscription-Userinfo` 响应头或 `proxy-providers` 流量信息时自动启用，直接计算并展示剩余流量百分比。
  - **绿色条（节点智能解析）**：针对不返回标准流量头、但将余量写入节点名（如 `剩余流量：xx GB`、`剩余: xx天`、`套餐到期：yyyy-mm-dd`）的订阅，自动提取剩余流量/时长与到期时间，支持一键填写套餐总量计算精确剩余百分比。
  - **灰色条（未提供）**：当前订阅未提供任何余量信息或尚未设置套餐总量时清晰显示 `--%`。

### 3. 专线工作台 & 零配置局域网订阅共享（Relay Hub）
> 前端：[relay-hub.tsx](./src/pages/relay-hub.tsx) · Rust 后端：[relay_hub.rs](./src-tauri/src/cmd/relay_hub.rs)

- **Rust Tokio 异步并发入口探活**：自动提取当前激活订阅的全部独立入口 `host:port`（兼容可选对照组 `compare_entries.json`），并发执行 4 次 TCP 握手统计在线率、延迟与重传次数。
- **零配置局域网订阅服务（默认端口 `8383`，自动绕开 TUN 虚拟网卡识别真实局域网 IP）**：
  - **开箱即用**：无需外部脚本，启动后直接共享当前激活订阅（`/clash.yaml`、`/android.yaml`），自动透传订阅名与流量头。
  - **多协议自动转换 & 手机扫码**：Rust 原生将 `Trojan`、`SS`、`VMess`、`VLESS Reality`、`Hysteria2`、`TUIC`、`AnyTLS`、`SSR` 等节点实时转换为 **iOS Shadowrocket** Base64 订阅（`/sr.txt`）与通用链接串（`/links.txt`），同一 Wi-Fi 下手机扫码即同步电脑节点。
  - **严格私网安全边界**：仅放行局域网私网/回环 IP 访问，非私网请求一律返回 `403 Forbidden`。

### 4. 扩展系统（Scale Extensions）

- **沙箱隔离与显式权限审查**：所有扩展均通过独立 `scale-ext://` 协议与 `sandbox="allow-scripts allow-forms"`（无同源权限）iframe 沙箱运行，安装前逐项展示权限声明（`runtime:read`、`mihomo:read`、`storage`），宿主机通过 `scale-mod-v1` 桥接严格放行并隔离每个扩展的持久化 KV 存储，绝不暴露订阅链接、Clash `secret` 或本地凭据。
- **完整导入、首页挂载与本地热重载**：支持导入 `.cvsmod` / `.zip` 扩展包、挂载完整工作台页面与首页卡片、加载本地目录热重载以及一键导出 `.cvsmod` 分享。
- 配套官方扩展与 5 分钟零构建开发模板见独立仓库 **[clash-verge-scale-official-extension](https://github.com/GamePlayer-404/clash-verge-scale-official-extension)**。

---

## 安装与升级（全平台支持：Windows / macOS / Linux）

前往 [Releases](https://github.com/GamePlayer-404/clash-verge-scale/releases) 下载对应系统的安装包：

### Windows（64 位 x64 / 32 位 x86 / ARM64）
1. 先完全退出正在运行的旧版 Clash Verge Scale。
2. 按系统架构下载对应安装包双击运行：
   - **64 位常规电脑（推荐）**：`*_x64-setup.exe`
   - **32 位老电脑（x86）**：`*_x86-setup.exe`
   - **ARM64 设备**：`*_arm64-setup.exe`
3. 启动后将**自动继承原有的全部订阅、节点与规则配置**：
   - **系统代理**：开箱即用，支持直接以 Sidecar 模式运行。
   - **TUN 虚拟网卡模式**：若原系统安装过旧版服务（如 2.5.x），进入「设置 → Clash 设置 → 服务模式」点击一次 **重新安装服务**，即可升级为内置配套的 `v2.8.2` 服务程序。
   - **后续自动更新**：自 `v1.0.0` 起，可在「设置」内直接点击检查更新完成一键升级。

### macOS（Apple Silicon M 芯片 / Intel）
1. Apple M 系列芯片下载 `*_aarch64.dmg`，Intel 芯片下载 `*_x64.dmg`，打开后将 **Clash Verge Scale.app** 拖入 `Applications` 文件夹。
2. 首次启动若提示“已损坏 / 无法验证开发者”（开源项目未使用付费 Apple 开发者证书公证），在终端执行一次以下命令即可正常打开：
   ```bash
   sudo xattr -rd com.apple.quarantine "/Applications/Clash Verge Scale.app"
   ```

### Linux（x64 / ARM64）
- **Debian / Ubuntu 系**：下载 `*_amd64.deb` 或 `*_arm64.deb`，执行 `sudo apt install ./Clash.Verge.Scale_*_amd64.deb`。
- **Fedora / RHEL 系**：下载 `*.x86_64.rpm` 或 `*.aarch64.rpm`，执行 `sudo dnf install ./Clash.Verge.Scale-*.x86_64.rpm`。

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
