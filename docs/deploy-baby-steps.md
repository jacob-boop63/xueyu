# 学屿 · 保姆级部署教程（零基础）

> 目标：把你手机上的「学屿」装上能用（能注册登录、拍照识别、AI 解析、导出 Word）。
> 你只需要会：点网页按钮、复制粘贴命令。
> 全程约 **40 分钟**（含等 2 次 10 分钟的自动构建）。

整体只有 4 大步：
1. 买一台云服务器（15 分钟）
2. 登录服务器、粘贴一段命令把后端跑起来（15 分钟）
3. 在 GitHub 改一个地址 → 重新打 App（10 分钟，等）
4. 手机装上 APK（3 分钟）

---

## 第 1 步：买一台云服务器（约 15 分钟）

### 1.1 选哪家

任意一家都行，推荐 **腾讯云轻量应用服务器**（界面最简单）或 **阿里云轻量应用服务器**：

| 厂商 | 进入方式 | 要点 |
|---|---|---|
| 腾讯云 | 浏览器搜「腾讯云 轻量应用服务器」→ 注册/登录（可用微信）→ 实名认证 | 选 **2核4G** 起、系统 **Ubuntu 22.04 LTS**、地域选**离你近**的（如广州/上海/北京） |
| 阿里云 | 浏览器搜「阿里云 轻量应用服务器」→ 注册（可用支付宝/淘宝）→ 实名认证 | 同上，选 **2核4G**、**Ubuntu 22.04** |

> 内存一定要 **≥ 4G**（2G 也能跑，但要先加 swap，见文末「2G 内存怎么办」）。
> 价格：新用户常见 2 核 4G 一年 100~200 元（不同活动价不同，以付款页为准）。**别买按量付费/按小时计费的**，选包年包月。

### 1.2 下单时怎么选（一张表对照着点）

| 下单页面上的选项 | 选什么 |
|---|---|
| 地域 | 离你最近的城市 |
| 镜像 / 系统 | **Ubuntu 22.04 LTS**（64 位） |
| 套餐 | **2 核 4G**（内存 ≥ 4G，硬盘 ≥ 40G） |
| 购买时长 | 1 年（包年包月） |
| 用户名/密码 | 设置 root 密码，**记下来**（后面登录要用） |

买完后，在控制台「实例/服务器」列表里能看到这一台，状态「运行中」。记下 **公网 IP**（一串数字，如 `123.45.67.89`）。

### 1.3 放行端口（安全组 / 防火墙）

服务器默认只开 22 端口，我们的后端用 3000 端口，要额外放行：

- **腾讯云轻量**：进实例 → 「防火墙」标签 → 添加规则 → 端口填 `3000`，协议 TCP，来源 `0.0.0.0/0`，备注 `xueyu-api` → 确定。
- **阿里云轻量**：进实例 → 「防火墙」→ 添加规则 → 端口 `3000`、协议 TCP、授权对象 `0.0.0.0/0`。
- 顺便确认 `22`、`80`、`443` 也是开的。
- **不要**放行 5432、9000、9001。

---

## 第 2 步：登录服务器，粘贴命令把后端跑起来（约 15 分钟）

### 2.1 登录服务器

不用装任何软件，用网页版终端最简单：

**腾讯云**：实例列表 → 点这台服务器右侧的 **「登录」** → 弹窗里点「立即登录」（网页版）。
**阿里云**：实例列表 → 点「远程连接」→「Workbench」→ 输入 root 密码登录。

登录成功后，你会看到一个黑底白字的窗口，最后一行类似 `root@VM-0-12-ubuntu:~#` —— 这就是终端，**下面的命令都粘贴到这里执行**（粘贴后按回车）。

> 粘贴方法：在黑窗口里点鼠标右键 → 粘贴（或按 `Ctrl+Shift+V`）。

### 2.2 一行命令安装 Docker

```bash
curl -fsSL https://get.docker.com | sudo sh
```
等它跑完（1~3 分钟）。然后执行：
```bash
sudo usermod -aG docker $USER
```
**然后关掉这个终端窗口重新登录一次**（很重要，否则权限不生效）。

### 2.3 确认 Docker 装好了

```bash
docker --version && docker compose version
```
看到类似 `Docker version 27.x` 和 `Docker Compose version v2.x` 就对了。

### 2.4 把代码拉下来

```bash
sudo mkdir -p /opt/xueyu && sudo chown $USER /opt/xueyu
cd /opt/xueyu
git clone https://github.com/jacob-boop63/xueyu.git .
```
最后 `git clone` 如果成功，执行 `ls` 应该能看到一堆文件/目录（docker-compose.yml、apps、packages…）。

> 如果 `git clone` 提示需要用户名密码/403：说明仓库是私有的。两种办法：
> - 在 GitHub 仓库 → Settings → 把仓库改成 Public（代码本身不含密钥，密钥都在 `.env`）；
> - 或用 token 方式：`git clone https://jacob-boop63:<你的token>@github.com/jacob-boop63/xueyu.git .`

### 2.5 写配置文件 `.env`（最关键一步）

先复制模板并打开编辑：
```bash
cp .env.example .env && chmod 600 .env && nano .env
```

**nano 编辑器里的操作**：方向键移动光标；改完按 `Ctrl+O` 再按回车保存；按 `Ctrl+X` 退出。

把下面完整复制，粘贴到编辑器最前面（或先按 `Ctrl+K` 清空再粘贴）——**注意把 3 个尖括号里的内容换成你的**：

```ini
NODE_ENV=production
PORT=3000
HOST=0.0.0.0
API_BASE_URL=http://你的服务器公网IP:3000
ALLOW_INSECURE_PRODUCTION=true
LOG_LEVEL=info
CORS_ORIGINS=*

JWT_SECRET=改成随机字符串
JWT_EXPIRES_IN=7d

POSTGRES_USER=xueyu
POSTGRES_PASSWORD=改成强密码
POSTGRES_DB=xueyu
POSTGRES_PORT=5432

S3_ENDPOINT=http://localhost:9000
S3_REGION=us-east-1
S3_ACCESS_KEY=xueyu_minio
S3_SECRET_KEY=xueyu_minio_password
S3_BUCKET=xueyu
S3_FORCE_PATH_STYLE=true

AI_PROVIDER=auto
AI_TASK_ANSWER_PROVIDER=deepseek-main
AI_1_NAME=deepseek-main
AI_1_BASE_URL=https://api.deepseek.com
AI_1_API_KEY=sk-你的DeepSeek新key
AI_1_MODEL=deepseek-chat
AI_1_TIMEOUT_MS=60000

OCR_PROVIDER=auto
OCR_2_NAME=deepseek-vision
OCR_2_BASE_URL=https://api.deepseek.com
OCR_2_API_KEY=sk-你的DeepSeek新key
OCR_2_MODEL=deepseek-chat
OCR_2_TIMEOUT_MS=60000
```

**3 个要替换的地方**：
1. `你的服务器公网IP` → 第 1 步记下的 IP（如 `123.45.67.89`，**别带尖括号**）。
2. `改成随机字符串` → 生成一个，执行 `openssl rand -base64 48`，把输出整串复制替换进去。`改成强密码` → 随便一串复杂字符，如 `Xy2026!xueyu#88`。
3. `sk-你的DeepSeek新key`（两处）→ 你的 DeepSeek key。
   ⚠️ 你之前那个 key 已经在聊天里出现过，**先去 DeepSeek 开放平台控制台把它删除，新建一个**再填。

保存退出（`Ctrl+O` → 回车 → `Ctrl+X`）。

### 2.6 启动后端

```bash
cd /opt/xueyu
docker compose up -d --build
```
首次要下载依赖并构建，**3~8 分钟**，中间屏幕滚动很多字是正常的，等到提示符回来。

启动完成后检查：
```bash
docker compose ps
```
应该看到 postgres、minio、api 都是 `Up` / `healthy`。

看后端日志（确认启动成功）：
```bash
docker compose logs --tail 30 api
```
看到类似 `Node listening` / `学屿 API 启动配置` 就成功了。

### 2.7 验证（重要）

在终端里执行：
```bash
curl -s http://127.0.0.1:3000/health
```
期望看到 `{"status":"ok","checks":{"database":"ok","storage":"ok"}...}`。

再在**你自己电脑的浏览器**里打开：`http://你的服务器公网IP:3000/health`
- 也看到这段 JSON → 成功！手机也能访问了。
- 打不开 → 99% 是 **3000 端口没放行**：回到第 1.3 步检查防火墙/安全组。

> 如果 `api` 容器反复重启、日志说「生产环境 API_BASE_URL 必须为 https」，说明 `.env` 里 `ALLOW_INSECURE_PRODUCTION=true` 没写上；如果日志说「JWT_SECRET」，说明还是默认值——回去改 `.env`，再 `docker compose up -d`。

---

## 第 3 步：改地址 + 重新打包 App（10 分钟，等）

打开你电脑浏览器：`https://github.com/jacob-boop63/xueyu`

1. 顶部 **Settings** → 左侧 **Secrets and variables → Actions** → 点 `EXPO_PUBLIC_API_BASE_URL` 右侧的 **Update**（或铅笔图标）。
2. **Value** 里填：`http://你的服务器公网IP:3000` → 点绿色 **Update secret**。
   （填完后页面显示空的是正常的，GitHub 不回显 secret 值，不用管。）
3. 顶部 **Actions** → 左侧 **build-android** → 右侧绿色 **Run workflow** → 分支选 **main** → 再点绿色 **Run workflow**。
4. 等 **10~20 分钟**。页面出现新的一条运行记录，黄色圆点 → 变绿 ✅。
5. 点进这条记录 → 页面**最下方 Artifacts** → 点 **xueyu-android-apk** 下载（得到 zip）→ 解压出 **`xueyu-android.apk`**。

---

## 第 4 步：手机安装（3 分钟）

1. 把 `xueyu-android.apk` 传到手机：微信 → 文件传输助手（电脑上发给「文件传输助手」，手机上点开下载）；或数据线拷到手机「下载」文件夹。
2. 手机「文件管理」里点这个 apk → 按提示允许「安装未知来源应用」：
   设置 → 安全 → 更多安全设置 → 安装外部来源应用 → 把「文件管理 / 微信」打开 → 返回安装。
3. 被「纯净模式」拦住时：设置 → 系统和更新 → 纯净模式 → 关闭（或「仍要安装」）。
4. 装好后桌面出现 **学屿** → 打开。

---

## 装完自测顺序（十分钟）

1. 注册：填邮箱 + 密码（8 位以上，含字母和数字）。
2. 首页 → 拍照 / 选图上传错题 → 等上传完成 → 点「去识别并校正」→ OCR 识别出题号框 → 微调 → 下一步。
3. 确认题目 → 选错题集 → 「确认并保存到错题集」。
4. 进入题目 → 「生成答案解析」→ 几秒后出答案/解析/步骤 → 「采纳」。
5. 错题集 → 「AI 文档调节」→ 输入「把解析改简洁」→ 看 diff → 确认应用。
6. 错题集 → 「导出 Word」→ 选模板 → 导出 → 系统分享面板保存/发送。

任一步报错：把界面上的红色提示（含 `requestId`）或截图发我。

---

## 附：常见问题速查

| 现象 | 怎么办 |
|---|---|
| `docker compose up` 报 permission denied | 执行 `sudo usermod -aG docker $USER` 后**重新登录 SSH**；或直接每条 docker 命令前加 `sudo` |
| 2G 内存机器 `npm ci` 被杀（Killed） | 先加 swap：`sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile && echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab`，再 `docker compose up -d --build` |
| `docker compose ps` 里 api 一直 Restarting | `docker compose logs api` 看最后 20 行：多半是 `.env` 没配对（见 2.7 的提示） |
| 电脑浏览器打不开 `/health` | 检查云控制台防火墙/安全组是否放行 3000（第 1.3 步） |
| 手机 App 里所有请求都失败 | ① 构建时 Secret 是否改成了服务器 IP 并重跑了 Actions；② 手机浏览器打开 `http://服务器IP:3000/health` 看通不通 |
| 以后改了代码想更新后端 | 服务器上：`cd /opt/xueyu && git pull && docker compose up -d --build` |

## 附：以后有了域名怎么升级到 HTTPS

见 `docs/deploy-cloud-server.md` 的「阶段 B」：域名 A 记录指向服务器 IP → `.env` 改 `API_BASE_URL=https://你的域名`、`ALLOW_INSECURE_PRODUCTION=false` → 起 Caddy 自动申请证书 → GitHub Secret 改成 https 地址 → 重跑 Actions 重新打包。

## 附：成本与安全提醒

- 服务器费用：以付款页为准（新用户 2 核 4G 常见 100~200 元/年）；DeepSeek 按量计费，用量很小。
- 当前阶段是 **http + IP**，只适合自己内测；拿到域名后按上文切 HTTPS，再给别人用。
- `.env` 里有你的密钥和数据库密码，**不要发给别人**；之前出现在聊天里的那个 DeepSeek key 请务必轮换。
