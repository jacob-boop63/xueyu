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

## 13. 切题修复 + 扫描相机/预览 + 照片归档 + 开发者日志通道（v0.5.0）

### 13.1 题目切分错乱的根因与修复（切题不是 DeepSeek 做的）
- **分工**：DeepSeek 视觉只负责 OCR——返回带归一化坐标的文字块（blocks）；「哪些块属于同一题、哪块开启新题、跨页如何合并」由我们自己的规则算法 `mergeQuestionsAcrossPages`（`packages/shared/src/question-number/merge.ts`）完成。
- 用真实上传的 3 张化学试卷（`apps/api/var/lite/files/...`）重放 OCR 后，定位到 4 类噪声把规则带偏：
  1. **手写答案字母被 OCR 并入题号行首**（`D 1、（25-26 …）`、`C 4、（26-27 …）`）→ 题号识别不到，于是上一题把下一题整段吞掉；
  2. **图表刻度 / 手写分数等裸数字块**（`30`、`70`、`0 3 6 9 12 15 …`、`25 35 45 55 65`、`0.05%`）被当成题号 → 凭空多出大量「幽灵题」，题目被切碎、框乱飞（截图里 15 道题就是这么来的）；
  3. **章节标题**「一、物质的变化和性质」「二、空气」被当成题目「一」「二」；
  4. **整页无顶级题号时整页并入上一题** → 下一页开头半页内容被硬塞给上一题，形成巨大的跨页框；另有两个边界问题：阅读顺序排序把高块（「图2」）与单行题干误判为同一行导致归属错题；OCR 把页面最后一行报成 y=1.0 时框被压成 0 高度。
- **修复内容**：剥离开头 1~2 个手写答案字母（+空白）后再识别题号；裸数字块不再当作题号；页码页脚 / 纯数字块 / 章节标题在切题前直接剔除（不开启新题、不计入任何题目框）；跨页续接只在「下一页开头未编号块总高 ≤ 28% 页高」时并入上一题，一大段开头单独成「无号题」由用户处理；阅读顺序容差改用较矮块的行高；越界框整体上移修正。
- **重放效果**：真实 3 页合并结果 9 道：`1 / 2 / 3 / 4(跨页：第 1 页题干 + 第 2 页选项) / 5 / 6 / (无号：第 3 页开头半页) / 9 / 10`，与试卷一致。
- 新增 shared 单测 4 个（手写前缀、裸数字+页码、章节标题、跨页阈值）。

### 13.2 拍摄页重做 + 应用内扫描相机 + 扫描预览（类扫描全能王拍后界面）
- **拍摄页 `CaptureScreen`**：顶部只留标题与学科 chips；底部固定「拍照 / 从相册选择」两个按钮（不再有顶部按钮被状态栏/任务栏挡住的问题）；中间只展示**当前这一批**照片（缩略图网格、上传进度、移除、失败重试）；新照片上传完成后**自动进入下一步**（不再需要手动点「去识别并校正」；从后续页面返回时列表下方才会出现该按钮）。
- **应用内扫描相机 `ScanCameraScreen`（expo-camera）**：全屏取景 + 四角取景框 + 提示、闪光灯切换（自动/开/关）、**连续连拍**（可一次拍多张，右下角「完成 N」进入处理；点左下角缩略图可删最后一张）、快门白闪动画。
- **扫描预览 `ScanPreviewScreen`**（单张拍完后的处理界面）：默认「智能增强」= 自动裁边 + 灰度锐化 + 去彩色手写；可切「仅裁边 / 原图」对比；「左转 90°」「重拍这张」「下一步：标出题目框」；清晰度不足提示重拍；下一步直接把增强图交给框选校正页（`preScanned=true`，不重复扫描）。多张则进入 `MultiPageReviewScreen`。
- 说明：Expo 托管模式下 expo-camera 拿不到实时帧做「实时边缘追踪」，取景框为静态对齐辅助；真正的纸页边缘检测 + 透视裁切在拍完后由服务端 `sharp` 完成。

### 13.3 照片按「日期+学科」归档，未整理成错题集直接删除
- 本地目录：`文档/学屿/错题照片/<YYYY-MM-DD>-<学科>/photo-*.jpg`（如 `2026-12-30-化学`），由 `state/photoStore.ts` 管理；同一天同一学科多次拍摄复用同一文件夹、不覆盖已有照片。
- 保存 / 合并任一题到错题集 → `markBatchSaved()` 标记已整理，文件夹保留；若这批照片没整理成错题集（返回首页、切换学科、清空）→ 直接删除本批照片（文件夹空了也删）；每次进入拍摄页会清理上次残留批次与旧队列。
- 拍摄页选的学科会作为确认页默认科目。

### 13.4 开发者日志通道（用真实照片/真实链路调试）
- 服务端 `apps/api/src/lib/devlog.ts` + `modules/dev/routes.ts`；LITE_MODE 默认落盘到 `apps/api/var/lite/devlog/`：
  - `server-YYYY-MM-DD.jsonl`：`http`（方法/路径/状态/耗时/用户）、`file_upload/file_confirm/scan`（含落盘 key、参数、裁切四边形、质量）、`ocr_page`（每页原始 blocks 文字+坐标）、`ocr_merged`（切题结果 + 每页框）、`ai_answer`（输入/是否带图/输出）、`question_save`；
  - `client-YYYY-MM-DD.jsonl`：手机端上报的操作事件（相机开拍/完成、扫描模式切换、切题结果、保存、归档清理等）与 API 请求/响应摘要（`shared/debug/devLog.ts`，自动脱敏 `password/token/authorization` 等字段并截断长字符串）。
- 接口：`POST /api/v1/dev/logs`（手机端批量上报；仅启用 devlog 的环境有效，生产 404）；`GET /api/v1/dev/logs?limit=200&source=all|server|client`（请求头 `x-dev-key: xueyu-dev`，回读尾部日志）。
- 配置：`DEV_LOG=true|false`（默认 true；test/生产不写）、`DEV_LOG_DIR`、`DEV_LOG_KEY`。
- 排查方式：手机操作后直接看 `apps/api/var/lite/devlog/`（或 GET 接口）→ `ocr_page` 的 blocks 可离线重放切题算法；`file_upload`/`scan` 的 `key` 对应磁盘上的真实原图/扫描图。

### 13.5 修复 v0.5.0 照片无法上传（中文归档路径 + fetch(file://) 的坑，v0.5.1）
- **现象**：拍摄页 3 张照片一直「未上传」，重试无效；服务端日志里 `PUT` 返回 200，但 `POST /files/:id/confirm` 一律 **415**「文件内容不是受支持的图片」。
- **根因**：新加的归档目录含中文（`学屿/错题照片/2026-12-30-数学/`）。v0.5.0 用 `fetch(localUri).then(r => r.blob())` 读本地照片再传；而 Expo 的 `OkHttpFileUrlInterceptor` 把 `file://` 转成 OkHttp URL 后**没有解码百分号编码**，中文路径直接按 `%E5%AD%A6...` 去找文件 → 返回 404 文本 `File not found`（14 字节）。客户端没检查 `r.ok`，把这 14 字节文本当成 JPEG PUT 上去（服务端不验内容，PUT 照常 200），到 confirm 校验魔数时才 415。
- **修复**：
  - `mistakesApi.ts` 新增 `putFileToSignedUrl`：改用 `expo-file-system` 的 `File.createUploadTask(..., UploadType.BINARY_CONTENT)` 原生流式上传（按真实文件路径读字节，带进度，非 ASCII 路径无问题）；移除旧的 `putToSignedUrl(blob)`。
  - `uploadFlow.ts` 上传前检查本地文件存在且非空、用真实文件大小 presign / confirm；错误信息区分「本地照片不存在」与网络失败。
  - `CaptureScreen` 显示第一张失败照片的具体原因（不再只有「重试」角标）。
- 旧版本留下的坏文件（内容为 `File not found` 的 14 字节 `.jpg`）已从 `apps/api/var/lite/files/` 清理。
- 排查依据：`apps/api/var/lite/devlog/client-2026-12-30.jsonl` 中 `confirm` 的 `requestBody.size=14` 与 `error` 字段。

## 14. 原题图 Word + 解析文档 + 白底扫描增强 + 一键确认（v0.6.0）

### 14.1 为什么「框选 3 道题，导出的 Word 只有 1 道」（日志定位与修复）
- 查 `apps/api/var/lite/devlog/`（21:33–21:36 时段）：OCR 合并得到 8 个候选框（真实 `multipage_merged`：`["1","2","3","4","","","9","10"]`）；之后**只有一次** `POST /collections/:id/questions`（`question_save`：题号 `2`，`idx=0`），没有任何其他题目的保存请求；导出（`POST /collections/:id/exports`，template=FULL）发生在 21:35:08，集合里当时确实只有 1 道题。导出的 docx `word/document.xml` 也确认只有 1 题且全为文字（无 `w:drawing`）。
- 根因是旧确认页的交互：以为「确认」会保存全部框选题目，但旧流程每次只保存**当前这一题**，保存后仅自动切到下一题的 tab（提示“继续下一题”），其余题需要再点一次保存——实际只点了 1 次。
- 修复（v0.6.0）：确认页重做，**一次「确认这 N 道题并生成 Word 文档」保存全部题目**（`force=true` 不再被重复拦截卡住；保留逐题草稿可改/可留空；部分失败重试会跳过已保存题）→ 自动进入「生成错题文档」页完成 AI 解析与两份 Word 的生成/下载。

### 14.2 扫描增强升级（去阴影纯白底 + 笔画锐化 + 更宽的去手写判定）
- 旧版 `greyscale().normalise().sharpen()` 只做全局对比度，纸面阴影/灰底会原样保留成灰色。
- 新版 `scan.ts#enhancePixels`：
  1. 亮度 `L`；1/4 降采样 + **最大值滤波（灰度膨胀）+ 盒式模糊** 估计局部「纸面亮度」`B`（最大值滤波取周围最亮的纸面像素，不会被文字拉低；可跟随阴影/光照缓慢变化），再双线性插值回原尺寸；
  2. 阴影归一化 `ratio = L / B`：`ratio ≥ 0.86 → 255`（纸面含阴影统一纯白）、`ratio ≤ 0.38 → 0`（笔画压黑）、中间线性 + gamma 1.25 加深；
  3. **USM 反锐化掩模**（半径 1px，amount 1.0）强化笔画边缘；`≥246` 直接置 255 去纸纹灰噪；
  4. 去彩色手写改用更宽松的彩度/饱和度判定（chroma ≥ 18、sat ≥ 0.16，深蓝/深红笔也能去掉），并与背景估计解耦（先按原始彩色像素算背景，再掩掉彩色像素为白，避免阴影中的淡蓝纸底被漂白后抬高背景、反而在周围留下灰斑）；
  5. 关闭去手写时，彩色大块内容（照片/色块）按原灰度保留，不被误当阴影漂白。
- 真实三页化学卷重跑：白底占比 90%+、平均亮度 242、耗时 ~0.7s/页；黑色/铅笔手写与印刷字同色，无法靠颜色安全区分（保留，避免误删印刷字）。

### 14.3 Word 导出以「原题裁剪图」呈现，不再转文字
- 导出服务按每道题的 `sourceImageId + cropBox` 用 sharp 裁剪扫描增强图（外扩 1.5%、最长边 1400、JPEG 90）；`docx.ts` 在存在题目图时**只插入图片**，不再输出 OCR 题干/选项文字（坐标图、仪器图、选项排版原样保留）；历史无图题兜底仍走文字。答案/解析/知识点照常输出，多行解析拆段排版。
- 导出预览同步：有裁剪图的题显示「原题图（不转文字）」。

### 14.4 拍一次 → 人工确认 → 自动产出「原题文档 + 解析文档」
- 新页面 `StudyDocsScreen`（确认页保存后自动进入）：
  1. 对每道未生成过解析的题，调用 DeepSeek 视觉模型（带上按题目框裁出的原题图）生成 `answer/analysis/knowledgePoints` 并写回题目（已有解析则复用；真实 AI 约 2~3s/题）；DeepSeek API 本身不提供联网搜索能力，因此由视觉模型直接看图解题（图中仪器/坐标图/选项可读），不使用 OCR 转写文字；
  2. 生成两份 Word：`STEM_ONLY`（原题文档：仅原题图）+ `FULL`（解析文档：原题图 + 【答案】+【解析】+【知识点】），存 `exports/` 并写入导出记录；
  3. 下载到本机缓存，页面提供两个「打开 / 分享」按钮（可保存到文件/发微信），失败可重试。
- 移动端 `study_docs_ready / study_docs_failed / batch_confirmed` 事件写入 client devlog。

### 14.5 删除「AI 文档调节」功能
- 移除错题集页的入口按钮、`DocumentEditorScreen` / `documentsApi` 与路由注册；后端删除 `modules/documents`（doc 快照 / ai-edit propose/apply/undo/redo）与对应测试；`modules/index.ts` 不再注册 documents。（`shared` 中旧 document 类型暂留但无引用。）

### 14.6 LITE_MODE 落盘持久化（重启不再丢错题集）
- `server.ts#buildLiteApp`：用户 / 文件记录 / 错题集与题目 / 导出任务快照到 `<LITE_DATA_DIR>/db.json`（各内存 store 支持 `initial/onChange`，120ms 防抖 + 临时文件原子 rename；`onClose` 落盘）；重启后自动恢复。隔离端口冒烟：注册→上传→存题→DeepSeek 解析→导出两份 docx→重启服务→错题集/解析/导出记录全部保留。

## 15. 联网搜题库 API 接入（v0.7.0，服务端功能；APK 0.6.0 无需重装）

### 15.1 选型：博查（Bocha AI 搜索）为默认，另支持 Tavily / Serper / SearXNG
- **为什么选博查**：面向 AI/LLM 的中文搜索 API（DeepSeek 官方联网搜索供应方），中文题库/教育站（菁优网、组卷网、百度教育等）覆盖与摘要质量好；返回按网页结构化结果 + 长摘要 `summary`，适合直接喂给解析模型；国内直连（本机实测 `api.bochaai.com` 可达，无 Key 返回 401）。
- 注册：打开 https://open.bochaai.com 领取 API Key（有免费额度）→ 在 `.env` 增加一行 `SEARCH_API_KEY=sk-...` → 重启 API 即启用（`SEARCH_PROVIDER` 默认 `auto`，有 Key 自动选用博查）。
- 其他可选 Provider（`SEARCH_PROVIDER` 显式指定）：`tavily`（Tavily Search，含 answer 摘要）、`serper`（Google SERP，`gl=cn`）、`searxng`（自建/内部实例，需 `SEARCH_BASE_URL`，免 Key、质量取决于上游）。`off` 关闭。

### 15.2 配置项（`.env`）
| 变量 | 默认 | 说明 |
|---|---|---|
| `SEARCH_PROVIDER` | `auto` | `auto`（有 `SEARCH_API_KEY` 用 bocha）/ `bocha` / `tavily` / `serper` / `searxng` / `off` |
| `SEARCH_API_KEY` | 空 | 搜索 API Key（博查/Tavily/Serper）；只存在服务端，绝不返回客户端或写日志 |
| `SEARCH_BASE_URL` | 空 | 可选：代理/自建地址（博查缺省 `https://api.bochaai.com`；searxng 必填） |
| `SEARCH_TOP_K` | `5` | 每次搜题取前 N 条结果（1~10） |
| `SEARCH_TIMEOUT_MS` | `8000` | 搜索超时（毫秒） |
| `SEARCH_IN_ANSWER` | `true` | 生成答案解析时是否自动联网搜题 |

### 15.3 接入解析流程（`AnswerAiService`）
1. **生成搜索词**（`modules/search/query.ts#buildQuestionSearchQuery`）：优先题干（去掉开头题号/序号），题干为空时用选项文本兜底；截取前 90 字并追加「答案 解析」偏向命中题库解析页；完全无文字（纯图片且未留 OCR 草稿）时跳过联网。
2. **搜索**（`SearchService`）：调用 Provider（topK=5、超时 8s）；相同查询 30 分钟内存缓存，不重复消耗额度。
3. **注入 prompt**：`buildAnswerUserPrompt` 追加【联网搜题参考】块（标题/站点/每条 ≤260 字摘要），system prompt 要求模型「先核对是否同题：题干/选项/图形一致才参考其答案并独立复核；相似题或不可靠来源必须忽略，严禁照抄」；题目图片仍作为最终依据。
4. **失败降级**：搜索超时/Key 无效/额度用尽只写 warning（「联网搜题暂不可用（已改用模型自身知识解答）」），不影响解析主流程；AI 为 mock 时不发起搜索；单次请求可传 `search:false` 关闭。
5. **可观测**：`ai_answer` devlog 增加 `search`（provider/query/resultCount/durationMs/cached/results 前 5 条标题+URL）；搜索接口调用写 `web_search` 日志。

### 15.4 路由（需登录）
- `GET /api/v1/search/status` → `{ configured, provider, topK, timeoutMs, inAnswer }`
- `POST /api/v1/search` `{ query, count? }` → `{ provider, query, results: [{ title, url, snippet, siteName, publishedAt }], summary, durationMs, cached }`（未配置时 400 并提示如何配置）
- 排查示例（本机）：`curl -X POST http://127.0.0.1:3000/api/v1/search -H "Authorization: Bearer <token>" -H "Content-Type: application/json" -d '{"query":"为测定空气中氧气的含量 答案 解析","count":5}'`

### 15.5 测试
- 新增 `apps/api/src/__tests__/search.test.ts` 11 个用例：博查请求/鉴权/参数/解析与错误处理、SearXNG 解析、Provider 解析与缺 Key 报错、搜题关键词清洗、SearchService 缓存与次数限制、解析服务注入参考/搜索失败降级/mock 不搜索、`/search` 路由（未配置 400、未登录 401、已配置返回结果）与答案解析自动联网联动。
- `apps/api/vitest.config.ts` 将单测超时放宽到 20s（本机并行跑 bcrypt/图片处理时默认 5s 偶发抖动）。
