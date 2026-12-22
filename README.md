# 极空间极阅读 PC 网页端（zspace-reader-web）

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](./LICENSE)

> 鉴于极空间官方在「极阅读 PC 端」一事上长期停留在“正在规划、敬请期待”的既成局势，本项目作者决定停止作为一名耐心的用户继续等待。作者做出这一决定，是出于原则性的考虑：服务端本就静静地躺在每一台极空间 NAS 里，接口也早已就绪，唯有 PC 客户端迟迟不见踪影。既然官方始终保持着令人敬佩的战略定力，那么用户也只能以开源的方式，替官方完成这一本应由官方完成的历史使命。

## 项目简介

本项目是极空间「极阅读」的 PC 网页端，**零侵入复用极空间官方 `zreader` 后端**：不修改 NAS 上的任何服务、配置与数据，仅通过服务端反向代理访问官方接口，因此与手机端极阅读**双向同步**书架、阅读进度和书签。浏览器打开即可获得接近原生 App 的桌面阅读体验。

## 核心功能

- **TXT**：自动识别 GB18030 / UTF-8 编码，自动章节切分
- **EPUB**：图文解析，保留插图与排版
- **MOBI**：服务端自动转换后阅读
- **智能自适应单/双栏**：`paged-auto` 按窗口宽度自动切换单栏与双栏，也可手动选择单栏、双栏或滚动模式
- **翻页交互**：支持滚轮翻页，以及书本边缘约 1/3 区域点击翻页（左侧上一页、右侧下一页、中间呼出控制栏）
- **阅读界面**：书桌 + 纸张双层阅读界面，内置 4 套主题（羊皮纸 / 纯白 / 护眼 / 夜间）
- **辅助功能**：目录、书签、书内搜索、全屏阅读
- **数据同步**：与手机端极阅读双向同步书架、阅读进度与书签
- **零侵入**：不修改极空间 NAS 上的任何文件与服务

## 本地开发与运行

环境要求：Node.js 22+。脚本已跨平台，Windows / macOS / Linux 均可直接使用 `npm`。

```bash
# 安装依赖
npm ci

# 启动开发环境（同时启动服务端与 Vite 前端）
npm run dev

# 类型检查 / 测试
npm run typecheck
npm test

# 生产构建并启动
npm run build
npm start
```

默认访问地址：`http://localhost:8555`。首次打开需在页面填入极空间地址并登录。

## 极空间 Docker 图形界面部署指南

无需命令行，直接在极空间 Docker 图形界面中完成部署：

1. **拉取镜像**：打开「Docker」→「镜像」→「拉取」，输入镜像地址：
   - 公开镜像：`ghcr.io/f8fqzsp/zspace-reader-web:latest`
   - 或先通过 `docker load` 导入离线 `.tar` 镜像（见下文「公开发布镜像说明」）。
2. **创建容器**：在镜像列表中点击「添加到容器」，容器名称可填 `zspace-reader-web`。
3. **端口映射**：将容器端口 `8555` 映射到本机端口 `8555`（若本机端口冲突可改用其他宿主机端口）。
4. **环境变量（可选）**：
   - `PORT=8555`（容器内监听端口，通常无需修改）
   - `ZSPACE_URL=`（极空间官方 `zreader` 后端地址，留空时在登录页手动填写）
   - `LOCK_ZSPACE_URL=false`
   - `SESSION_SECRET=`（建议填写随机长字符串）
5. **启动容器**：其余保持默认，点击「应用」并启动。
6. **访问**：浏览器打开 `http://<极空间IP>:8555`，页面会自动推断极空间 `:5055` 的官方后端地址，使用极空间账号登录即可。

> 极空间本机部署时，也可将 `ZSPACE_URL` 设为 `http://127.0.0.1:5055` 并选用 host 网络模式（详见 `docker-compose.yml` 注释）。

## 使用 Docker 运行

### docker run 一行启动

```bash
docker run -d \
  --name zspace-reader-web \
  --restart unless-stopped \
  -p 8555:8555 \
  -e PORT=8555 \
  -e ZSPACE_URL= \
  -e LOCK_ZSPACE_URL=false \
  -e SESSION_SECRET= \
  ghcr.io/f8fqzsp/zspace-reader-web:latest
```

### docker compose 启动

先复制环境变量模板并按需修改：

```bash
cp .env.example .env
docker compose up -d --build
```

使用已发布镜像时，注释 `docker-compose.yml` 中的 `build:`，并启用其中的 `image: ghcr.io/f8fqzsp/zspace-reader-web:latest`。

查看日志与停止服务：

```bash
docker compose logs -f
docker compose down
```

## 公开发布镜像说明

仓库内置 GitHub Actions 工作流 `.github/workflows/docker-publish.yml`：

- 在 `push` 到 `main` / `master`、推送 `v*` 标签、提交 Pull Request 以及手动触发时运行。
- 先执行 `verify` 任务：`npm ci`、`npm run typecheck`、`npm test`、`npm run build`。
- 通过后由 `docker` 任务自动构建 **`linux/amd64` + `linux/arm64`** 双架构镜像：
  - 始终推送至 GHCR：`ghcr.io/<owner>/<repo>`（自动转小写）；
  - 若仓库 Secrets 配置了 `DOCKERHUB_USERNAME` 与 `DOCKERHUB_TOKEN`，同时推送至 Docker Hub 的 `<username>/zspace-reader-web`。
  - 自动生成 `latest`（默认分支）、分支名、semver 标签与 `sha` 标签，并使用 GitHub Actions 缓存加速构建。
- Pull Request 仅验证构建，不推送镜像。

首次发布后，可在 GitHub 仓库的 Packages 页面将镜像包设为 Public，便于他人直接拉取。

### 离线导出 / 导入镜像

无法直接访问镜像仓库时，可在有网络的机器上导出 `.tar` 文件：

```bash
# 导出（以单架构为例）
docker pull ghcr.io/f8fqzsp/zspace-reader-web:latest
docker save -o zspace-reader-web.tar ghcr.io/f8fqzsp/zspace-reader-web:latest

# 在极空间或目标机器上导入
docker load -i zspace-reader-web.tar
```

导入后即可在极空间 Docker 图形界面中看到该镜像并创建容器。

## 环境变量说明

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8555` | 网页端服务监听端口，需与端口映射对应 |
| `ZSPACE_URL` | 空 | 极空间官方 `zreader` 后端地址；留空时在登录页手动填写，同机部署可使用 `http://127.0.0.1:5055` |
| `LOCK_ZSPACE_URL` | `false` | 设为 `true` 时锁定 `ZSPACE_URL`，不允许前端覆盖后端地址 |
| `SESSION_SECRET` | 空 | 会话签名密钥，建议设置为随机长字符串 |

> 如修改了 `ZSPACE_URL`，登录页面通常仍可手动填写地址；将其配置为默认值可减少重复输入。

## 快捷键 / 鼠标操作速查表

### 键盘

| 快捷键 | 功能 |
| --- | --- |
| `←` / `PageUp` | 上一页 |
| `→` / `PageDown` / `Space` | 下一页 |
| `T` | 打开 / 切换目录面板 |
| `B` | 添加 / 取消书签 |
| `F` | 进入 / 退出全屏 |
| `Esc` | 关闭弹窗 / 退出当前面板 |

### 鼠标 / 触控

| 操作 | 功能 |
| --- | --- |
| 滚轮上 / 下 | 翻页模式下的上一页 / 下一页 |
| 点击阅读区左侧约 1/3 区域 | 上一页 |
| 点击阅读区右侧约 1/3 区域 | 下一页 |
| 点击阅读区中间约 1/3 区域 | 呼出 / 隐藏控制栏 |
| 点击顶部、底部工具栏按钮 | 目录、书签、搜索、设置、主题、全屏等 |

## 许可证

[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE)（SPDX: `LicenseRef-MITNC-1.0`，除 Anthropic / Claude 及其关联方外按 MIT 条款自由使用）
