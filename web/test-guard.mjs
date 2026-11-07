// 朋友查開發的保護（line.mjs guardOk）：node web/test-guard.mjs
import { guardOk, GUARD } from './src/line.mjs';
const now = Date.parse('2026-11-08T12:00:00Z'), d = 864e5;
const g = { hide: new Set(['dev1']), now };
const T = [
  ['管理者／玟靜不擋', null, { id: 'a', own: 2, sc: 99, f: now }, true],
  ['有人在跟進的不列', g, { id: 'dev1', own: 0, sc: 30, f: now - 30 * d }, false],
  ['屋主件 1 天內不列', g, { id: 'b', own: 1, sc: 50, f: now - 1 * d }, false],
  ['只有屋主 2 天後開放', g, { id: 'c', own: 2, sc: 50, f: now - GUARD.own * d - 1 }, true],
  ['85 分以上當天不列', g, { id: 'e', own: 0, sc: 86, f: now - 3600e3 }, false],
  ['85 分以上 1 天後開放', g, { id: 'f', own: 0, sc: 86, f: now - GUARD.urgent * d - 1 }, true],
  ['一般新案照列', g, { id: 'h', own: 0, sc: 70, f: now - 3600e3 }, true]
];
let bad = 0;
for (const [n, gg, x, want] of T) { const ok = guardOk(gg, x) === want; if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${n}`); }
console.log(bad ? '有失敗' : '全部通過'); process.exit(bad ? 1 : 0);
