# 案件雷達 架構說明

網站：https://case-radar.taldk2000.workers.dev/

## 一句話說明

每 30 分鐘去 PTT 的 CodeJob 板抓新的發案文章，整理出預算、工期，篩掉已徵到和不合規則的，再請 AI 打 0–100 分。打開網站就能看到依分數排好的案件。

**沒有帳號、沒有登入。** 每個人的篩選條件存在自己的瀏覽器裡（localStorage），不會傳到別人那裡。

## 程式放在哪裡

| 資料夾 | 檔案 | 做什麼 |
|---|---|---|
| `src/` | [index.js](src/index.js) | 入口：分辨網址，交給對應的程式處理 |
| | [crawler.js](src/crawler.js) | 抓 PTT：列表 → 新文章 → 整理 → 篩選 → 打分 → 存檔 |
| | [parser.js](src/parser.js) | 把文章拆成欄位：預算、工期、地區、技術標籤，判斷「已徵到」 |
| | [rules.js](src/rules.js) | 篩選規則：全站規則、使用者自己設的條件 |
| | [ai.js](src/ai.js) | 打分：請 Workers AI 評分，AI 失敗時改用規則估分 |
| | [schema.js](src/schema.js) | 資料表定義，第一次執行時自動建立 |
| `public/` | index.html、app.js | 首頁：案件列表、篩選條件、「立即抓取」按鈕 |
| | check.html、check.js | 資料檢查頁：原文和欄位對照 |
| | style.css | 兩個頁面共用的樣式 |
| `test/` | [unit.test.js](test/unit.test.js) | 單元測試：預算、工期、已徵到、規則、打分，執行 `npm test` |

部署時，`npm run build` 會把 `src/` 和 `public/` 合併成一個檔案 `dist/worker.js` 上傳到 Cloudflare。

---

## 1. 架構圖

```mermaid
flowchart LR
  B["使用者的瀏覽器<br/>篩選條件存在這裡"]
  C["排程器<br/>每 30 分鐘"]
  W["Cloudflare Worker<br/>主程式"]
  D[("D1 資料庫<br/>jobs 表、meta 表")]
  AI["Workers AI<br/>Llama 3.3 打分"]
  P["PTT 網站<br/>CodeJob 板"]

  B -- "看網頁、按立即抓取" --> W
  C -- "叫醒" --> W
  W -- "抓文章" --> P
  W -- "存取案件" --> D
  W -- "請它打分<br/>透過 AI 綁定" --> AI
```

### 每個角色做什麼

- **瀏覽器**：顯示網頁，記住你的篩選條件，按「立即抓取」。
- **Worker**：唯一的主程式。送出網頁、回答 API、抓 PTT、叫 AI 打分，都是它做的。
- **排程器**：每 30 分鐘叫醒 Worker 抓一次新文章。
- **D1 資料庫**：`jobs` 表存整理好的案件和分數；`meta` 表記上次抓取時間、解析規則版本。
- **Workers AI**：Cloudflare 提供的 AI 模型，幫每篇案件打分。
- **PTT**：文章來源，是公開網站，直接抓網頁就好。

### 金鑰放在哪裡：沒有金鑰

- **沒有 API key**：Worker 用 Cloudflare 的「綁定」連資料庫（變數名稱 `DB`）和 AI（變數名稱 `AI`）。平台自己認得這個 Worker，不需要金鑰。抓 PTT 也不用。
- **沒有密碼、沒有帳號**：網站不用登入，所以沒有密碼要保管。
- **網頁上也沒有任何金鑰**：AI 只在 Worker（伺服器端）呼叫，打開瀏覽器的開發者工具也看不到能偷的東西。
- **防止被亂用**：「立即抓取」全站 5 分鐘只能跑一次，所以就算有人狂按，也刷不了 AI 額度，也不會一直打 PTT。

---

## 2. 流程圖

### (a) 打開網頁看案件：`GET /api/jobs`

```mermaid
sequenceDiagram
  participant B as 瀏覽器
  participant W as Worker
  participant D as 資料庫

  B->>W: 打開首頁
  W-->>B: 網頁和 app.js
  B->>B: 從瀏覽器讀出你的篩選條件
  B->>W: GET /api/jobs，網址帶上篩選條件
  W->>D: 拿出通過全站規則的最新 200 篇
  D-->>W: 案件清單
  W->>W: 每篇比對你的條件，記下符不符合
  W->>W: 依分數由高到低排序
  W-->>B: 案件資料
  B->>B: 畫出雷達、統計數字、案件卡片
```

程式位置：[src/index.js](src/index.js) 的 `GET /api/jobs`，比對條件用 [src/rules.js](src/rules.js) 的 `applyUserRules()`。

### (b) 按「立即抓取」：`POST /api/refresh`

```mermaid
sequenceDiagram
  participant B as 瀏覽器
  participant W as Worker
  participant D as 資料庫

  B->>W: POST /api/refresh
  W->>W: 檢查請求是不是從本站網頁送出的
  W->>D: 距離上次抓取超過 5 分鐘了嗎？
  alt 還不到 5 分鐘
    W-->>B: 剛剛抓過了，幾分鐘後再試
  else 超過 5 分鐘
    W->>W: 執行抓取，和 (c) 一樣，這次最多 8 篇
    alt 成功
      W-->>B: 新增了幾篇
    else PTT 連不上
      W->>D: 等待時間縮短成 1 分鐘
      W-->>B: PTT 暫時連不上，請 1 分鐘後再試
    end
  end
  B->>W: 重新讀取案件列表
```

程式位置：[src/index.js](src/index.js) 的 `refresh()`，「5 分鐘一次」由 [src/crawler.js](src/crawler.js) 的 `claimCrawl()` 控制。很多人同時按也只有一個人搶得到。

### (c) 每 30 分鐘的自動排程

```mermaid
sequenceDiagram
  participant C as 排程器
  participant W as Worker
  participant P as PTT
  participant D as 資料庫
  participant AI as Workers AI

  C->>W: 時間到了
  W->>P: 抓最新 2 頁文章列表
  W->>D: 列表上標題變成「已徵到」的舊案件，改成排除
  loop 每篇沒看過的發案文，最多 15 篇
    W->>P: 抓文章內容
    W->>W: 拆出預算、工期、地區、標籤
    W->>W: 全站規則篩選
    alt 通過
      W->>AI: 請 AI 打分
      AI-->>W: 分數、摘要、風險
    end
    W->>D: 存起來
  end
```

程式位置：[src/crawler.js](src/crawler.js) 的 `crawl()`。每抓一篇會先停 0.5 秒，不要打太快。

### (d) 資料檢查頁：`GET /api/check`

```mermaid
sequenceDiagram
  participant B as 瀏覽器
  participant W as Worker
  participant D as 資料庫

  B->>W: 打開 /check 頁面
  W-->>B: 網頁和 check.js
  B->>W: GET /api/check
  W->>D: 拿出最新 100 篇，包含被排除的
  D-->>W: 每篇的原文和欄位
  W->>W: 統計預算、工期有幾篇填到
  W-->>B: 統計數字和每一篇的資料
  B->>B: 畫成表格：原文在左、欄位在右
```

用途：檢查程式有沒有把原文正確填進欄位。原文有寫金額、欄位卻是空的，會用紅字標出來。

---

## 3. 實際例子

一篇發案文，標題是「[發案] LINE Bot 查詢訂單」，預算寫「4W」、工期寫「2W」。後來發案人把標題改成「[發案] LINE Bot 查詢訂單 (已徵到)」。

以下結果都是用專案的程式實際跑出來的。

### 預算「4W」

- **哪裡處理**：[src/parser.js](src/parser.js) 的 `buildJob()` 先找到「預算：」這段，交給 `parseBudget()`。
- **怎麼算**：`W` 代表「萬」，4 × 10000 ＝ 40000。只寫一個數字，所以最少和最多都是 4 萬。
- **填進的欄位**：`budget_text = "4W"`、`budget_min = 40000`、`budget_max = 40000`、`budget_period = "project"`（整案總價）。
- **篩選**：4 萬高於全站下限 3,000 元，通過。

### 工期「2W」

- **哪裡處理**：[src/parser.js](src/parser.js) 的 `parseDuration()`。在「工期」欄位裡，`W` 代表「週」（`DUR_SHORT_RE` 這條規則）。
- **怎麼算**：2 × 7 ＝ 14 天。
- **填進的欄位**：`duration_text = "2W"`、`duration_days = 14`。網頁上顯示成「2 週」。
- 注意：同一個 `W`，在預算欄位是「萬」，在工期欄位是「週」。程式是看「在哪個欄位」決定的。
- 也認得這些寫法：小寫「2w」、全形「２Ｗ」、「2wk」；欄位名稱寫「工期」「時程」「預計時程」「案件時程」都可以。

### 標題改成「(已徵到)」

- **哪裡處理**：[src/crawler.js](src/crawler.js) 的 `crawl()` 第 2 步，用 [src/parser.js](src/parser.js) 的 `isClosedTitle()` 檢查列表上每篇的標題。
- **怎麼排除**：這篇以前抓過，資料庫裡已經有了。程式發現列表上的標題含「已徵到」，就把它改成：`rule_pass = 0`、`rule_reasons = ["已徵到"]`，標題也換成新的。不用重抓文章，也不花 AI 額度。
- **結果**：首頁不再顯示這篇。資料檢查頁還看得到，規則欄寫「排除：已徵到」。
- **認得的寫法**：「已徵到」「已徵得」「(已徵)」「【已徵】」「已經徵到」「(已結束)」「(已關閉)」「(已額滿)」等。「徵 PHP 工程師」這種還在徵人的不會被誤判。
- **如果一開始標題就有「(已徵到)」**：在 `buildJob()` 被標記為已徵到，再由 [src/rules.js](src/rules.js) 的 `applyGlobalRules()` 排除，不會送去打分。

---

## 4. 分數怎麼算

### 公式

```text
綜合分數 = AI 分數（0–100）
          若 AI 沒有回應，改用「規則估分」
```

程式位置：[src/ai.js](src/ai.js) 的 `scoreJob()`；首頁排序在 [src/index.js](src/index.js) 的 `GET /api/jobs`（`score = ai_score`，由高到低）。

### AI 分數

AI 收到下面這些欄位，依「需求清楚度、預算合理性、工期、風險」打 0–100 分，再附一句摘要和最多 3 個風險：

| 交給 AI 的資料 | 欄位 |
|---|---|
| 標題 | `title` |
| 預算原文、解析後的數字 | `budget_text`、`budget_min`、`budget_max`、`budget_period` |
| 工期原文、解析後的天數 | `duration_text`、`duration_days` |
| 地區、能否遠端 | `location`、`remote` |
| 需求說明（最多 2000 字） | `description` |

程式會檢查 AI 的回覆：分數一定要是數字，四捨五入後限制在 0 到 100 之間（`parseAiJson()`）。

### 規則估分（AI 沒回應時的備案）

從 50 分開始加減，最後限制在 0 到 100 之間（`simpleScore()`）：

| 條件 | 用到的欄位 | 加減分 |
|---|---|---|
| 基本分 | — | 50 |
| 預算 ≥ 5 萬 | `budget_max`（沒有就用 `budget_min`） | +15 |
| 預算 2～5 萬 | 同上 | +5 |
| 預算 1～2 萬 | 同上 | 0 |
| 預算 < 1 萬 | 同上 | −10 |
| 沒寫預算 | 同上 | −10 |
| 有寫工期 | `duration_days` | +5 |
| 沒寫工期 | `duration_days` | −5 |
| 說明超過 200 字 | `description` | +10 |
| 說明 60～200 字 | `description` | 0 |
| 說明少於 60 字 | `description` | −5 |
| 要求免費試做 | `description` | −15 |

用上面的例子算：50 ＋ 5（預算 4 萬）＋ 5（有工期）− 5（說明太短）＝ **55 分**。

### 篩選和分數的關係

- **全站規則**（[src/rules.js](src/rules.js)）：已徵到、預算低於 3,000 元、說明少於 30 字、出現「抽成制」「無底薪」「無預算」，就直接排除，不打分。
- **你的條件**（首頁「我的篩選條件」）：預算範圍、必須包含或排除的關鍵字。只決定「顯示或隱藏」，**不會改變分數**。
  - 預算是看「有沒有重疊」：案子寫「3～5 萬」、你設 4～6 萬，算符合。案子寫「4 萬以上」沒有上限，所以不管你的最低預算設多高都算符合。

---

## 自己部署

```powershell
npm install
```

```powershell
npm run deploy
```

`npm run deploy` 會先執行 `npm run build` 產生 `dist/worker.js`，再上傳到 Cloudflare。資料庫、AI、排程的設定都寫在 [wrangler.jsonc](wrangler.jsonc)。
