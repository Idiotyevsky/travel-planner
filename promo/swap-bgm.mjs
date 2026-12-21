import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const videoPath = path.join(__dirname, '..', 'docs', 'media', 'shitu-soulway-promo.mp4');
const ffmpegBin = path.join(__dirname, 'tools', 'ffmpeg.exe');

const audioInput = process.argv[2];
const startSec = Number(process.argv[3] || 0);
const durationSec = 45.0;

if (!audioInput) {
  console.log('用法: node promo/swap-bgm.mjs <音频文件路径> [起始秒数，默认 0]');
  console.log('示例: node promo/swap-bgm.mjs "D:\\Music\\尚好的青春.mp3" 15');
  process.exit(1);
}

const resolvedAudio = path.resolve(audioInput);
if (!fs.existsSync(resolvedAudio)) {
  console.error(`找不到音频文件: ${resolvedAudio}`);
  process.exit(1);
}
if (!fs.existsSync(videoPath)) {
  console.error(`找不到原始成片: ${videoPath}`);
  process.exit(1);
}

const outPath = path.join(__dirname, 'shitu-soulway-promo-custom-bgm.mp4');
const fadeOutStart = (durationSec - 2.8).toFixed(2);
const filter = `afade=t=in:st=0:d=0.6,afade=t=out:st=${fadeOutStart}:d=2.8,volume=0.92`;

function resolveFfmpeg() {
  if (fs.existsSync(ffmpegBin) && fs.statSync(ffmpegBin).size > 10_000_000) return ffmpegBin;
  try {
    const out = execFileSync('python', ['-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'], { encoding: 'utf8' }).trim();
    if (out && fs.existsSync(out)) return out;
  } catch {}
  return 'ffmpeg';
}

const bin = resolveFfmpeg();
execFileSync(
  bin,
  [
    '-y',
    '-i', videoPath,
    '-ss', String(startSec),
    '-t', String(durationSec),
    '-i', resolvedAudio,
    '-filter:a', filter,
    '-map', '0:v:0',
    '-map', '1:a:0',
    '-c:v', 'copy',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    '-shortest',
    outPath,
  ],
  { stdio: 'inherit' },
);

console.log(`\n已完成换歌！输出文件：${outPath}`);
