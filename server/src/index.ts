import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'

const PORT = 3001
const CLIENT_ORIGIN = 'http://localhost:5173'

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * SSE（Server-Sent Events）的格式很單純：純文字，一行 `event: 名稱`、一行 `data: JSON字串`，
 * 最後用一個「空行」(\n\n) 收尾代表這個事件結束。
 * 瀏覽器那端只要看到 \n\n 就知道「這是一個完整事件了，可以處理」。
 */
function sendEvent(res: ServerResponse, event: string, data: unknown) {
  res.write(`event: ${event}\n`)
  res.write(`data: ${JSON.stringify(data)}\n\n`)
}

/** 把一段文字拆成一小塊一小塊，模擬 LLM 逐字（token）吐字的效果 */
function splitIntoChunks(text: string, size: number): string[] {
  const chunks: string[] = []
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size))
  }
  return chunks
}

async function readJsonBody(req: IncomingMessage): Promise<{ message?: string }> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(chunk as Buffer)
  }
  const raw = Buffer.concat(chunks).toString('utf-8')
  return raw ? JSON.parse(raw) : {}
}

async function handleChatStream(req: IncomingMessage, res: ServerResponse) {
  const body = await readJsonBody(req)
  const message = body.message ?? ''

  // SSE 的關鍵 headers：
  // - text/event-stream 告訴瀏覽器這是一個持續推播的串流
  // - no-cache + keep-alive 避免中間的代理/瀏覽器把連線緩衝起來不即時送出
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': CLIENT_ORIGIN,
  })
  // Node 預設會把小塊的 res.write 暫存起來一起送出（Nagle-like buffering），
  // flushHeaders 讓 header 立刻送出，讓瀏覽器馬上進入「接收中」狀態。
  res.flushHeaders?.()

  const sessionId = randomUUID()
  const requestId = randomUUID()

  // 教學用的錯誤案例：訊息裡打 "error" 就故意觸發錯誤事件，方便你看 client 怎麼處理
  if (message.includes('error')) {
    sendEvent(res, 'session', { session_id: sessionId, request_id: requestId })
    await sleep(300)
    sendEvent(res, 'error', { detail: '示範用的錯誤：訊息裡包含 "error" 關鍵字' })
    res.end()
    return
  }

  // 1. session 事件：串流一開始，先讓 client 知道這次對話的 id
  sendEvent(res, 'session', { session_id: sessionId, request_id: requestId })

  // 2. progress 事件：串流中途的「階段」提示，跟真正生成的文字無關，純粹是狀態
  await sleep(400)
  sendEvent(res, 'progress', { stage: 'thinking', elapsed_ms: 400 })

  await sleep(500)
  sendEvent(res, 'progress', { stage: 'generating', elapsed_ms: 900 })

  // 3. token 事件：把回覆內容拆成一小塊一小塊，一段一段送出，中間故意加延遲
  //    這就是打字機效果的來源——client 每收到一個 token 就更新畫面一次
  const replyText = `你說的是：「${message || '（空白訊息）'}」。\n\n這是一個示範用的串流回應，用來說明 SSE 的 session → progress → token → final 事件序，以及前端要怎麼用 ReadableStream 逐段讀取、即時渲染文字。`
  const tokens = splitIntoChunks(replyText, 3)

  for (let i = 0; i < tokens.length; i++) {
    await sleep(60)
    sendEvent(res, 'token', { index: i, text: tokens[i] })
  }

  // 4. final 事件：後端給的「權威全文」，前端應該用這個覆蓋掉自己累加的文字，
  //    確保跟後端最終定案的內容完全一致（例如中途累加有誤差時）
  sendEvent(res, 'final', {
    assistant_message: replyText,
    session_id: sessionId,
    request_id: requestId,
    input_tokens: message.length,
    output_tokens: replyText.length,
  })

  res.end()
}

const server = createServer((req, res) => {
  // 瀏覽器在真正送 POST 前，會先送一個 OPTIONS 請求問「你允不允許跨來源」，這叫 CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': CLIENT_ORIGIN,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    })
    res.end()
    return
  }

  if (req.method === 'POST' && req.url === '/chat/stream') {
    handleChatStream(req, res).catch(err => {
      console.error(err)
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
    return
  }

  res.writeHead(404)
  res.end('Not Found')
})

server.listen(PORT, () => {
  console.log(`SSE demo server listening on http://localhost:${PORT}`)
})
