# 案件雷達

自動整理 PTT CodeJob 發案文，依你的條件篩選，並用 AI 評分。

- 網站：https://case-radar.taldk2000.workers.dev/
- 架構與分數說明：[ARCHITECTURE.md](ARCHITECTURE.md)

沒有帳號、沒有 API key。資料庫和 AI 都透過 Cloudflare 的綁定使用。

## 部署

```powershell
npm install
npm test
npm run deploy
```
