'use strict';
/* 用 ffprobe 真解码 webp，核对像素尺寸（只读，不改资产） */
const cp = require('node:child_process');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const targets = [path.join(ROOT, 'assets', 'hero.webp'), path.join(__dirname, 'pass_hero.webp')];

for (const f of targets) {
  let out;
  try {
    out = cp.execFileSync(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,codec_name', '-of', 'default=nw=1', f],
      { encoding: 'utf8' },
    ).trim().replace(/\r?\n/g, ' ');
  } catch (err) {
    out = `ffprobe 不可用或失败: ${String(err.message).split('\n')[0]}`;
  }
  console.log(path.relative(ROOT, f).padEnd(28), out);
}
