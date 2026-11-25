/**
 * 0.1.16 空文件根因修复验证：抽取 MediaDownloader 的魔数分类方法，
 * 用真实文件头字节验证 empty/html/json/playlist 被拒绝、图片/视频被识别、文件名扩展名被修正。
 * 用法：node android-bridge/verify-media-classify.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(
  ROOT,
  'android-stage0/MiniBrowser-Android/android/app/src/main/java/app/minibrowser/stage0/MediaDownloader.java',
);
const TMP = path.join(ROOT, '.tmp', 'media-classify');
const JDK = path.join(ROOT, 'android-stage0/.toolchain/jdk-21.0.13+9/bin');
fs.mkdirSync(TMP, { recursive: true });

const src = fs.readFileSync(SRC, 'utf8');
const grab = (startMarker, endMarker) => {
  const i = src.indexOf(startMarker);
  const j = src.indexOf(endMarker, i);
  if (i < 0 || j < 0 || j < i) throw new Error('未找到方法片段: ' + startMarker);
  return src.slice(i, j);
};
const classifySrc = grab('static String classify(byte[] h)', 'private static byte[] readHead');
const nameSrc = grab('static String nameForMagic(String name', 'private static String fixExt');

const harness = `import java.nio.charset.StandardCharsets;
import java.util.Locale;
public class ClassifyHarness {
${classifySrc}
${nameSrc}
  static int fail = 0;
  static void check(String label, String got, String want) {
    boolean ok = want.equals(got);
    System.out.println((ok ? "ok  " : "FAIL") + " " + label + " → " + got + (ok ? "" : " (期望 " + want + ")"));
    if (!ok) fail++;
  }
  public static void main(String[] a) {
    check("空文件", classify(new byte[0]), "empty");
    check("HTML 错误页", classify("<!DOCTYPE html><html><body>403</body></html>".getBytes(StandardCharsets.ISO_8859_1)), "html");
    check("JSON 错误页", classify("{\\"error\\":\\"forbidden\\"}".getBytes(StandardCharsets.UTF_8)), "json");
    check("m3u8 清单", classify("#EXTM3U\\n#EXT-X-VERSION:3\\n".getBytes(StandardCharsets.UTF_8)), "playlist");
    check("JPEG", classify(new byte[]{(byte)0xff,(byte)0xd8,(byte)0xff,(byte)0xe0}), "image");
    check("PNG", classify(new byte[]{(byte)0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a}), "image");
    check("GIF", classify("GIF89a".getBytes(StandardCharsets.ISO_8859_1)), "image");
    check("MP4 ftyp", classify(new byte[]{0,0,0,0x18,'f','t','y','p','i','s','o','m'}), "video");
    check("WebM", classify(new byte[]{(byte)0x1a,(byte)0x45,(byte)0xdf,(byte)0xa3}), "video");
    byte[] ts = new byte[189]; ts[0]=0x47; ts[188]=0x47;
    check("MPEG-TS", classify(ts), "video");
    check("jpg 实为 png 改扩展名", nameForMagic("photo.jpg", "image", "image/png"), "photo.png");
    check("mp4 扩展名保持", nameForMagic("clip.mp4", "video", "video/mp4"), "clip.mp4");
    check("无扩展名按魔数补", nameForMagic("media", "image", null), "media.jpg");
    System.exit(fail == 0 ? 0 : 1);
  }
}`;
fs.writeFileSync(path.join(TMP, 'ClassifyHarness.java'), harness, 'utf8');
const javac = spawnSync(
  path.join(JDK, 'javac.exe'),
  ['-encoding', 'UTF-8', 'ClassifyHarness.java'],
  { cwd: TMP, encoding: 'utf8' },
);
if (javac.status !== 0) {
  console.error(javac.stderr);
  process.exit(1);
}
const java = spawnSync(path.join(JDK, 'java.exe'), ['-Dfile.encoding=UTF-8', 'ClassifyHarness'], {
  cwd: TMP,
  encoding: 'utf8',
});
process.stdout.write(java.stdout);
if (java.stderr) process.stderr.write(java.stderr);
process.exit(java.status ?? 1);
