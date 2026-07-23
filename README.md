# HTTP Request Body Stream Demo

一個最小可執行的範例，示範前後端如何透過 **SSE（Server-Sent Events）** 做串流回應——後端逐段送出事件，前端用 `ReadableStream` 邊收邊解析、即時渲染文字（打字機效果），而不是等整個回應完成才一次顯示。

## 專案結構

```
server/   Node.js 原生 http server（不用框架），實作 SSE 串流
client/   Vite + TypeScript 前端，讀取 SSE 並渲染畫面
```

## 事件序

後端依序送出以下事件（皆為 `event: <name>\ndata: <json>\n\n` 格式）：

1. `session` — 開始時給一組 `session_id` / `request_id`
2. `progress` — 階段提示（`thinking` → `generating`），跟生成內容無關
3. `token` — 回覆內容逐段（每 3 字一段）送出，模擬 LLM 逐字吐字
4. `final` — 後端權威全文，前端用它覆蓋掉自己累加的內容
5. `error` — 若訊息包含 `"error"` 關鍵字，會改送這個事件示範錯誤處理

## 啟動方式

需要開兩個終端機，分別啟動後端與前端。

### 1. 啟動後端（server）

```bash
cd server
npm install
npm run dev
```

會監聽 `http://localhost:3001`。

### 2. 啟動前端（client）

```bash
cd client
npm install
npm run dev
```

會在 `http://localhost:5173` 啟動，瀏覽器打開後即可輸入訊息測試。

> 兩個 server 都要跑起來才能正常運作。如果送出請求出現 **「發生錯誤：Failed to fetch」**，通常代表後端（3001 port）沒有啟動，或提早被關閉。

## 試試看

- 輸入一般訊息（例如「什麼是串流？」）：觀察文字逐字跑出來、上方狀態列顯示 `thinking` → `generating` → `完成`。
- 輸入包含 `error` 的訊息（例如「error」）：後端會改送 `error` 事件，示範前端如何處理錯誤情境。
- 頁面下方的「收到的原始 SSE 事件」區塊會列出每一筆原始事件，方便對照程式碼理解。
