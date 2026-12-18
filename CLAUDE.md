# 案件雷達（radar/）

先讀 `交接.md`。

## 多個對話同時改雷達的規則（2026-11-07 起）
同一天有好幾個 Claude 對話在改這個資料夾：有人用 git checkout 蓋掉別人的改動，也有人部署時把別人還沒做完的東西一起推上正式站。所以：
- **開工前**先跑 `git status`。有不是你改的未提交檔案，就是別的對話正在做，那些檔案不要碰、不要整檔覆寫，也不要 checkout／stash／restore。真的要改同一個檔案，就用局部 Edit，並傳訊息告訴那個對話
- **部署前**工作目錄要乾淨：自己的改動先 commit，`git status` 不能有別人的未提交改動；有的話先等對方提交，或傳訊息問。正式站只放已提交的程式
- 部署前先跑 `web/test-line.sh`、`web/test-pushq.sh`；動到 LINE 回覆的話，也跑 `tools/line-sim.sh`（每句間隔 4 秒，不要拿掉間隔：狂問會超過 Cloudflare 免費方案 CPU，所有人的 LINE 都會沒回應）
- 部署指令要一字不差才會被允許：`wsl -d Ubuntu -- bash -lic "cd /home/YuSheng/仲介開發/radar/web && npx wrangler deploy"`
- 部署完在回覆裡講清楚上線了哪些改動

## 給用戶跑的指令
一律寫成 PowerShell 能直接貼的形式：`wsl -d Ubuntu --cd /home/YuSheng/仲介開發/radar -- bash -lc "bash tools/xxx.sh"`（PowerShell 不認 `&&`）

## 額度
- LINE 推播每月 200 則免費，留給每天 9 點推給佑昇、玟靜（約 60 則／月）。其他通知盡量用「回覆」（不花額度），不要再加新的即時推播
- Cloudflare Workers 免費方案：每次請求 CPU 約 10 ms，Worker 不解析大檔
- Workers AI 免費每天 1 萬 neurons（LINE 智能客服，`web/src/ai.mjs`）

## 持續優化 LINE 回答
每次碰雷達先跑 `bash tools/line-review.sh 14`，看答不了／0 件／AI 改寫的句子。AI 常改寫的說法寫進 `line.mjs parse()` 變成規則；新說法加進 `tools/line-sim.txt`。
