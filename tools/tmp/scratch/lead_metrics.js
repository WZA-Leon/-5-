'use strict';
// Lead 临时用：从 gate JSON 抽取关键指标（不打印整份大文件）。
const fs = require('fs');
const path = require('path');
const file = process.argv[2] || path.join(__dirname, 'gate_fix.json');
const text = fs.readFileSync(file, 'utf8');
const json = JSON.parse(text);

const KEY = /^(k2|k4|k8|palette|paletteCount|colors|colorCount|semi|semiPixels|alphaCoverage|verdict|footY|bottomEdge|jitterY|mirror|mirrorDiff|unique|uniqueFrames|duplicates|repeats|n4|components|percell|total|count)$/i;
const hits = [];
const walk = (node, prefix) => {
  if (!node || typeof node !== 'object') return;
  for (const key of Object.keys(node)) {
    const value = node[key];
    const p = prefix ? prefix + '.' + key : key;
    if (Array.isArray(value)) {
      if (KEY.test(key) || /duplicates|repeats|components|percell/i.test(key)) {
        const arr = value.slice(0, 20);
        hits.push(p + '[]=' + JSON.stringify(arr));
      } else if (value.every((v) => v && typeof v === 'object')) {
        walk(value, p);
      }
      continue;
    }
    if (value && typeof value === 'object') { walk(value, p); continue; }
    if (KEY.test(key)) hits.push(p + '=' + value);
  }
};
walk(json, '');

const seen = new Set();
const uniq = hits.filter((line) => (seen.has(line) ? false : (seen.add(line), true)));
console.log(uniq.slice(0, 80).join('\n'));

const statuses = text.match(/"status"\s*:\s*"(PASS|WARN|FAIL)"/g) || [];
const tally = { PASS: 0, WARN: 0, FAIL: 0 };
for (const s of statuses) {
  const k = s.slice(-5, -1);
  if (tally[k] !== undefined) tally[k] += 1;
}
console.log(`--- PASS=${tally.PASS} WARN=${tally.WARN} FAIL=${tally.FAIL} verdict=${json.verdict}`);
const fails = text.match(/"(FAIL)"/g) || [];
const warns = text.match(/"(WARN)"/g) || [];
console.log(`raw FAIL=${fails.length} WARN=${warns.length}`);