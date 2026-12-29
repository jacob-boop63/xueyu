#!/usr/bin/env python3
"""在 `expo prebuild` 之后把 Gradle release 签名指向 xueyu-release.keystore（由 CI 从 Secret 解码得到）。
用法：python3 scripts/patch-release-signing.py  （在 apps/mobile 目录下执行）
"""
import pathlib
import re
import sys

gradle = pathlib.Path("android/app/build.gradle")
if not gradle.exists():
    print("android/app/build.gradle 不存在，请先执行 expo prebuild", file=sys.stderr)
    sys.exit(1)

s = gradle.read_text(encoding="utf-8")
if "xueyu-release.keystore" in s:
    print("release signing 已配置，跳过")
    sys.exit(0)

release_block = """signingConfigs {
        release {
            storeFile file(System.getenv("XUEYU_UPLOAD_STORE_FILE") ?: (project.findProperty("XUEYU_UPLOAD_STORE_FILE") ?: "xueyu-release.keystore"))
            storePassword System.getenv("XUEYU_UPLOAD_STORE_PASSWORD") ?: (project.findProperty("XUEYU_UPLOAD_STORE_PASSWORD") ?: "")
            keyAlias System.getenv("XUEYU_UPLOAD_KEY_ALIAS") ?: (project.findProperty("XUEYU_UPLOAD_KEY_ALIAS") ?: "")
            keyPassword System.getenv("XUEYU_UPLOAD_KEY_PASSWORD") ?: (project.findProperty("XUEYU_UPLOAD_KEY_PASSWORD") ?: "")
        }
"""
if "signingConfigs {" not in s:
    print("未找到 signingConfigs 块（Expo SDK 模板可能已变化），请手动配置 release signing", file=sys.stderr)
    sys.exit(1)

s = s.replace("signingConfigs {", release_block, 1)
# 把 release buildType 的 signingConfig 从 debug 改为 release
s2 = re.sub(r"(release\s*\{[^}]*?)signingConfig\s+signingConfigs\.debug", r"\1signingConfig signingConfigs.release", s, flags=re.S)
if s2 == s:
    # 兼容模板里 release 没有显式 signingConfig 的情况：补充一行
    s2 = re.sub(r"(release\s*\{)", r"\1\n            signingConfig signingConfigs.release", s, count=1)

gradle.write_text(s2, encoding="utf-8")
print("release signing 已配置")
