# HTTP Request/Response Body Stream 講義筆記

這份筆記整理這個 demo 專案背後的核心觀念：**HTTP 的 request body 跟 response body，本質上都是 stream**，不管你用不用框架、是不是 SSE，底層都一樣。

## 1. `req`（IncomingMessage）本身就是一個 Readable Stream

Node.js 的 `http` 模組裡，`req` 繼承自 `stream.Readable`。body 資料是從 TCP socket 陸續進來的，Node 會把它組成一段一段的 `Buffer`（chunk）往外吐，不是一次到齊。

```ts
// server/src/index.ts
async function readJsonBody(req: IncomingMessage): Promise<{ message?: string }> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {   // 每收到一個 chunk 就跑一次迴圈
    chunks.push(chunk as Buffer)
  }
  const raw = Buffer.concat(chunks).toString('utf-8')
  return raw ? JSON.parse(raw) : {}
}
```

**這件事跟用不用 Express 無關**——任何有 body 的 HTTP request（POST/PUT/PATCH...）在 Node 層面都是這樣收的，只是框架幫你包起來了：

| | 原生 `http.createServer` | Express |
|---|---|---|
| 收 body 的方式 | 自己寫 `for await (const chunk of req)` | `express.json()` middleware 幫你做同樣的事 |
| 拿到結果 | 手動 `Buffer.concat` + `JSON.parse` | 直接用 `req.body`（已經解析好） |

`express.json()` 內部概念上就等同於我們手寫的 `readJsonBody`，只是多包了一層,把結果塞進 `req.body`。

### 為什麼實測時常常只印一次 log？

把 `console.log` 放進 `for await` 迴圈裡，會發現一般短訊息通常只印一次，不是 bug：

- body 資料量小（幾十個 bytes）
- 又是 localhost（同機器,沒有真實網路延遲/擁塞）

資料量小到不需要被切成多個 TCP segment，一次就整包送達，迴圈自然只跑一輪。**要親眼看到多個 chunk，必須讓 body 大到超過單一 TCP/OS buffer 能一次塞完的量**（例如附加幾百 KB～幾 MB 的填充資料）。

> 重點釐清：`console.log` 印幾次，取決於這行程式碼「寫在迴圈裡面還是外面」，跟資料到底切成幾個封包是兩件事。寫在迴圈外面，不管封包切幾段，永遠只印一次（函式呼叫一次執行一次）；寫在迴圈裡面，才會如實反映 chunk 的數量。

## 2. Server 端：一般 response vs. streaming response

兩者用的是同一套 `res.writeHead` / `res.write` / `res.end` API，差別只在於**時間軸**：

- **一般 API**：資料都算完/準備好了，才呼叫一次 `writeHead` + 一次 `res.end(全部內容)`，幾乎瞬間完成。
- **SSE / streaming**（這個 demo）：`writeHead` 提早呼叫開啟連線，中間陸續呼叫好幾次 `res.write(一小段)`，最後才 `res.end()` 收尾。整個 response 可能拖了幾百毫秒甚至更久。

一句話：**一般 response 是「算完才回」，stream 是「邊算邊回」。**

### Headers 拆解

```ts
res.writeHead(200, {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache',
  Connection: 'keep-alive',
  'Access-Control-Allow-Origin': CLIENT_ORIGIN,
})
```

| Header | 是否因為 stream 才需要 | 如果不是 stream（一般 JSON response） |
|---|---|---|
| `Content-Type: text/event-stream` | ✅ 是，明確標示這是 SSE 格式 | 改成 `application/json` |
| `Cache-Control: no-cache` | ✅ 是，避免中間代理/瀏覽器把即時資料快取起來 | 一般 API 通常不特別設，是另一個議題 |
| `Connection: keep-alive` | 半是半不是。HTTP/1.1 預設就是 keep-alive，這裡是明確強調「連線不能提早關」，對長時間寫入的 stream 比較重要 | 通常不用手動設，Node 自己會處理 |
| `Access-Control-Allow-Origin` | ❌ 跟 stream 完全無關，純粹因為 client (`localhost:5173`) 跟 server (`localhost:3001`) 是不同 origin，屬於 CORS 議題 | 只要跨 origin，一樣要加 |

`res.flushHeaders?.()` 是因為 Node 預設會把小塊的 `res.write` 暫存起來一起送（類似 Nagle 演算法的行為），呼叫它可以讓 header 立刻送出，讓瀏覽器馬上進入「接收中」狀態。

## 3. SSE 事件格式

純文字格式，一行 `event: 名稱`、一行 `data: JSON字串`，最後一個空行 (`\n\n`) 代表事件結束：

```
event: token
data: {"index":0,"text":"你說"}

```

這個 demo 的事件序：`session` → `progress` × 2 → `token` × N → `final`（或 `error`）。

## 4. Client 端：`fetch` 的 `res.body` 也是 stream（鏡像對稱）

跟 server 端的 `req` 完全對稱：`res.body` 永遠是一個 `ReadableStream<Uint8Array>`，不管是不是 SSE、後端是不是串流回應都一樣。差別只在於怎麼「消費」它：

| | Server 端 | Client 端 |
|---|---|---|
| 底層本質 | `req` 是 stream | `res.body` 是 stream |
| 框架/API 幫你包好、等全部到齊 | Express 的 `req.body`（`express.json()`） | `res.json()` / `res.text()` |
| 手動邊收邊處理 | `for await (const chunk of req)` | `reader.read()` 迴圈 |

```ts
// client/src/main.ts
const reader = res.body.getReader()
const decoder = new TextDecoder()
let buffer = ''

while (true) {
  const { done, value } = await reader.read()
  if (done) break
  buffer += decoder.decode(value, { stream: true })
  // ...把 buffer 依 \n\n 切成一個個完整事件來處理
}
```

幾個實作細節：

- **`decoder.decode(value, { stream: true })`**：中文字在 UTF-8 下可能是 3 個 bytes，萬一剛好被切在字元中間，`{ stream: true }` 讓 decoder 記住「還沒解完的半個字」，等下一批 bytes 來再接續解碼，避免亂碼。
- **`buffer` 的作用**：一次 `reader.read()` 撈到的內容不保證剛好是「一個完整事件」——可能一個事件被切成兩次 `read()` 才收完，也可能一次塞好幾個事件。所以用 `\n\n` 切開後，用 `pop()` 把可能不完整的最後一段留著放回 `buffer`，等下一輪再拼。

## 5. 總結一句話

**HTTP 的 request body 跟 response body，骨子裡都是 stream；「一次拿到全部」只是某一層 API（Express 的 `req.body`、fetch 的 `res.json()`）幫你把 stream 讀完、拼好之後的便利包裝，不是另一套機制。** SSE / streaming response 只是刻意選擇不用那層便利包裝，改成邊產生資料邊往外送、邊收邊處理而已。
