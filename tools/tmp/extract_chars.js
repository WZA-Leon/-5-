'use strict';
// 统计项目里实际用到的字符，输出给 pyftsubset 的 text 文件（只读源码，不改动）。
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const files = ['index.html', 'js/game.js', 'js/home.js', 'js/pwa.js', 'sw.js', 'manifest.webmanifest'];
const chars = new Set();
// 基础 ASCII 可见字符（UI 数字/英文字母/标点）
for (let c = 32; c <= 126; c += 1) chars.add(String.fromCharCode(c));

for (const f of files) {
  const p = path.join(ROOT, f);
  if (!fs.existsSync(p)) continue;
  const text = fs.readFileSync(p, 'utf8');
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code < 32) continue; // 控制符
    chars.add(ch);
  }
}
// 常用补充：全角标点/方向箭头/星标等
for (const ch of '，。！？；：、“”‘’（）《》【】…—·★☆↑↓←→↕▽△▶◀□■') chars.add(ch);

const out = path.join(__dirname, 'chars.txt');
fs.writeFileSync(out, Array.from(chars).join(''), 'utf8');
let cjk = 0;
for (const ch of chars) if (ch.codePointAt(0) > 0x2e80) cjk += 1;
console.log(`chars=${chars.size} cjk=${cjk} -> ${out}`);