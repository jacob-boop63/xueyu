# 学屿（XueYu）验收清单

> 版本：0.1.0 · 阶段 8 产出 · 逐条对应《八、验收标准》。
> 图例：✅ 已通过（有可复现证据）｜⚠️ 部分通过（有前提/限制，说明见备注）｜⛔ 未验证（环境限制）

## 验收结果总览（12 项）

| # | 验收标准 | 结果 | 证据 / 备注 |
|---|---|---|---|
| 1 | 从零项目可安装依赖、启动后端、启动移动端 | ✅（依赖/后端已验证；移动端 Metro 另见备注） | `npm install` 成功；`npm run dev:api`（tsx）与 `node apps/api/dist/server.js` 均可启动并 `curl /health`；移动端 `npx tsc --noEmit` 0 错误、`expo config` 可解析、`npx expo prebuild --platform android` 成功生成原生工程（本机无 Android SDK，未跑 Gradle） |
| 2 | docker-compose 可启动后端、PostgreSQL、MinIO，`/health` 可访问 | ⚠️ 未本机验证 | 本机无 Docker（不可安装）；已提供 `docker-compose.yml`（api/postgres/minio/minio-init）、`apps/api/Dockerfile`、健康检查与启动迁移命令；需在有 Docker 的环境执行 `docker compose up -d --build` 验证。原计划「快速部署」的 compose 与迁移 SQL 已按 Prisma 生成结果逐语句核对一致 |
| 3 | 可注册登录，数据云端保存并同步 | ✅ | 邮箱/手机号注册 + 登录 + `/me`；JWT（sub-only）；`/sync/pull`（since 增量）与 `/sync/push`（LWW）；测试：`app.test.ts` 7 个认证用例 + `collections.test.ts` 同步用例 |
| 4 | 可拍照/选图上传，显示进度和失败重试 | ✅（后端）/ ⚠️（真机） | 后端：预签名 + multipart 直传 + confirm + 魔数校验 + 大小限制 + 越权 404（测试覆盖）；移动端：ImagePicker 拍照/多选、压缩、XHR 上传进度、失败重试、AsyncStorage 待上传队列（重启恢复）。真机拍摄未验证 |
| 5 | 可 OCR 并自动生成候选框和题号，支持人工校正 | ✅ | `POST /ocr/recognize`：真实 DeepSeek 视觉识别（E2E 实测 900×620 题目图：9 个文本块、3 道题、`1/2/(3)` 题号、坐标正确、约 1.2s）；题号检测 shared 单测 24 个；未配置 Provider 时回退 Mock 并界面标注「模拟结果」；移动端框选校正页支持拖拽/缩放/新增/删除/合并/题号编辑 |
| 6 | 可编辑题干并保存错题，支持多题合并和去重提示 | ✅ | `QuestionConfirmScreen` 结构化编辑（题号/题干/选项/科目/题型/知识点/错因/标签/掌握状态）；保存前 0.82 相似度去重 → 409 `DUPLICATE_QUESTION` → 弹窗「合并到它 / 跳过 / 仍然保存为新题」；合并接口；测试：`collections.test.ts` 8 个 |
| 7 | 可调用 AI 生成结构化答案解析；Mock 模式可走通 | ✅ | DeepSeek 真实调用 E2E 通过（`mode=real`，JSON 五字段 schema，约 0.9–1.3s）；无 Key 时 Mock + 明确「模拟结果」；Zod 校验、重试 1 次、降级标注；`ai.test.ts` 12 个 |
| 8 | 可用自然语言指令调节文档，预览确认后生效，可撤销 | ✅ | 作用域 整份/某题/某段；真实 DeepSeek E2E：把解析改简洁（diff）、标题改名（diff）、去掉答案（diff）、统一题号（已规范时 0 diff 提示）；「按知识点分组」走本地规则（重排块顺序）；propose 不改数据，确认后 apply 才写回；undo/redo 记录；`documents.test.ts` 18 个 |
| 9 | 可导出 .docx 并分享/保存 | ✅（后端）/ ⚠️（真机分享） | 四种模板生成真实 zip/docx，测试解压 `word/document.xml` 断言内容；`ExportJob` 记录 + 私有 S3 + 5 分钟预签名下载 + 越权 404；移动端导出预览/模板/选项/下载/系统分享面板/导出记录。expo-sharing 真机面板未验证 |
| 10 | README 包含本地运行、部署、环境变量、OCR/AI 配置、Mock 模式、已知限制 | ✅ | 见 `README.md`：快速开始、Docker、生产部署（云服务器 + Caddy）、环境变量表、多 Provider（DeepSeek/Qwen-OCR/GLM-4V/…）、Mock 模式、已知限制、ADR |
| 11 | 关键流程有 loading、错误处理、重试；禁止用假数据冒充真实结果 | ✅ | 每个页面有 loading / ErrorBanner+重试；统一错误格式（`code/message/details/requestId`）；Mock 结果在响应 `mode=mock` + UI 黄条「模拟结果」双标注；AI/OCR 失败降级 Mock 时写入 `warnings`；安全测试 `security.test.ts` 7 个 |
| 12 | 不破坏模块化扩展能力，错题集作为第一个学习模块接入 | ✅ | 后端 `modules/index.ts` 注册表（auth/files/ocr/collections/ai/documents/export + health）；移动端 `moduleRegistry.ts` + `SCREEN_COMPONENTS`；`packages/shared` 提供类型/Zod/纯函数；新模块 = 加目录 + 注册一行 |

## 自动化测试统计（本机已运行）

| 包 | 测试文件 | 用例数 | 结果 |
|---|---|---|---|
| `packages/shared` | 6（题号检测 24 / 合并 10 / 密码与 schema 4 / 裁剪框 5 / 相似度 10 / 图像适配 9） | 63 | ✅ 全部通过 |
| `apps/api` | 10（基础 22 / OCR 13 / 错题集 8 / AI 16 / 文档 18 / 导出 10 / 安全 7 / LITE 2 / 扫描 7 / 调试日志 2） | 107 | ✅ 全部通过 |
| **合计** | | **170** | ✅ |

> 注：上表为 v0.5.0 时点数字（v0.3.0 时 shared 50 + api 101 = 151；v0.4.0 为 164；v0.5.0 新增切题噪声/标题/跨页 4 个 + 调试日志 2 个）。

另外已运行的端到端冒烟（真实 `buildApp` + 真实 DeepSeek + 内存存储，不打印密钥与题干）：
注册登录 → 上传图片 → OCR（真实视觉，9 blocks / 3 题 / 1.2s）→ 保存题目 → 去重 409 → AI 答案解析（真实，1.3s）→ 采纳 → 文档调节 propose/apply/undo/redo（真实）→ Word 导出（含原图）→ 同步 pull：**全部 PASS**。

## 已知限制与未验证项（如实说明）

1. **Docker / PostgreSQL 未本机验证**（本机无 Docker，不可自行安装）。compose 文件、Dockerfile、迁移 SQL（与 Prisma schema 逐语句比对一致）已就绪；在带 Docker 的环境执行 `docker compose up -d --build` 即可验证。
2. **Android/iOS 安装包未在本机构建**：本机无 Android SDK、无 Java、未登录 Expo 账户；已提供两条构建路径：
   - GitHub Actions 工作流 `.github/workflows/build-android.yml`（push 后自动 `expo prebuild` + `gradlew assembleRelease` 产出 APK）；
   - EAS Build：`apps/mobile/eas.json` + `npx eas-cli build -p android --profile preview`（需 `eas login`）。
   - 本机已用 `npx expo prebuild --platform android` 验证原生工程可生成（SDK 58，minSdk 默认）。
3. **真机交互未验证**：相机/相册权限、拖拽手势、系统分享面板、通知栏等需真机实测。
4. **OCR 精度**：仅验证了字体清晰的合成题目图；真实拍照（倾斜、手写、复杂公式）精度有限，依赖框选校正页人工校正。
5. **公式**：导出与题干均为纯文本（x²、√ 等 Unicode），不做 LaTeX/OMML 排版。
6. **短信验证码 / 第三方登录**：未接入（预留扩展点）。
7. **Prisma 存储实现**（`store.prisma.ts`）仅通过类型检查，未连真实数据库执行；内存实现覆盖了同等业务逻辑的测试。
8. **安全**：开发密钥（`sk-...`）出现在对话与本地 `.env` 中，请轮换；`.env` 已被 gitignore，仓库内无密钥。
