# 学屿后端 · 云服务器部署手册（Docker Compose + Caddy）

> 适用：阿里云 / 腾讯云 / 华为云轻量应用服务器 等，带公网 IP、可装 Docker 的 Linux（Ubuntu 22.04 为例）。
> 当前你选择：**云服务器 + Docker Compose + Caddy**；**暂时没有域名** → 本文档给出「先 IP 访问内测，再补域名上 HTTPS」两阶段方案。

---

## 0. 准备

| 项 | 要求 |
|---|---|
| 服务器 | 2 核 4G 起（推荐 4G 内存，构建镜像时 npm 安装较吃内存），系统盘 ≥ 40G，Ubuntu 22.04 |
| 安全组/防火墙 | 放行：**22**（SSH）、**80**（HTTP，申请证书/跳转）、**443**（HTTPS）。**不需要**对外放行 5432/9000/9001/3000 |
| 软件 | Docker + Docker Compose v2（`docker compose version` 能出结果） |
| 已有 | 你的 DeepSeek Key（`sk-...`）——注意：之前那个 key 已出现在对话里，**请先在 DeepSeek 控制台轮换一个新的** |
| 域名 | 现在没有 → 先用 IP 访问（阶段 A），之后有域名再走阶段 B |

> 内存不足 4G 的机器，建议先加 swap（2G），否则 `npm ci` 可能被 OOM 杀掉：
> `sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile && echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab`

---

## 1. 安装 Docker（Ubuntu 22.04）

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
# 退出 SSH 重新登录，然后验证
docker --version && docker compose version
```

## 2. 拉代码

```bash
sudo mkdir -p /opt/xueyu && sudo chown $USER /opt/xueyu && cd /opt/xueyu
git clone https://github.com/<你的GitHub用户名>/xueyu.git .
# 如仓库为私有，用 token：git clone https://<用户名>:<token>@github.com/<用户名>/xueyu.git .
ls   # 应看到 docker-compose.yml  apps  packages  .env.example
```

## 3. 写生产 `.env`（这台服务器上的，不入 Git）

```bash
cp .env.example .env && chmod 600 .env && nano .env
```

改这几项（其余保持默认或按需）：

```ini
NODE_ENV=production
PORT=3000
HOST=0.0.0.0
# 阶段 A（没有域名，先 IP 访问）：填服务器公网 IP
API_BASE_URL=http://<服务器公网IP>:3000
# 临时逃生开关：仅阶段 A 用；阶段 B 上 HTTPS 后改回 false
ALLOW_INSECURE_PRODUCTION=true
LOG_LEVEL=info
CORS_ORIGINS=*
JWT_SECRET=<用 openssl rand -base64 48 生成一个>
POSTGRES_PASSWORD=<换一个强密码>
# 容器内数据库地址由 compose 覆盖，不用改
# DeepSeek：AI_1_* 与 OCR_2_*（同一个 key 可共用，但 OCR 要单独填编号组）
AI_PROVIDER=auto
AI_TASK_ANSWER_PROVIDER=deepseek-main
AI_1_NAME=deepseek-main
AI_1_BASE_URL=https://api.deepseek.com
AI_1_API_KEY=sk-你的新key
AI_1_MODEL=deepseek-chat
AI_1_TIMEOUT_MS=60000
OCR_PROVIDER=auto
OCR_2_NAME=deepseek-vision
OCR_2_BASE_URL=https://api.deepseek.com
OCR_2_API_KEY=sk-你的新key
OCR_2_MODEL=deepseek-chat
OCR_2_TIMEOUT_MS=60000
# S3：继续用容器内 MinIO（默认即可）；以后换云 OSS 再改 S3_*
```

> ⚠️ `API_BASE_URL` 里换成你服务器的**公网 IP**（在云控制台看）。`<...>` 的尖括号不要保留。

## 4. 启动

```bash
cd /opt/xueyu
docker compose up -d --build      # 首次构建约 3~8 分钟（看机器与网络）
docker compose ps                  # 4 个服务应都是 Up/healthy
docker compose logs -f api         # 看到 "学屿 API 启动配置 ... Node listening" 即成功
```

启动时 `api` 容器会自动执行 `prisma migrate deploy` 建表（见 Dockerfile CMD）。

## 5. 验证

**在服务器上：**
```bash
curl -s http://127.0.0.1:3000/health
# 期望：{"status":"ok","checks":{"database":"ok","storage":"ok"},...}
```

**在自己电脑浏览器：** 打开 `http://<服务器公网IP>:3000/health`
- 能返回 JSON → 公网通了（如果打不开：检查安全组/防火墙是否放行 3000，或 `ufw status`；阿里云轻量还要看「防火墙」面板）。
- 还打不开请看 `docker compose logs api` 的最后 30 行。

**注册冒烟：**
```bash
curl -s -X POST http://<服务器公网IP>:3000/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"test@example.com","password":"abc12345"}'
# 返回 {"data":{"token":"...","user":{...}}} 即后端全链路正常
```

## 6. 重新打包安卓 App（把 API 地址改成服务器公网 IP）

阶段 A 的 App 要连 `http://<服务器公网IP>:3000`：

1. GitHub 仓库 → **Settings → Secrets and variables → Actions** → 更新 `EXPO_PUBLIC_API_BASE_URL` = `http://<服务器公网IP>:3000` → Update secret。
2. **Actions → build-android → Run workflow → main** 重跑（约 10–20 分钟）。
3. 下载 Artifacts `xueyu-android-apk` → 解压 → 传到手机安装 → 打开试：注册/登录 → 拍照上传 → OCR → 保存 → AI 解析 → 导出 Word。

> 手机不需要和服务器同一个网络；只要服务器安全组放行了 3000，4G/Wi-Fi 都能连。

---

## 阶段 B：有域名之后（换 HTTPS，正式上线）

> 私网 IP 的 http 只适合内测：流量未加密（登录 token、题目内容会明文传输）。拿到域名后请尽快切 HTTPS。

1. DNS：把 `api.你的域名` 的 **A 记录** 指向服务器公网 IP（生效约几分钟，可用 `ping api.你的域名` 验证）。
2. 服务器 `.env` 改：
   ```ini
   API_BASE_URL=https://api.你的域名
   ALLOW_INSECURE_PRODUCTION=false
   ```
3. 启动 Caddy（自动申请 Let's Encrypt 证书，需 80/443 放行）：
   ```bash
   cd /opt/xueyu
   cat > Caddyfile <<'EOF'
   {
     email 你的邮箱@example.com
   }
   api.你的域名 {
     reverse_proxy api:3000
   }
   EOF
   ```
   把 `api` 服务从 `docker-compose.yml` 的 `ports` 对外暴露改为只对内网开放（或者保留 3000 也不影响），然后：
   ```bash
   docker run -d --name caddy --restart unless-stopped \
     --network xueyu_default \
     -p 80:80 -p 443:443 \
     -v $PWD/Caddyfile:/etc/caddy/Caddyfile:ro \
     -v caddy_data:/data -v caddy_config:/config \
     caddy:2
   ```
   > `--network xueyu_default` 要和 compose 网络名一致（`docker network ls | grep xueyu` 看实际名字，compose 默认 `<项目名>_default`，本项目 `name: xueyu` → 就是 `xueyu_default`）。
4. 验证：`curl -s https://api.你的域名/health`、`curl -s -X POST https://api.你的域名/api/v1/auth/register ...`
5. GitHub Secret 的 `EXPO_PUBLIC_API_BASE_URL` 改为 `https://api.你的域名` → Actions → Run workflow 重跑 → 重新装 APK。

---

## 运维常用

```bash
docker compose ps                      # 状态
docker compose logs -f api             # 看 api 日志（已脱敏，不含密钥/题干）
docker compose restart api             # 只重启 api
docker compose up -d --build           # 拉新代码后重新构建
git pull && docker compose up -d --build
# 数据库备份/恢复
docker exec -t $(docker compose ps -q postgres) pg_dump -U xueyu xueyu > backup_$(date +%F).sql
# 清理旧镜像（可选）
docker image prune -f
```

## 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| `api` 容器一直重启，日志出现「生产环境 API_BASE_URL 必须为 https」 | 阶段 A 忘了 `ALLOW_INSECURE_PRODUCTION=true` | 改 `.env` 后 `docker compose up -d` |
| `api` 日志「必须设置自定义 JWT_SECRET」 | `JWT_SECRET` 还是默认值 | 用 `openssl rand -base64 48` 生成替换 |
| `/health` 里 `database: down` | postgres 未就绪或密码不一致 | `docker compose logs postgres`；确认 `POSTGRES_PASSWORD` 没改过（改过要删 `postgres-data` 卷重来，数据会清空） |
| 浏览器打不开 `http://IP:3000` 但服务器上 curl 正常 | 安全组/防火墙没放行 3000 | 云控制台安全组 + 服务器 `ufw` 都放行 |
| 手机 App 请求失败 | App 里的地址是旧的（Secret 改后没重跑构建），或手机网络访问不到服务器 | 重跑 Actions 构建；手机浏览器先访问 `http://IP:3000/health` |
| 上传图片/OCR 慢或失败 | DeepSeek 网络不通或 key 无效 | 服务器上 `curl -sI https://api.deepseek.com` 测试；`docker compose logs api` 看 `OCR 识别完成` 的 provider 字段 |
| 构建镜像内存不足 | 服务器内存小 | 加 swap（见第 0 节） |
