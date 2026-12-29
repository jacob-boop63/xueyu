# 学屿 · 阶段 0 架构方案（已确认）

> 文档状态：**已确认（2026-12-29）**，已进入阶段 1。
> 产品名：**学屿**（原「学习助手」，app 名/包名以确认结果为准）。
> 本文件为方案设计，确认决议见文末「§12 已确认决策记录（ADR）」，业务代码从阶段 1 开始写入。

---

## 1. 项目定位与 MVP 边界

- 产品名：**学习助手**（Learning Assistant）
- 首个学习模块：**错题集**（mistakes）
- 架构目标：模块化单体（Modular Monolith）+ 移动端 Feature 目录，错题集是第一个注册的「学习模块」，后续背单词 / 学习计划 / 笔记 / 考试复习按同一注册接口接入，**不提前堆空页面**。
- 形态：移动端优先（Android/iOS，Expo 托管构建），联网可用，**在线优先 + 本地缓存 + 弱网重试**（不是纯本地演示）。

### MVP 之外（明确不做，仅留扩展点）
- 第三方登录（Apple/Google/微信）——只预留 `AuthProvider` 接口与 `provider` 字段。
- 短信验证码登录——MVP 只做「手机号 + 密码」，手机号暂不做短信验证（见 §9 默认决策 D4）。
- 真正的「100% 自动去手写」——**不承诺**。MVP 为「印刷体 OCR + 人工擦除/裁剪 + AI 整理题干」。
- 订阅/计费、推送、深层家长端/教师端。

---

## 2. 总体架构

```
 ┌────────────────────────┐        HTTPS (API_BASE_URL)        ┌─────────────────────────────┐
 │  apps/mobile (Expo RN) │ ─────────────────────────────────▶ │  apps/api (Node + Fastify)  │
 │  feature: auth         │   /api/v1/*  (Bearer JWT)          │  /api/v1  /health  /ready   │
 │  feature: mistakes     │ ◀───────────────────────────────── │  modules/: auth, files,      │
 │  feature: (未来扩展)   │        JSON / 错误统一格式          │    ocr, questions, ai,       │
 │  shared: api client    │                                     │    documents, export, sync  │
 │  store: 本地缓存/队列  │                                     └──────┬───────┬───────┬──────┘
 └────────────────────────┘                                            │       │       │
                                                              Prisma  │  S3  │  Adapter  │
                                                              ┌───────▼─┐ ┌───▼───┐ ┌───▼───────────┐
                                                              │Postgres │ │ MinIO │ │ OCR/AI 外部   │
                                                              │ (docker)│ │  (S3) │ │ Provider/Mock │
                                                              └─────────┘ └───────┘ └───────────────┘
```

**为什么 Fastify 而不是 NestJS**：启动快、内存小（单机 2C4G 容器可同时跑 api+pg+minio）、TypeScript 类型推导好、插件式注册天然契合「模块注册表」；NestJS 的装饰器/依赖注入在 MVP 体量下是额外样板。Fastify 5 + 自建轻量模块容器（`app.register(module)`）即可满足可扩展性。

**模块注册机制（核心扩展点）**
- 后端：`src/modules/index.ts` 导出 `registerModules(app)`，每个模块导出一个 Fastify 插件 + `name` + `prefix`。`features` 表（可选）或静态清单声明启用模块；新增模块 = 新增 `src/modules/<name>/*` 并在注册表加一行。
- 移动端：`src/app/navigation/moduleRegistry.ts` 声明 `LearningModule { id, title, icon, screens, entry }`；`MistakesModule` 首个接入，后续模块只追加注册项，不改导航骨架。
- 共享包：`packages/shared` 的 `schemas/` 按模块分文件，类型与 Zod 校验同时导出，前后端共用。

---

## 3. Monorepo 目录结构

采用 **npm workspaces + TypeScript project references**（本机已有 npm 10，零额外安装；pnpm 也可，但需先装，见 §9 D1）。

```
learning-assistant/
├─ package.json                 # workspaces + 根脚本 (dev/build/test/lint/typecheck)
├─ tsconfig.base.json           # 严格模式基础配置
├─ .gitignore / .editorconfig / .env.example
├─ docker-compose.yml           # api + postgres + minio (+ minio-init)
├─ README.md                    # 部署/运行/环境变量/Mock 模式/限制/ADR
├─ docs/phase-0-architecture.md # 本文档
├─ packages/shared/
│  ├─ package.json  tsconfig.json
│  └─ src/
│     ├─ index.ts
│     ├─ types/enums.ts            # Subject, QuestionType, MasteryStatus, BlockType...
│     ├─ types/question.ts         # Question / CropBox / OcrBlock / OcrResult ...
│     ├─ types/collection.ts  types/ai.ts  types/export.ts
│     ├─ schemas/                  # Zod：auth / file / ocr / question / collection / ai / document / export
│     ├─ question-number/detector.ts   # 题号检测算法（纯函数，可单测，多格式）
│     ├─ question-number/__tests__/detector.test.ts
│     └─ similarity.ts             # 题干归一化 + 相似度（去重/合并提示用）
├─ apps/api/
│  ├─ Dockerfile  package.json  tsconfig.json  vitest.config.ts
│  ├─ prisma/schema.prisma  prisma/migrations/
│  ├─ src/
│  │  ├─ server.ts  app.ts         # 入口 / 装配
│  │  ├─ config/env.ts             # zod 校验环境变量，启动即失败
│  │  ├─ plugins/                  # prisma, jwt, error, logging, rate-limit, cors, swagger
│  │  ├─ modules/
│  │  │  ├─ index.ts               # registerModules(app)
│  │  │  ├─ auth/                  # register / login / me / refresh
│  │  │  ├─ files/                 # 上传、预签名、删除
│  │  │  ├─ ocr/                   # OCR + 题号检测 + 候选裁剪框
│  │  │  ├─ questions/             # 题目 CRUD、去重合并、错题集
│  │  │  ├─ documents/             # DocumentBlock、版本、undo/redo、指令式调节
│  │  │  ├─ ai/                    # 答案解析生成、结构化输出、缓存
│  │  │  └─ export/                # Word 导出任务
│  │  ├─ adapters/
│  │  │  ├─ ocr/{types,mock,provider}.ts
│  │  │  ├─ ai/{types,mock,provider}.ts
│  │  │  ├─ storage/{types,s3}.ts
│  │  │  └─ export/{types,docx}.ts
│  │  ├─ lib/                      # 错误类、统一响应、logger 脱敏
│  │  └─ __tests__/
├─ apps/mobile/
│  ├─ app.config.ts  package.json  tsconfig.json  babel.config.js  metro.config.js
│  ├─ app.json  eas.json  .env.example
│  └─ src/
│     ├─ App.tsx  app/navigation/ (RootNavigator, moduleRegistry.ts)
│     ├─ app/providers/ (QueryProvider, AuthProvider, ToastProvider)
│     ├─ shared/{api,components,hooks,storage,sync}/
│     ├─ features/auth/{screens,api,state}/
│     └─ features/mistakes/{screens,api,state,components}/
│        ├─ CaptureScreen        # 拍照/相册多选、压缩、上传进度、重试、待上传队列
│        ├─ CropCorrectionScreen # 自动候选框 + 拖拽/缩放/新增/删除/合并/改题号
│        ├─ QuestionConfirmScreen# 题干/选项/科目/题型编辑、去手写擦除、确认保存
│        ├─ CollectionListScreen # 错题集列表、分组/排序/标签/去重提示
│        ├─ QuestionDetailScreen # AI 答案解析、采纳/编辑/重新生成
│        ├─ DocumentEditScreen   # 指令式调节 + diff 预览 + 撤销/重做
│        └─ ExportPreviewScreen  # 模板/选项预览 + 导出 + 分享/保存
```

---

## 4. 依赖清单（选定版本线）

| 层 | 依赖 | 版本线 | 说明 |
|---|---|---|---|
| 通用 | TypeScript | 5.x 严格基线（看 npm 是否仍有 5.x 兼容线；不行则锁 TS 6/7，见 §9 D5） | 全仓统一 |
| 通用 | zod | 4.x | 前后端同一套校验 |
| 后端 | fastify | 5.x | HTTP 框架 |
| 后端 | @fastify/jwt / cors / multipart / rate-limit / swagger | 对应 fastify 5 版本 | JWT、CORS、上传、限流、OpenAPI |
| 后端 | @prisma/client + prisma | 6.19.x（固定 6，不追 8，见 §9 D6） | ORM + 迁移 |
| 后端 | @aws-sdk/client-s3 + s3-request-presigner | 3.x | 兼容 MinIO / 云 OSS(S3 协议) |
| 后端 | bcryptjs | 3.x | 密码哈希（纯 JS，免原生编译） |
| 后端 | docx | 9.x | 生成 .docx |
| 后端 | fast-xml-parser | 5.x | MathML → 纯文本（答案结构，见 §9 D7） |
| 后端 | tesseract.js (内置 chi_sim+eng) | 7.x | **离线 OCR 兜底**，仅作备选 Provider，体积较大（见 §9 Q1） |
| 后端 | tsx / pino / pino-pretty / dotenv | 最新 | 开发运行、日志 |
| 测试 | vitest | 5.x | shared 题号检测 + api 单测 |
| 移动 | expo | 58.1.5（SDK 58 最新） | 托管工作流 |
| 移动 | react-native | Expo 配套版本（`npx expo install` 自动对齐） | iOS/Android |
| 移动 | expo-image-picker / image-manipulator / file-system / sharing / secure-store | SDK 58 配套版本 | 拍照/选图/压缩/保存/分享/安全存储 |
| 移动 | @react-navigation/native + native-stack | 7.x | 导航 |
| 移动 | @tanstack/react-query | 5.x | 请求缓存/重试 |
| 移动 | @react-native-async-storage/async-storage | 2.x/3.x（按 SDK 提示） | 本地缓存/待上传队列 |
| 移动 | react-native-svg + gesture-handler + reanimated + screens | 按 `expo install` 对齐 | 裁剪框叠加与手势（框选校正页） |
| 移动 | expo-notifications | 可选 | 推送扩展预留，MVP 可不接 |

> 版本策略：**所有移动端原生依赖用 `npx expo install`**，不手填版本，避免 SDK 不匹配；后端全部锁定 minor（`~`），并提交 `package-lock.json`。阶段 1 时统一执行一次 `npm install` 验证。

---

## 5. 数据模型（Prisma 草案，字段可扩展，**未生成迁移**）

```prisma
enum AuthProvider      { LOCAL }
enum FileOwnerType     { USER QUESTION EXPORT }
enum QuestionStatus    { PENDING CONFIRMED NEEDS_REVIEW }
enum MasteryStatus     { UNKNOWN NEW WRONG MASTERED }
enum BlockType         { TITLE STEM OPTIONS ANSWER ANALYSIS KNOWLEDGE_POINTS ERROR_REASON TAGS IMAGE }
enum AiTaskType        { ANSWER_ANALYSIS DOC_EDIT }
enum ExportTemplate    { FULL (题目+答案+解析) STEM_ONLY (仅题目) Q_AND_ANALYSIS (题目+解析) BY_KNOWLEDGE (按知识点分组) }
enum ExportStatus      { PENDING PROCESSING SUCCEEDED FAILED }

model User {
  id           String   @id @default(cuid())
  email        String?  @unique
  phone        String?  @unique
  passwordHash String
  displayName  String   @default("")
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
  collections  Collection[]
  questions    Question[]
  files        FileAsset[]
  aiLogs       AiEditLog[]
  exportJobs   ExportJob[]
}

model Collection {
  id        String   @id @default(cuid())
  userId    String
  title     String
  subject   String?          // 学科；分组/排序用
  sortOrder Json     @default("[]")
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  version   Int      @default(1)   // 文档版本号（每次 AI 应用/人工保存递增）
  questions Question[]
  blocks    DocumentBlock[]         // 文档结构块（在线 AI 调节作用域）
  edits     AiEditLog[]
  exports   ExportJob[]
}

model Question {
  id            String   @id @default(cuid())
  collectionId  String
  userId        String
  sourceImageId String?            // → FileAsset（可选保留原图）
  cropBox       Json?              // { x, y, width, height } 归一化 0~1
  questionNumber String  @default("")
  stem          String   @default("")
  options       Json     @default("[]")      // string[] | {label,text}[]
  subject       String?
  questionType  String?                      // single_choice / fill_blank / ...
  answer        String?
  analysis      String?
  knowledgePoints Json   @default("[]")
  errorReason   String?
  tags          Json     @default("[]")
  rawOcrText    String?
  status        QuestionStatus @default(PENDING)
  masteryStatus MasteryStatus  @default(UNKNOWN)
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt
  collection    Collection @relation(fields: [collectionId], references: [id], onDelete: Cascade)
  sourceImage   FileAsset? @relation(fields: [sourceImageId], references: [id])
  blocks        DocumentBlock[]
}

model DocumentBlock {
  id         String    @id @default(cuid())
  collectionId String
  questionId String?
  type       BlockType
  content    String
  order      Int
  format     Json      @default("{}")   // 格式/样式
  updatedAt  DateTime  @updatedAt
}

model AiEditLog {          // 指令式文档调节日志 + 版本
  id            String   @id @default(cuid())
  collectionId  String
  userId        String
  scope         String              // "collection" | "question:<id>" | "block:<id>"
  instruction   String
  before        Json                // 变更前快照
  after         Json                // 变更后快照
  diff          Json                // 结构化 diff（客户端渲染）
  applied       Boolean  @default(false)   // 用户确认后为 true
  undone        Boolean  @default(false)
  createdAt     DateTime @default(now())
  baseVersion   Int                 // 对应 Collection.version
}

model ExportJob {
  id          String   @id @default(cuid())
  collectionId String
  userId      String
  template    ExportTemplate
  options     Json     @default("{}")   // includeAnswer, includeOriginalImage ...
  status      ExportStatus @default(PENDING)
  errorMessage String?
  fileId      String?
  createdAt   DateTime @default(now())
  completedAt DateTime?
}

model FileAsset {
  id         String   @id @default(cuid())
  userId     String
  key        String   @unique        // S3 key
  bucket     String
  url        String?                 // 预签名/访问地址（按需生成）
  mimeType   String
  size       Int
  width      Int?
  height     Int?
  ownerType  FileOwnerType @default(QUESTION)
  checksum   String?
  createdAt  DateTime @default(now())
}
```

说明：
- `Collection.version` 与 `AiEditLog.baseVersion` 配合实现 **撤销/重做**：应用时写入 before/after 与版本号；撤销 = 以 `baseVersion` 为基线生成一条 `applied=false, undone=true` 的恢复记录（**不物理覆盖历史**）。
- 去重/合并：`packages/shared/similarity.ts` 做「归一化 + 编辑距离/Token 相似度」；入库**不建唯一约束**（题干可能相似但不同），保存时返回 `duplicates[]` 让用户选「合并 / 跳过 / 仍保存」。
- 图片：上传落 S3（私有 bucket），DB 只存 key；读取时后端签短时 URL。`cropBox` 用归一化坐标，与图片实际像素解耦。

---

## 6. API 设计（前缀 `/api/v1`，统一错误格式）

```
GET  /health                     → { status, version, uptime, checks: { db, storage } }  (无鉴权，供探活)
GET  /ready                      → 就绪探针（DB/Storage 均可用才 200）

POST /api/v1/auth/register       { email? , phone?, password, displayName? } → { token, user }
POST /api/v1/auth/login          { account, password } → { token, user }
GET  /api/v1/auth/me             → user

POST /api/v1/files/presign       { mimeType, size, ownerType } → { uploadUrl, method:'PUT', headers, fileId, key }   // 直传 S3
POST /api/v1/files/direct        multipart（≤ 10MB/张，jpg/png/webp）→ FileAsset                    // 备选直传
GET  /api/v1/files/:id/url       → { url, expiresIn }
DELETE /api/v1/files/:id

POST /api/v1/ocr/recognize       { fileId } → { fileId, imageWidth, imageHeight, blocks:[{text,bbox,confidence}], rawText, detectedQuestions:[{questionNumber, bbox, confidence}], mode:"mock"|"real" }
                                  # 后端文件：OCR Adapter → 文本块(带坐标) → shared 题号检测 → 候选裁剪框
POST /api/v1/ocr/detect-questions { blocks:[...] } → 仅做检测（供移动端本地重算/调试）

POST /api/v1/collections                            { title, subject? }
GET  /api/v1/collections                            → 列表（含 questionCount / 同步游标）
GET  /api/v1/collections/:id                        → 详情（含 blocks、questions 摘要）
PATCH/DELETE /api/v1/collections/:id

POST /api/v1/collections/:id/questions              { ...question, confirm:true } → { question, duplicates:[...] }
   # 仅在“确认”后落库；duplicates 非空时由客户端询问合并/跳过
GET/PATCH/DELETE /api/v1/questions/:id
POST /api/v1/questions/:id/merge                    { sourceQuestionId }  # 合并重复题
POST /api/v1/questions/:id/ai/answer-analysis       { regenerate?:boolean } → 结构化 JSON + mode
POST /api/v1/questions/:id/ai/answer-analysis/apply { content }            # 采纳（可先人工编辑）
POST /api/v1/questions/:id/ai/answer-analysis/discard

POST /api/v1/collections/:id/ai-edit/propose        { scope, instruction } → { logId, diff, preview }
POST /api/v1/collections/:id/ai-edit/apply          { logId } → 新版本
POST /api/v1/collections/:id/versions/:logId/undo   → 恢复 before
POST /api/v1/collections/:id/versions/:logId/redo

POST /api/v1/collections/:id/exports                { template, options } → ExportJob（同步生成，返回下载链接）
GET  /api/v1/exports/:id  /  GET /api/v1/exports/:id/download → .docx 文件流或签名链接
```

**统一错误格式**
```json
{ "error": { "code": "VALIDATION_ERROR", "message": "题干不能为空", "details": [...], "requestId": "req_..." } }
```
**日志脱敏**：pino redact 掉 `authorization / password / apiKey / *.token / *.secret`；只记 fileId/尺寸等元数据，不打图片内容与 key 明文。

**AI/OCR 关键策略**
- Adapter 接口：`OcrAdapter.recognize({fileUrl|buffer, language}) → OcrBlock[]`；`AiAdapter.generateJson<T>(prompt, schema)`。
- 结构化 JSON：`response_format: json_schema` + Zod 校验；失败重试 ≤ 2 次；仍失败则降级为「提示 + 原文」并在结果标 `mode`。
- **Mock 模式**：无 `AI_API_KEY` / `OCR_PROVIDER=mock` 时自动启用，返回带 `"_mock": true` 且界面明确显示「模拟结果」标签；**绝不冒充真实结果**。
- 缓存：答案解析按 `(questionId, stem+options hash, promptVersion)` 缓存到 `AiEditLog`/独立 cache 字段（MVP 存 `Question.analysis` 上次生成结果 + `generatedAt`）。

---

## 7. 错题集用户流程（关键链路）

```
注册/登录 ─▶ 拍照/相册多选（压缩→本地待上传队列→上传进度/重试）
      ─▶ OCR 与题号检测（返回 blocks+坐标+候选框）
      ─▶ 框选校正页（拖拽/缩放/新增/删除/合并/改题号）
      ─▶ 题干编辑确认页（去手写擦除/裁剪、结构化字段、可编辑）
      ─▶ 保存错题（确认后）→ 去重提示（合并/跳过）
      ─▶ 错题集合并（多照片多题并入同一集合）
      ─▶ AI 生成答案与解析（结构化、可重新生成/人工编辑/采纳/放弃）
      ─▶ AI 指令调节（作用范围：整集/某题/某段落；diff 预览→确认→应用；撤销/重做）
      ─▶ 导出 Word（模板+选项预览）→ 下载链接 → 移动端分享/保存
      ─▶ 云端同步（本地缓存 + 登录后同步）
```

---

## 8. 部署方案

**本地开发**：`docker compose up -d postgres minio minio-init` + `npm run dev --workspace apps/api` + `npm run dev --workspace apps/mobile`（Expo）。MinIO console 建 bucket `learning-assistant`，环境变量指向 `http://localhost:9000`。

**docker-compose 服务**
| 服务 | 镜像 | 端口 | 说明 |
|---|---|---|---|
| postgres | postgres:16-alpine | 5432 | `POSTGRES_DB=learning_assistant` |
| minio | minio/minio | 9000/9001 | 数据卷 `minio-data` |
| minio-init | minio/mc | - | 创建 bucket、设置策略 |
| api | 本地 Dockerfile（多阶段：deps → build → runtime） | 3000 | `api` 依赖 postgres/minio 健康后启动；内置 `prisma migrate deploy`（见 §9 D2） |

**生产部署（至少支持一种，推荐方案 A）**
- A（推荐）：**任意云服务器 + Docker Compose + Caddy/Nginx 反代 + HTTPS（Let's Encrypt）**。改 `.env` 的 `API_BASE_URL=https://api.example.com`、`S3_*` 指向云 OSS/S3 兼容端点即可，无代码改动。
- B（备选）：云容器平台（如阿里云/腾讯云容器服务或 Render/Fly/Koyeb），数据库用托管 PostgreSQL，存储用托管 OSS，`api` 只部署容器，`/health` 做探活。
- 移动端构建：EAS Build（`eas build --platform android/ios`），`API_BASE_URL` 通过 `app.config.ts` 注入 `EXPO_PUBLIC_API_BASE_URL`；**生产必须 https**，启动时校验。

**环境变量（`.env.example` 将提供并逐项注释）**
`NODE_ENV, PORT, API_BASE_URL, DATABASE_URL, JWT_SECRET, JWT_EXPIRES_IN, CORS_ORIGINS, S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY, S3_SECRET_KEY, S3_BUCKET, S3_FORCE_PATH_STYLE, S3_PUBLIC_BASE_URL(可选), OCR_PROVIDER(mock|tesseract|...), OCR_API_KEY, OCR_ENDPOINT, AI_PROVIDER(mock|openai|...), AI_API_KEY, AI_BASE_URL, AI_MODEL, UPLOAD_MAX_BYTES, EXPORT_BASE_URL, LOG_LEVEL`。

---

## 9. 需要你确认的关键决策（按优先级）

> 按你的规则，以下问题会影响架构/费用/隐私/验收，**阶段 0 结束前请你拍板**；每条都给了默认方案，不回复则按默认推进。

### Q1【OCR Provider 选型与隐私/费用】（最高优先级）
【背景】「自动框选+题号识别」依赖 OCR 返回**带坐标的文本块**；选谁决定是否把用户错题图片上传第三方、是否产生费用、能否跑通验收。
【选项】
- **A. 纯离线内置 tesseract.js（chi_sim+eng）**：零费用、图片不出服务器、可离线；缺点：中文数学/公式/手写识别弱，文本块坐标精度一般，需人工校正（符合「自动+人工」定位），镜像/首启需下载语言包（约几十 MB）。首推。
- **B. 国内云 OCR（百度/腾讯/阿里，按量计费）**：中文印刷体识别好、有坐标、有免费额度；缺点：图片上传第三方（需你同意隐私条款）、需你提供账号+密钥、可能产生费用，网络需可访问。
- **C. 仅 Mock**：零成本零依赖，可跑通全链路但**OCR 结果非真实**；只能演示不能验收「真实 OCR」。
【我的推荐】A 内部 Provider 作为默认真实实现；B 以 Adapter 形式保留，等你给密钥再切（一套接口两套实现，切换只改环境变量）。
【默认方案】A（tesseract.js 离线真实 OCR）+ Mock 兜底可切换；第三方 OCR 仅留 Adapter 接口不调用。
【影响范围】`apps/api/src/adapters/ocr/*`、docker 镜像体积、`OCR_PROVIDER` 环境变量、验收项 5。

### Q2【AI Provider 选型与是否允许上传题目内容】
【背景】AI 生成答案解析 + 指令式文档调节，需要 LLM；用户题干/OCR 文本会发往所选 Provider。
【选项】
- **A. OpenAI 兼容接口（DeepSeek / 通义千问 等国内可直连）**：国内网络可达、中文好、按 token 计费低；需你提供 key + base_url + model。
- **B. OpenAI 官方**：结构化 JSON 最稳，但国内访问需网络条件与费用。
- **C. 本期仅 Mock**：零密钥跑通全流程并明确标注「模拟结果」；真实 Provider 留 Adapter 待你后续给 key。
【我的推荐】先 C 跑通验收（界面明确「模拟结果」），Adapter 按 OpenAI 兼容协议写好，你给 key 即切 A。
【默认方案】`AI_PROVIDER=mock` 默认；真实实现按 OpenAI 兼容 `chat/completions` + `json_schema`。
【影响范围】`adapters/ai/*`、`AI_*` 环境变量、验收项 7/8、README「真实 AI 配置」。

### Q3【部署平台与包名/应用名】
【背景】影响 Dockerfile、HTTPS 反代、移动端构建配置和商店信息。
【选项】
- **A. 云服务器 + Docker Compose + Caddy 自动 HTTPS**（推荐，文档给完整步骤）；包名先占位 `com.example.learningassistant`、应用名「学习助手」。
- **B. 云容器平台/Serverless 托管**（需平台账号，后续你补充）。
【默认方案】A；app 名称「学习助手」，bundleId/包名 `com.example.learningassistant`（你给正式域名/包名后替换）。
【影响范围】`docker-compose.yml`、`apps/api/Dockerfile`、`apps/mobile/app.config.ts`、README 部署章节。

### Q4【手机号认证方式】
【背景】要求邮箱/手机号注册登录，但真实短信验证码需要短信服务商账号与费用。
【选项】
- **A. 手机号+密码（无短信验证）**：零费用，MVP 可用；缺点：不验证手机号真实归属。
- **B. 手机号+短信验证码**：需短信服务商（阿里云/腾讯云短信，需签名+模板+密钥，可能有费用），需你提供账号。
【默认方案】A；`AuthProvider` 预留短信/第三方登录扩展。
【影响范围】`modules/auth/*`、`users` 表已有 `phone` 字段。

### 若以上均走默认：我替你做的默认决策（可随时回滚）
| # | 默认决策 | 回滚方式 |
|---|---|---|
| D1 | 包管理用 **npm workspaces**（本机无 pnpm） | 装 pnpm 后改 `pnpm-workspace.yaml` |
| D2 | API 容器启动时执行 `prisma migrate deploy` | 改为独立迁移 Job/手动执行 |
| D3 | 移动端用 **Expo SDK 58 托管工作流 + EAS Build**，原生依赖由 `expo install` 对齐 | 可切 Bare/EAS 本地构建 |
| D4 | 手机号登录 = 手机号+密码，无短信 | 接入短信 Adapter 后增强 |
| D5 | TypeScript 版本以 npm 实际最新稳定兼容版为准（若 5.x 不可用则锁当前稳定版，全仓统一） | 改 `package.json` + 重新安装 |
| D6 | Prisma 固定 **6.19.x**（不追 v8，避免破坏性变更风险） | 后续单独评估升级 |
| D7 | 答案结构化用 JSON Schema + Zod 双重校验；数学公式文本以纯文本/MathML 转文本处理 | 后续接入 LaTeX 渲染 |
| D8 | 「去手写」= 印刷体 OCR + 人工擦除/裁剪 + AI 整理题干，不承诺全自动 | — |
| D9 | 图片走预签名直传 S3 + 后端 multipart 备选；私有 bucket + 短时签名 URL | 统一改 multipart |
| D10 | 导出为同步生成返回下载链接（若大任务再改异步队列） | 加过期清理 Job |

---

## 10. 风险与已知限制（提前说明）

1. **OCR 对数学公式/手写识别弱**：无论选哪个 Provider，题干含公式都需要人工校正；A 方案（离线）更明显。验收定位为「自动检测 + 人工校正」。
2. **去手写不承诺 100% 自动**：MVP 为印刷体 OCR + 人工擦除/裁剪；若要真自动去手写，需额外模型/服务（费用/隐私问题，不在本期）。
3. **AI 结构化输出**：真实 Provider 可能有概率返回不合 schema 的 JSON → 重试 + 降级提示；不保证每次成功。
4. **本机环境缺 Docker/PostgreSQL/pnpm**：`docker compose` 与真库迁移无法在本机直接验证；阶段 1 先做「可安装+可类型检查+可单测」，Docker/DB 验证需你本机装 Docker 或提供可用环境。**阶段 1 我会先用 SQLite 文件库/内存桩做本地冒烟，待你确认后再切 PostgreSQL 真迁移验证**——或请提前告知你是否要在本机装 Docker。
5. **第三方上传隐私**：选 A（离线 OCR）+ Mock AI 时用户图片/题干不出服务器；一旦切真实云 OCR/AI，会发往第三方，需你勾选同意并在 README 声明。
6. **公式与富文本导出**：docx 中公式将按文本/MathML 简化输出，复杂排版（OMML）不在 MVP。
7. **移动端真机验证**：Expo 托管构建需要 EAS/本地 Android SDK/iOS Xcode；本机无设备时只能做 Metro 启动 + 单元/组件测试级验证，真机拍摄/相册权限需你在设备上实测。
8. **大图片/弱网**：压缩到 ≤ 2MB 再传；待上传队列基于本地存储，App 被杀后需恢复（MVP 简化实现重试，复杂断点续传不在本期）。

---

## 11. 下一步（阶段 1 计划，待你确认后执行）

1. `git init`、`.gitignore`、`.editorconfig`、根 `package.json`、`tsconfig.base.json`。
2. 建 `packages/shared`（类型 + Zod + 题号检测 + 单测）、`apps/api` 骨架（Fastify 模块注册 + `/health` + 统一错误 + 环境变量校验）、`apps/mobile` 骨架（Expo + 导航注册表）。
3. `prisma/schema.prisma` + 首个迁移（`init`）+ 种子（可选）。
4. `docker-compose.yml`（postgres/minio/minio-init/api）+ `apps/api/Dockerfile` + `.env.example`。
5. `README.md` 骨架（运行/部署/环境变量/ADR 决策记录）。
6. 验证：`npm install`、`npm run typecheck`、`npm test`、`npm run dev` 启动 API 并访问 `/health`。

**请回复：Q1~Q4 的选择（或「全部按默认」），确认后我立即进入阶段 1。**

---

## 12. 已确认决策记录（ADR，2026-12-29）

| 编号 | 决策 | 用户确认结论 | 落地方式 |
|---|---|---|---|
| ADR-01 | 应用名称 | **学屿**（XueYu） | app 显示名 `学屿`；包名 `com.xueyu.app`（待你正式发布前可改） |
| ADR-02 | AI 模型 | 接入 **DeepSeek 大模型**，预留 **AI 多 Provider 配置位**：支持同时配置多组 `base_url + api_key + model`，按场景（答案解析 / 文档调节）选择不同模型；**Key 只存后端环境变量，不入库、不写进移动端、不进日志、不返回客户端** | `adapters/ai`：`deepseek`（OpenAI 兼容协议）+ `mock`；`config/ai-registry.ts` 读取多组 `AI_PROVIDER_*` 配置 |
| ADR-03 | OCR | 文字识别**发给第三方**（用户已同意）；**必须保证识别速度**，提供多个兼容选择，可填不同 API Key 调不同模型 | `adapters/ocr`：OpenAI 兼容视觉模型多 Provider（Qwen-OCR、GLM-4V、Doubao-Vision 等，按 `base_url/model/key` 配置）+ `mock`；超时/并发/重试可配 |
| ADR-04 | 部署 | 云服务器 + Docker Compose + Caddy 自动 HTTPS（默认） | docker-compose + Caddyfile + README |
| ADR-05 | 手机号认证 | 手机号 + 密码（无短信验证） | `modules/auth`，预留短信/第三方扩展点 |
| ADR-06 | 数据安全（DeepSeek / OCR 第三方） | 用户要求「保证数据安全」：Key 只在后端；日志脱敏；上传图片仅传输给所选 Provider；不落第三方长期存储；请求最小化（只传必要题干/图片）；可审计 | 见下「数据安全基线」 |

> 阶段 1 起每完成一个阶段，在本 ADR 表追加新决策，不覆盖历史。

### 数据安全基线（ADR-06 具体条款，阶段 2~5 落地并测试）
1. **密钥边界**：`AI_*_API_KEY`、`OCR_*_API_KEY`、`JWT_SECRET`、`S3_SECRET_KEY` 仅存在于后端进程环境变量（`.env` 不入库）；`.env.example` 只放占位符；响应体永不回显密钥（含脱敏后的前 4 位也不返回）。
2. **日志脱敏**：pino `redact` 覆盖 `authorization/cookie/password/*apiKey/*secret/*token`；业务日志只记 `fileId/userId/耗时/错误码`，不记图片 base64、不记题干原文、不记 OCR/AI 完整响应。
3. **传输**：生产 `API_BASE_URL` 必须 HTTPS（启动时校验，非 https 且 `NODE_ENV=production` 直接拒绝启动）；移动端生产构建强制 https。
4. **最小化发送**：发给第三方 OCR/AI 的内容仅限完成该次回答所必需的数据（单张图或该题题干/解析片段），不附带用户邮箱/手机号/displayName，不使用 `user_id` 传真实身份。
5. **不驻留第三方**：不启用 Provider 的文件存储/微调/数据留存选项；请求带 `store:false`（OpenAI 兼容）；不在日志/DB 保存第三方原始流式响应。
6. **审计**：AI/OCR 调用记录 `provider/model/耗时/是否成功/错误码` 到 `AiEditLog` 或独立表，不含内容明文（需排查时再按 ID 取用户自己的数据）。
7. **脱敏测试**：阶段 8 增加「日志不含密钥/题干」断言测试。

### ADR-07（阶段 4 追加）：题干去重阈值
- 用户确认：**阈值 0.82**（`STEM_SIMILARITY_THRESHOLD`，`packages/shared/src/similarity.ts`）。
- 判定规则：题干归一化（去空白/标点、全角转半角、保留数学符号 `= + * /`）后的 bigram Dice 系数 ≥ 0.82 → 疑似重复；
  题号相同且题干都很短（≤4 字）也提示（reason=number）。
- 命中时后端返回 `409 DUPLICATE_QUESTION` + `details.duplicates`，**不落库**；客户端弹「合并到它 / 跳过 / 仍然保存为新题」。
- 合并：保留目标题，目标缺失字段用来源补齐，标签/知识点取并集，来源题删除。
- 云端同步：`GET /api/v1/sync/pull?since=`（增量）+ `POST /api/v1/sync/push`（LWW，客户端 updatedAt 更晚才覆盖）。

### ADR-08（阶段 5 追加）：AI 答案解析任务
- Provider：OpenAI 兼容 `/chat/completions`（DeepSeek `deepseek-chat` 可直接用），多组 `AI_n_*`；`AI_TASK_ANSWER_PROVIDER` 指定答案解析用哪一组。`AI_PROVIDER=mock` 时强制模拟结果。
- 结构化输出：Zod 校验 `{answer, analysis, knowledgePoints, errorReason, solutionSteps}`；非法 JSON 重试 1 次；仍失败 → 降级为 Mock 并在 `warnings` 明确说明（界面顶部黄条「模拟结果」）。
- 缓存：以 `cacheKey = 模型::题号::题干::选项` 为键（内存哈希，采纳时写入）；`regenerate:true` 跳过缓存；题干/选项变化后自动失效。
- 采纳写回题目并记 `AiEditLog`（`taskType=ANSWER_ANALYSIS`，`applied=true`）；放弃只记日志（`applied=false`），不改题目。
- 数据最小化：发给模型的仅题干/选项/科目/题型/错因；不发送用户 id/邮箱/手机号；请求带 `store:false`。

### ADR-09（阶段 6 追加）：在线 AI 文档调节
- 文档模型：错题集 → `DocumentBlock[]`（`title` + 每题 7 个字段块 `q:<questionId>:<field>`）；文档快照整份存入 `DocumentBlock`（order=-1，format.kind=doc_snapshot），Prisma `DocumentBlock` 表已有 `collectionId/questionId/type/content/order/format` 字段，**无需新增迁移**。
- 作用域：`collection`（整份）/ `question:<id>`（某题）/ `block:<id>`（某段落）；LLM 返回的 edits 只允许作用域内的 blockId，域外一律忽略。
- 生成建议：有真实 AI（`AI_TASK_DOC_EDIT_PROVIDER`，缺省取第一个 Provider，可用 `AI_PROVIDER=mock` 强制模拟）→ 调 LLM 返回 `{summary, edits:[{blockId, content}]}`；失败/非 JSON/未配置 → 本地规则编辑器兜底（标题改名、统一题号、去答案、精简解析、按知识点分组），结果**明确标注 mode=mock + warnings**。
- **不无确认覆盖**：propose 只写 `AiEditLog(applied=false)` 并返回 diff；用户点「应用」后 apply 才写回题目字段 + 快照 + `version+1` + `applied=true`。
- 撤销/重做：`undo` 恢复 before 快照（`applied=false, undone=true`）；`redo` 重新应用 after 快照；已应用不能重复 apply（409）。
- 版本记录：`GET /collections/:id/doc/versions`（AiEditLog 投影：instruction/scope/applied/undone/baseVersion/createdAt/provider）。

### ADR-10（阶段 7 追加）：Word 导出
- 生成：`docx` 库（服务端）生成 `.docx`；模板 FULL / STEM_ONLY / Q_AND_ANALYSIS / BY_KNOWLEDGE；选项 includeAnswer / includeAnalysis / includeOriginalImage / includeKnowledgePoints / includeErrorReason / includeTags；文档含标题、生成时间、题号、题干、选项、答案、解析、知识点、错因、标签。
- 原图：`includeOriginalImage=true` 时按 `sourceImageId` 从对象存储取图并用 `ImageRun` 嵌入（图片读取失败不阻断导出）。
- 存储：导出文件写私有桶 `exports/<userId>/<jobId>.docx`；下载走 5 分钟预签名 URL，归属校验（越权 404）。
- 任务记录：`ExportJob`（PENDING→PROCESSING→SUCCEEDED/FAILED + errorMessage + fileId）。失败返回 502 `EXPORT_FAILED` 并带 job 信息；界面明确提示错误。
- 移动端：`ExportScreen` 模板/选项选择 + 导出前内容摘要预览 → 导出 → `expo-file-system` 下载 → 系统分享面板（保存到文件/发送）；历史记录可重新下载。

### ADR-11（阶段 8 追加）：离线同步、安全测试与打包策略
- 离线修改：移动端 `pendingQueue.ts` 入队（AsyncStorage），下拉刷新时先 `/sync/push` 再 `/sync/pull`；删除类变更不自动推送（避免离线误删）。
- 安全测试：`security.test.ts` 覆盖 日志脱敏（top-level + nested redact）、响应无密钥/base64、未知异常 500 无堆栈、越权 404、上传类型白名单、AI 适配器按模式构造。
- 打包：Expo 纯托管（不提交 android/ios 目录）；`expo prebuild` 由 CI/本地按需生成；GitHub Actions `build-android.yml` 产出 APK；另提供 `eas.json`。为纯托管构建移除未使用的 react-native-svg/gesture-handler/reanimated（框选覆盖层改用 RN View 实现）。
- 验收：`docs/acceptance.md` 逐条对应 12 项验收标准，标明已验证/未验证项。
