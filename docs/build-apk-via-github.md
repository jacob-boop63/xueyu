# 通过 GitHub Actions 生成 `xueyu-android.apk`（操作手册）

> 背景：本机没有 Android SDK / JDK，也没有 Expo 登录；GitHub 连接器当前只能读、**不能建仓库/推送**（返回 403 Resource not accessible by integration）。  
> 所以需要你手工做 3 步（约 5 分钟），之后每次推送都会自动出 APK。

## 第 1 步：在 GitHub 建一个仓库

打开 <https://github.com/new> ，填写：

- Repository name：`xueyu`
- Visibility：**Private**（私有）
- 不要勾选 "Add a README file" / .gitignore / license（保持空仓库）
- 点 **Create repository**

## 第 2 步：把本地代码推上去

**方式 A：命令行（推荐，本机已配好 git）**

在终端执行（把 `<你的GitHub用户名>` 换成实际值，例如 `jacob-boop63`）：

```bash
cd E:/WorkBuddy/2026-12-29-21-33-16
git remote add origin https://github.com/<你的GitHub用户名>/xueyu.git
git push -u origin main
```

- 第一次推送会要求 GitHub 登录/授权（或用 Personal Access Token 作为密码）。
- 推送后看输出，确认 `main` 分支已上去。

**方式 B：用我生成的 bundle 文件（不想折腾 git 时）**

我已在 `tmp/xueyu.bundle` 打好包（353KB，含全部提交历史）。在另一台机器或同一个仓库里：

```bash
git clone E:/WorkBuddy/2026-12-29-21-33-16/tmp/xueyu.bundle xueyu
cd xueyu
git remote set-url origin https://github.com/<你的GitHub用户名>/xueyu.git
git push -u origin main
```

**方式 C：直接上传 zip**  
把仓库目录压缩（排除 `node_modules`、`tmp`、`apps/mobile/android`）后，在仓库页面 Add file → Upload files 上传；GitHub 保留目录结构，效果相同（但会丢掉提交历史）。

## 第 3 步：配置 Secret 并运行工作流

1. 进入仓库 → **Settings → Secrets and variables → Actions → New repository secret**，添加：
   - `EXPO_PUBLIC_API_BASE_URL` = 你的后端公网地址（**必须 https**，如 `https://api.你的域名`）
   - 可选（正式发布签名才需要）：`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`
   - 不填签名 Secrets → 自动用 debug 签名出 APK（华为手机可装，但不能上架）
2. 进入仓库 → **Actions** → 左侧 **build-android** → 右侧 **Run workflow** → 选 `main` → Run。
3. 等待约 10–20 分钟（首次要下载 Gradle 依赖）。成功后进入这次运行页面 → 底部 **Artifacts** → 点 `xueyu-android-apk` 下载 → 解压得到 `xueyu-android.apk`。

## 常见失败与处理

| 现象                                               | 原因                               | 处理                                            |
| ------------------------------------------------ | -------------------------------- | --------------------------------------------- |
| 步骤 `Gradle assembleRelease` 失败，含 `SDK not found` | GitHub 环境偶发下载失败                  | 重新 Run workflow 一次                            |
| `expo prebuild` 失败                               | `apps/mobile/eas.json` 未用、依赖解析异常 | 看日志里报错的包名，确认 `package-lock.json` 是最新的（本仓库已提交） |
| Artifacts 里找不到                                   | 构建失败或未完成                         | 检查运行日志里红色 ❌ 的步骤                               |
| 安装时提示“签名冲突”                                      | 手机上装过同包名不同签名的旧版本                 | 先卸载旧版再装                                       |

## 装完后在华为鸿蒙 7 手机上

1. 把 `xueyu-android.apk` 用数据线 / 微信文件传输助手传到手机。
2. 文件管理里点开 → 允许「安装未知来源应用」→ 继续安装（被纯净模式拦截时：设置 → 系统和更新 → 纯净模式 → 关闭/仍要安装）。
3. 打开「学屿」→ 登录 → 拍照/选图 → OCR → 框选校正 → 确认保存 → AI 解析 → 导出 Word。
4. 手机若连不上后端：先确认 `EXPO_PUBLIC_API_BASE_URL` 填的是手机能访问的 https 地址；再检查 设置 → 应用 → 学屿 → 电池 → 允许后台活动。
