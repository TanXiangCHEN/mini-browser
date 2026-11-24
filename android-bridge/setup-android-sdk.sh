#!/usr/bin/env bash
# 安装 Android SDK 组件（platform 35 / build-tools 35.0.0 / platform-tools）。
# 前置：JDK21 已安装且 JAVA_HOME 已设置。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SDK="$ROOT/android-stage0/.toolchain/sdk"
SDKMANAGER="$SDK/cmdline-tools/latest/bin/sdkmanager.bat"

if [ -z "${JAVA_HOME:-}" ] || [ ! -x "$JAVA_HOME/bin/java" ]; then
  echo "[sdk] 错误：JAVA_HOME 未设置或无效（=$JAVA_HOME）" >&2
  exit 1
fi
echo "[sdk] JAVA_HOME=$JAVA_HOME"
echo "[sdk] SDK_ROOT=$SDK"

yes | "$SDKMANAGER" --sdk_root="$SDK" --licenses >/dev/null 2>&1 || true
echo "[sdk] 许可证已接受"

for pkg in "platform-tools" "platforms;android-35" "build-tools;35.0.0"; do
  echo "[sdk] 安装 $pkg ..."
  "$SDKMANAGER" --sdk_root="$SDK" "$pkg"
done

echo "[sdk] 已安装组件："
ls "$SDK"
echo "[sdk] 完成"
