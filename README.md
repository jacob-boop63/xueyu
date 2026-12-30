# 学屿（XueYu）— 移动端优先的学习助手

> 首个学习模块：**错题集**。架构为模块化 Monorepo，后续可追加背单词、学习计划、笔记、考试复习等模块。

- 移动端：React Native + Expo + TypeScript（`apps/mobile`）
- 后端：Node.js + Fastify 5 + TypeScript（`apps/api`）
- 共享包：类型 / Zod schema / 题号检测纯函数（`packages/shared`）
- 数据库：PostgreSQL + Prisma（含迁移）
- 对象存储：MinIO（S3 兼容，生产可换云 OSS/S3）
- 认证：JWT（邮箱 / 手机号 + 密码）
- AI / OCR：后端统一 Adapter，支持多组真实 Provider 与 Mock 模式
- 导出：`docx` 生成 `.docx`

---

## 1. 目录结构

```
.
├─ apps/
│  ├─ api/                 # Fastify 后端（src/modules 按学习模块组织）
│  └─ mobile/              # Expo 移动端（src/features 按模块组织）
├─ packages/
│  └─ shared/              # 前后端共享类型、schema、题号检测
├─ docs/
│  └─ phase-0-architecture.md   # 架构方案 + ADR 决策记录
├─ docker-compose.yml      # api + postgres + minio + minio-init
├─ .env.example            # 全部环境变量说明
└─ README.md
```

---

## 2. 本地运行

### 2.1 前置要求
- Node.js ≥ 20.11（本仓库用 Node 22 验证）
- Docker + Docker Compose（用于 PostgreSQL / MinIO；也可用本机 PostgreSQL）
- 移动端：Expo Go 或 Android 模拟器 / iOS 模拟器

### 2.2 安装依赖
```bash
npm install            # 根目录执行（npm workspaces）
```

### 2.3 启动数据库与对象存储
```bash
cp .env.example .env   # 按需修改
docker compose up -d postgres minio minio-init
```

### 2.4 迁移数据库并启动后端
```bash
npm run db:generate --workspace apps/api   # 生成 Prisma Client
npm run db:deploy  --workspace apps/api     # 执行迁移（= prisma migrate deploy）
npm run dev:api                             # 启动 API（tsx watch）
# 验证
curl http://localhost:3000/health
```

### 2.5 启动移动端
```bash
cd apps/mobile
cp .env.example .env     # 填 EXPO_PUBLIC_API_BASE_URL
npm run start            # expo start
```

### 2.5.1 无 Docker 临时联调（LITE_MODE，可选）

本机没有 Docker / PostgreSQL / MinIO 时，可以用 **LITE_MODE** 跑起完整 API：
数据存内存（重启清空）+ 上传/导出文件存本地磁盘，AI/OCR 仍走 `.env` 里的真实 Provider（DeepSeek 照常可用）。**仅限本机/局域网临时联调，生产禁用**（`NODE_ENV=production` 且 `LITE_MODE=true` 会启动报错）。

```ini
# .env（本机）
NODE_ENV=development
API_BASE_URL=http://<电脑局域网IP>:3000   # 必须是手机能访问到的地址（签名上传/读图链接用它）
LITE_MODE=true
LITE_DATA_DIR=var/lite
```

```bash
npm run dev:api          # 或 npx tsx apps/api/src/server.ts
curl http://127.0.0.1:3000/health
```

Windows 首次需要放行入站 3000（管理员终端执行一次）：

```powershell
New-NetFirewallRule -DisplayName "学屿 API 3000" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private
```

然后手机浏览器打开 `http://<电脑局域网IP>:3000/health` 能看到 JSON 即通。限制：重启后用户/错题集/解析会清空；数据不共享给多实例；正式环境请用下面的 Docker Compose（PostgreSQL + MinIO）。

### 2.6 一键 Docker 启动（api + postgres + minio）
```bash
docker compose up -d --build
curl http://localhost:3000/health
```

---

## 3. 环境变量
完整说明见根目录 `.env.example`。关键项：

| 变量 | 说明 |
|---|---|
| `API_BASE_URL` | 对外访问地址；**生产必须 https**（启动校验） |
| `DATABASE_URL` | PostgreSQL 连接串 |
| `JWT_SECRET` | 令牌签名密钥；生产必须改强随机值 |
| `S3_*` | 对象存储端点/密钥/桶；本地 MinIO，生产可换云 OSS/S3 |
| `AI_PROVIDER` | `auto` / `mock` / 指定 Provider 名称 |
| `AI_n_NAME / AI_n_BASE_URL / AI_n_API_KEY / AI_n_MODEL` | 第 n 组 AI 模型（OpenAI 兼容） |
| `AI_TASK_ANSWER_PROVIDER` / `AI_TASK_DOC_EDIT_PROVIDER` | 不同场景选择不同 Provider |
| `OCR_PROVIDER` / `OCR_n_*` | OCR 第三方视觉模型（多组兼容） |

---

## 4. Mock 模式与真实 Provider

- **无任何 API Key 时自动进入 Mock 模式**：接口返回模拟结果并带 `mode: "mock"`，界面明确标注「模拟结果」，**不冒充真实结果**。
- **接入真实 DeepSeek**（答案解析）：
  ```bash
  AI_1_NAME=deepseek-main
  AI_1_BASE_URL=https://api.deepseek.com
  AI_1_API_KEY=sk-你的key
  AI_1_MODEL=deepseek-chat
  ```
- **接入真实 OCR（示例：通义 qwen-vl-ocr）**：
  ```bash
  OCR_1_NAME=qwen-ocr
  OCR_1_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
  OCR_1_API_KEY=sk-你的key
  OCR_1_MODEL=qwen-vl-ocr
  ```
- 需要多模型时追加 `AI_2_*` / `OCR_2_*`，并用 `*_TASK_*_PROVIDER` 指定场景。
- **OCR 也可直接用 DeepSeek 视觉**（实测 `deepseek-chat` 接受图片输入并返回带坐标文本块）：
  ```bash
  OCR_2_NAME=deepseek-vision
  OCR_2_BASE_URL=https://api.deepseek.com
  OCR_2_API_KEY=sk-你的key
  OCR_2_MODEL=deepseek-chat
  OCR_2_TIMEOUT_MS=60000
  ```

---

## 5. 数据安全（ADR-06 基线）

1. 密钥只在后端环境变量；不入库、不进移动端、不回显给客户端。
2. 日志脱敏（`authorization/password/token/apiKey/secret`），不记录请求体/响应体、图片内容、题干原文。
3. 生产 `API_BASE_URL` 强制 https。
4. 发给第三方 OCR/AI 的内容最小化（仅必要题目/图片），不附带用户身份信息。
5. 不启用第三方数据留存/微调，请求带 `store:false`。

---

## 6. 生产部署（云服务器 + Docker Compose + Caddy）

> 逐步手册：`docs/deploy-baby-steps.md`（零基础保姆级：买服务器 → 粘贴命令 → 重新打包 → 手机安装）；`docs/deploy-cloud-server.md`（更全的运维与 HTTPS 升级）。

1. 准备一台云服务器，安装 Docker / Docker Compose，域名 A 记录指向服务器。
2. 拉取代码，`cp .env.example .env`，修改：
   - `NODE_ENV=production`
   - `API_BASE_URL=https://api.你的域名`
   - `JWT_SECRET` 改为强随机值
   - `POSTGRES_PASSWORD` 改为强密码
   - `S3_*` 指向云 OSS/S3 兼容端点（或继续用 MinIO 数据卷）
   - 真实 AI / OCR Key
3. `docker compose up -d --build`（`api` 启动时自动 `prisma migrate deploy`）。
4. Caddy 反代（Caddyfile 示例）：
   ```
   api.你的域名 {
     reverse_proxy 127.0.0.1:3000
   }
   ```
   `docker run -d --name caddy -p 80:80 -p 443:443 -v caddy_data:/data -v ./Caddyfile:/etc/caddy/Caddyfile caddy:2`
5. 移动端：在 `apps/mobile/.env` 设置 `EXPO_PUBLIC_API_BASE_URL=https://api.你的域名`，用 EAS Build 构建 Android/iOS。

---

## 7. 架构说明（扩展点）

- **后端模块**：`apps/api/src/modules/index.ts` 的 `MODULES` 注册表；新增模块 = 新目录 + 注册一行。
- **移动端模块**：`apps/mobile/src/app/navigation/moduleRegistry.ts` 注册学习模块（错题集首个接入）；`RootNavigator` 按注册表挂载页面，新增模块只需加注册项 + 组件映射。
- **认证**：`apps/api/src/modules/auth`（邮箱/手机号+密码，JWT 载荷只含 sub）；`apps/api/src/plugins/auth.ts` 提供 `app.authenticate`。
- **文件**：`apps/api/src/modules/files`（预签名直传 + multipart 直传 + confirm + 签名读取 + 删除；魔数校验、大小限制、归属校验）。
- **共享层**：`packages/shared/src/question-number/detector.ts`（多格式题号检测，可单测）、`types/`、`schemas/`。
- **适配器**：`apps/api/src/adapters/{ocr,ai,storage,export}` 统一接口，Provider 可替换。
  - OCR 多组 Provider：`OCR_1_*`、`OCR_2_*`…（OpenAI 兼容视觉模型，如 qwen-vl-ocr / glm-4v-plus / doubao-vision / siliconflow 视觉模型），`/api/v1/ocr/recognize` 返回 `mode: "real" | "mock"`，失败自动重试 1 次后降级 Mock 并带 warnings（界面明确标注「模拟结果」）。
- **数据库迁移**：`apps/api/prisma/migrations` 可追加，schema 保持向后兼容。

---

## 7.1 移动端打包（Android 安装包）

本仓库不提交生成本地原生工程（`apps/mobile/android` 已被 gitignore），按需生成：

**方式 A：GitHub Actions（推荐，零本地环境）**
1. 推送仓库到 GitHub，在 Settings → Secrets 添加 `EXPO_PUBLIC_API_BASE_URL`（生产 https 地址）；如需发布签名，再加 `ANDROID_KEYSTORE_BASE64 / ANDROID_KEYSTORE_PASSWORD / ANDROID_KEY_ALIAS / ANDROID_KEY_PASSWORD`（不填则 debug 签名，仅内测）。
2. Actions → `build-android` → Run workflow，完成后下载 Artifacts `xueyu-android-apk`。
> 逐步操作手册（含建仓库、推送、排错）见 `docs/build-apk-via-github.md`。
> 当前 GitHub 连接器只能读、**不能建仓库/推送**（403），所以前两步需要你手动执行。

**方式 B：本地构建（需 JDK 17 + Android SDK）**
```bash
cd apps/mobile
cp .env.example .env          # EXPO_PUBLIC_API_BASE_URL
npx expo prebuild --platform android --clean
cd android && ./gradlew assembleRelease
# 产物：android/app/build/outputs/apk/release/app-release.apk
```

**方式 C：EAS 云构建（需 Expo 账户）**
```bash
cd apps/mobile
npx eas-cli login
npx eas-cli build -p android --profile preview   # 出 APK（eas.json 已配置）
npx eas-cli build -p ios --profile production    # iOS 需 Apple 开发者签名
```
> 构建前请确保 `API_BASE_URL` 为 https（生产环境启动校验会拒绝 http）。

## 8. 已知限制

- **去手写不承诺 100% 自动**：MVP = 印刷体 OCR + 人工擦除/裁剪 + AI 整理题干。
- 公式/手写 OCR 精度有限，必须经「框选校正 + 编辑确认」。
- 本机未验证 Docker / PostgreSQL 迁移（开发机无 Docker）；需在带 Docker 的环境做 E2E 验证。
- 短信验证码 / 第三方登录未接入（预留扩展点）。

---

## 9. 阶段进度

- [x] 阶段 0：架构、目录、依赖、数据模型、部署方案与 ADR
- [x] 阶段 1：Monorepo / 后端骨架 / Prisma 迁移 / Docker / `/health` / README
- [x] 阶段 2：认证（JWT/邮箱/手机号+密码）、文件上传（预签名/直传/魔数校验/越权 404）、S3 适配器、移动端 Expo 骨架（登录/注册/拍摄选图/压缩/上传进度/弱网队列）
- [x] 阶段 3：OCR Service（多组第三方视觉 Provider + Mock、超时重试降级、耗时统计）、题号检测接口、移动端框选校正页（拖拽/缩放/新增/删除/合并/题号可编辑）
- [x] 阶段 4：题目编辑确认页（可编辑结构化字段）、错题集 CRUD、去重（题干相似度阈值 0.82，命中返回 409 + duplicates 由用户选合并/跳过/仍保存）、合并重复题、云端同步（pull 增量 / push LWW）
- [x] 阶段 5：AI Service（DeepSeek/OpenAI 兼容 + Mock 多组、JSON 结构化校验、重试与降级标注、缓存键）、答案解析生成/采纳（可编辑）/放弃（AiEditLog）、移动端题目详情页
- [x] 阶段 6：AI 文档调节（作用域：整份/某题/某段落；DeepSeek 返回 JSON edits + 本地规则兜底；diff 预览 → 确认应用；撤销/重做；版本记录来自 AiEditLog）
- [x] 阶段 7：Word 导出（docx 四模板 FULL/STEM_ONLY/Q_AND_ANALYSIS/BY_KNOWLEDGE、选项含原图/错因/标签、导出任务 ExportJob、S3 私有桶 + 5 分钟签名下载、移动端预览/导出/分享/记录）
- [x] 阶段 8：安全基线测试、离线同步队列、验收清单（`docs/acceptance.md`）、Android 构建流水线（GitHub Actions + EAS）、部署文档

## 10. 扫描增强、图标与 App 内更新通道（v0.2.0）

- **文档扫描预处理**（`POST /api/v1/files/:id/scan`，`apps/api/src/modules/files/scan.ts`）
  - 流程：EXIF 自动摆正 →（可选手动旋转 90°）→ 纸页边缘检测（Otsu 阈值 + 最大亮连通域 + 极值角点）→ 透视矫正裁切 → 灰度 + 对比度归一化 + 锐化 → 另存为新图片 fileId。
  - 移动端「框选校正」页会自动先调用 scan 再对增强图调 OCR（DeepSeek）；检测不到纸页时安全降级为「不裁切、仅增强」。依赖 `sharp`（npm 预编译二进制，Docker alpine 需 linuxmusl 包，lock 已包含全部平台）。
  - 新增测试：`apps/api/src/__tests__/scan.test.ts`（合成照片：斜放纸页自动裁切、纯白降级、旋转 90°、路由鉴权/越权）。
- **软件图标**：`apps/mobile/assets/icon.png`（1024 主图标）+ `adaptive-icon.png`（Android 自适应前景，青色底 `#D6F3EE` 居中徽章）。替换图标后需重新构建 APK 才生效。
- **App 内联网更新通道**：`apps/mobile/src/shared/update/updateChecker.ts` + 首页「软件更新」卡片。
  - 构建工作流每次成功出包后，会把 APK 发布到 GitHub Release（tag `android-v<app.json version>`，`--latest`，需工作流 `permissions: contents: write`）。
  - App 首页静默检查 `/releases/latest`，发现新版本弹出提示 → 用浏览器打开 APK 直链下载，下载后点开即可覆盖安装（数据保留；不做静默安装）。
  - **前提：仓库需为 Public**（匿名请求 GitHub API 才能读到 release；私有仓库会得到 404，App 会提示「更新通道不可用」）。升级版本 → 改 `apps/mobile/app.json` 的 `version` 并推送，CI 自动出包并更新 latest release。
- **发版流程**：改 `version` → push 到 main（触发 build-android）→ 等绿色 → 手机上打开 App → 首页「检查更新」→ 发现新版本 → 下载覆盖安装（首次升级到 0.2.0 需手动装一次新包）。

## 11. 多级题号 + 多页连排 + 拍摄质量检测（v0.3.0）

- **层级题号**（`packages/shared/src/question-number/merge.ts` `mergeQuestionsAcrossPages`）：`1.` / `一、` / `第1题` 是顶级题号（开新题）；`(1)`、`[1]` 是二级；`①` 是三级——子题都归入当前大题并记录在 `subQuestions`。若整份文档只出现子级题号（如通篇 `(1)(2)` 或 `①②`），会自动把最底层级提升为顶级，避免所有内容粘成一题。
- **多页连排**：`POST /api/v1/ocr/recognize-pages`（`pages: [{fileId}]`，最多 8 页）逐页 OCR → 合并：**下一页开头（在第一个顶级题号出现之前）的子题/无题号续行，自动并入上一页最后一道题**（`continued=true`，`pageBoxes` 每页一条裁剪框）；整页无题号的续页也并入。返回 `pages[]` 与 `merged[]`。
- **移动端多页流程**：上传 ≥2 张时点「去识别并校正」进入 `MultiPageReviewScreen`：逐页扫描增强 → 清晰度检测 → 多页识别合并 → 页切换预览（框随题高亮，跨页题标「跨页」）→ 可改题号/移除误判题 → 逐题确认保存（确认页通过 `questionMedia` 按题切换对应页图片）。单张仍走框选校正页，但也改为调用 `recognize-pages` 单页模式，同样获得层级归组。
- **拍摄质量检测（提示重拍）**：`/files/:id/scan` 返回 `quality { ok, blurScore, brightness, reason }`：拉普拉斯方差 < 100 → `blurry`；亮度 < 45 → `too_dark`；亮度 > 246 且几乎无纹理 → `too_bright`；短边 < 480px → `too_small`。单页/多页在扫描后都会弹窗「照片不够清晰，建议重拍」（可去重拍，也可坚持继续并在页面顶部提示结果可能不准）。
- **去彩色手写**：`scan` 默认 `removeInk: true` —— 把高饱和度彩色像素（红笔批改、蓝笔、荧光笔等）漂白；**黑色/铅笔手写与印刷体无法靠颜色区分**，仍需在确认页人工整理或 AI「去手写」提示词处理（诚实限制）。
- 测试：shared 50（新增 6 个层级/跨页合并单测）+ api 101（新增识别质量/去红笔/多页接口测试）。

## 12. 扫描增强图直显 + 题目以裁剪图为准 + 图片题 AI 解析（v0.4.0）

> 参考作业帮「整页拍题 → 自动/手动框题 → 结果页对照原题」与扫描全能王「自动裁边 → 增强滤镜 → 软件内预览」的做法：把「扫描增强图 + 题目框」作为核心数据——题目以扫描图裁剪出的图片为准，OCR 文本只做草稿，图形/图表/公式等材料不再因「转文本」而丢失。

- **修复「拍两张图后题目框位置全错」**（三个根因）：
  1. 旧实现在 `MultiPageReviewScreen` / `CropCorrectionScreen` 把画布高度截断为屏高 42%/56%，而 `<Image resizeMode="contain">` 会等比缩小并留黑边，框却按整个容器宽高算 → 系统性错位。新增 `packages/shared/src/image/fit.ts`：`fitSize(maxW, maxH, aspect)` 让画布宽高比永远等于图片宽高比、图片精确铺满；`boxToRect` / `deltaToNormalized` 统一换算。
  2. 多页审核页在签名 URL 未加载时用本地原图垫底（本地原图与 scan 图裁切/比例不同 → 坐标系不一致）。现在框选底图只用扫描增强图，未就绪时显示加载占位、不画框。
  3. 旧拖拽把「累计位移」反复叠加在旧 bbox 上导致框飞出。现在用「按下时的起始框 + 累计位移」计算。
- **扫描增强图直接显示 + 可编辑题目框**：新增组件 `apps/mobile/src/features/mistakes/components/ScanFrameCanvas.tsx`（多页审核页、框选校正页共用）：底图 = 锐化 + 去手写 + 裁切后的扫描图；框可拖动、选中后拖右下角圆点缩放；点图片或「查看扫描大图」全屏预览增强图；多页审核页新增「新增题目框 / 删除该题」；题目卡片改为显示「裁剪图」（`QuestionCropImage`）而非 OCR 文本。
- **题目以裁剪图呈现与保存**：保存记录 `sourceImageId`（扫描图 fileId）+ `cropBox`；新增 `components/QuestionCropImage.tsx`（`cropViewLayout` 精确裁剪显示 + `getFileUrlCached` 240s 签名缓存）：
  - 确认页顶部显示当前题裁剪图；**题干允许留空**（有图即可保存）；切换题号时用该题自己的 OCR 草稿重置表单（修复多题切题时的串稿）。
  - 详情页顶部显示题目图片；错题集列表卡片显示题目方形缩略图。
- **AI 答案解析支持图片题（vision）**：`AiTaskInput.images` + OpenAI 兼容适配器多模态 content；`POST /questions/:id/ai/answer-analysis` 用 sharp 按 `cropBox` 裁剪扫描图（外扩 1.5% 边距、JPEG、≤1400px）随请求发送；无文字题干的纯图片题也能解析；缓存键纳入 `sourceImageId` + `cropBox`（纯图片题不撞 key）。实测真实 DeepSeek：10KB 裁剪图 1.6s 返回结构化解析（能读出题干/选项/公式）。
- 测试：shared 59（新增 `fit` 9 个）+ api 105（新增图片题 AI 解析 4 个）+ 三仓 `tsc --noEmit` 0 错 + `expo export --platform android` 通过。
