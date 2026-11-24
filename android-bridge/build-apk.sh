#!/usr/bin/env bash
# 阶段1：同步前端到 Capacitor 工程并编译 debug APK。
# 前置：JDK21 + Android SDK35 已就绪（见 setup-android-sdk.sh）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROJ="$ROOT/android-stage0/MiniBrowser-Android"
SDK="$ROOT/android-stage0/.toolchain/sdk"

if [ -z "${JAVA_HOME:-}" ] || [ ! -x "$JAVA_HOME/bin/java" ]; then
  echo "[build] 错误：JAVA_HOME 未设置或无效（=$JAVA_HOME）" >&2
  exit 1
fi
export ANDROID_HOME="$SDK"
export ANDROID_SDK_ROOT="$SDK"
echo "[build] JAVA_HOME=$JAVA_HOME"
echo "[build] ANDROID_HOME=$SDK"

cd "$PROJ"

# 1) 同步 www -> android/app/src/main/assets/public（Capacitor）
echo "[build] npx cap sync android ..."
npx cap sync android

# 2) Gradle 编译 debug APK
echo "[build] ./gradlew assembleDebug ..."
cd android
./gradlew assembleDebug --no-daemon

# 3) 定位 APK
APK=$(find "$PROJ/android/app/build/outputs/apk/debug" -name "*.apk" -type f 2>/dev/null | head -1)
if [ -z "$APK" ]; then
  echo "[build] 错误：未找到 APK 产物" >&2
  exit 1
fi
echo "[build] APK 产物：$APK"
ls -lh "$APK"
