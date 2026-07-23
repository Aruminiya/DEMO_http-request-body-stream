const API_URL = 'http://localhost:3001/chat/stream'

const messageInput = document.querySelector<HTMLInputElement>('#message')!
const sendButton = document.querySelector<HTMLButtonElement>('#send')!
const stageEl = document.querySelector<HTMLDivElement>('#stage')!
const outputEl = document.querySelector<HTMLDivElement>('#output')!
const eventLogEl = document.querySelector<HTMLPreElement>('#eventLog')!

function logEvent(event: string, data: unknown) {
  eventLogEl.textContent += `${event}: ${JSON.stringify(data)}\n`
  eventLogEl.scrollTop = eventLogEl.scrollHeight
}

/**
 * 這個函式就是整個範例的重點：怎麼「邊收邊讀」一個 HTTP response，
 * 而不是像平常 fetch 那樣 await res.json() 等全部到齊。
 */
async function streamChat(message: string) {
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  })

  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)

  // res.body 是一個 ReadableStream<Uint8Array>——原始 bytes 的串流。
  // getReader() 拿到一個 reader，之後靠 reader.read() 一小段一小段撈資料出來。
  const reader = res.body.getReader()

  // 收到的是 bytes，要轉成文字。{ stream: true } 很重要：
  // 因為一個中文字在 UTF-8 底下可能是 3 個 bytes，萬一剛好被切在字元中間，
  // decoder 會先記住「還沒解完的半個字」，等下一批 bytes 來再接續解碼，避免亂碼。
  const decoder = new TextDecoder()

  // buffer：還沒處理完、卡在半路的殘餘文字。
  // 一次 reader.read() 撈到的內容，不保證剛好是「一個完整事件」——
  // 可能一個事件被切成兩次 read() 才收完，也可能一次 read() 裡塞了好幾個事件。
  let buffer = ''
  let fullText = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break

    buffer += decoder.decode(value, { stream: true })

    // SSE 的格式：每個事件之間用「空行」(\n\n) 隔開。
    // 所以用 \n\n 切開 buffer，切出來的每一段就是一個「完整事件」。
    const blocks = buffer.split('\n\n')

    // 但最後一段不一定完整（後面的事件可能還沒傳完，卡在下一個 \n\n 出現之前），
    // 所以用 pop() 把最後一段留著、放回 buffer，等下一輪 read() 收到更多資料再繼續拼。
    buffer = blocks.pop() ?? ''

    for (const block of blocks) {
      if (!block.trim()) continue

      // 解析一個區塊：抓出 "event: xxx" 跟 "data: xxx" 兩行
      let eventName = ''
      let dataLine = ''
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim()
        else if (line.startsWith('data:')) dataLine = line.slice(5).trim()
      }
      if (!dataLine) continue

      const data = JSON.parse(dataLine)
      logEvent(eventName, data)

      // 依事件類型做不同事——這就是「即時渲染」的關鍵：
      // 每收到一個 token 就馬上更新畫面，不用等整個回應結束。
      if (eventName === 'progress') {
        stageEl.textContent = `狀態：${data.stage}（經過 ${data.elapsed_ms}ms）`
      } else if (eventName === 'token') {
        fullText += data.text
        outputEl.textContent = fullText
      } else if (eventName === 'final') {
        // 用後端的權威全文覆蓋一次，確保跟後端最終定案的內容完全一致
        fullText = data.assistant_message
        outputEl.textContent = fullText
        stageEl.textContent = '完成'
      } else if (eventName === 'error') {
        stageEl.textContent = `錯誤：${data.detail}`
      }
    }
  }

  // 迴圈結束後，buffer 裡可能還卡著最後一個事件（因為它後面沒有 \n\n 觸發切割了）
  if (buffer.trim()) {
    logEvent('(收尾殘餘資料)', buffer)
  }
}

async function handleSend() {
  const message = messageInput.value.trim()
  if (!message) return

  sendButton.disabled = true
  stageEl.textContent = '連線中…'
  outputEl.textContent = ''
  eventLogEl.textContent = ''

  try {
    await streamChat(message)
  } catch (err) {
    stageEl.textContent = `發生錯誤：${err instanceof Error ? err.message : String(err)}`
  } finally {
    sendButton.disabled = false
  }
}

sendButton.addEventListener('click', handleSend)
messageInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') handleSend()
})
