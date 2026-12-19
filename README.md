# 案件雷達

自動整理 PTT CodeJob 發案文，依你的條件篩選，並用 AI 評分。

- 網站：https://case-radar.taldk2000.workers.dev/
- 架構與分數說明：[ARCHITECTURE.md](ARCHITECTURE.md)

沒有帳號、沒有 API key。資料庫和 AI 都透過 Cloudflare 的綁定使用。

## 在自己電腦上試跑

需要先安裝 [Node.js](https://nodejs.org/)。

```powershell
npm install
npm test
npm run dev
```

`npm test` 會跑 24 個測試；`npm run dev` 之後打開 http://localhost:8787 就能看到網站（資料庫一開始是空的，按「立即抓取」就會去抓 PTT）。

## 部署

第一次部署要先登入 Cloudflare：`npx wrangler login`。

```powershell
npm install
npm test
npm run deploy
```
