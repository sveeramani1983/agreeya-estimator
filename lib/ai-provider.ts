// Shared NVIDIA NIM AI provider with streaming, timeout, retry, and secret redaction.

export const NVIDIA_API_URL = "https://integrate.api.nvidia.com/v1/chat/completions"
export const NVIDIA_MODEL_ID = "minimaxai/minimax-m3.1-flash"
export const NVIDIA_TIMEOUT_MS = 60_000 // 60 seconds initial / stall timeout per attempt
export const NVIDIA_MAX_TOTAL_ATTEMPT_MS = 180_000 // 180 seconds hard ceiling per attempt while actively streaming
export const NVIDIA_MAX_ATTEMPTS = 2 // Initial attempt + 1 retry
export const NVIDIA_RETRY_BACKOFF_MS = 2_000 // 2 seconds backoff before retry
export const NVIDIA_MAX_TOKENS = 8192
export const TRANSIENT_HTTP_STATUSES = new Set([429, 500, 502, 503, 504])

export class NvidiaTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`NVIDIA NIM request timed out after ${timeoutMs}ms`)
    this.name = "NvidiaTimeoutError"
  }
}

export class NvidiaHttpError extends Error {
  status: number
  statusText: string

  constructor(status: number, statusText: string, detailMessage: string) {
    super(`NVIDIA NIM HTTP ${status} (${statusText}): ${detailMessage}`)
    this.name = "NvidiaHttpError"
    this.status = status
    this.statusText = statusText
  }
}

export class AiConfigError extends Error {
  constructor(message = "AI provider configuration missing") {
    super(message)
    this.name = "AiConfigError"
  }
}

export class AiResponseFormatError extends Error {
  constructor(message = "AI response format invalid") {
    super(message)
    this.name = "AiResponseFormatError"
  }
}

export type SafeAiErrorCategory =
  | "BUSY"
  | "TIMEOUT"
  | "NETWORK"
  | "NOT_CONFIGURED"
  | "INVALID_RESPONSE"
  | "UNEXPECTED"

export function sanitizeAiError(err: unknown): {
  category: SafeAiErrorCategory
  userMessage: string
  httpStatus: number
} {
  if (err instanceof AiConfigError) {
    return {
      category: "NOT_CONFIGURED",
      userMessage: "AI service is not configured. Please contact your administrator.",
      httpStatus: 503,
    }
  }

  const rawMsg = err instanceof Error ? err.message : String(err)
  if (/environment variable is not configured|api key not configured/i.test(rawMsg)) {
    return {
      category: "NOT_CONFIGURED",
      userMessage: "AI service is not configured. Please contact your administrator.",
      httpStatus: 503,
    }
  }

  if (
    err instanceof AiResponseFormatError ||
    err instanceof SyntaxError ||
    /invalid response format|empty message content|empty content/i.test(rawMsg)
  ) {
    return {
      category: "INVALID_RESPONSE",
      userMessage: "AI returned a response that could not be processed. Please try again.",
      httpStatus: 502,
    }
  }

  const classified = classifyNvidiaError(err)

  if (classified.category === "TIMEOUT") {
    return {
      category: "TIMEOUT",
      userMessage: "AI analysis timed out. Please try again shortly.",
      httpStatus: 504,
    }
  }

  if (classified.category === "HTTP_TRANSIENT") {
    return {
      category: "BUSY",
      userMessage: "AI service is temporarily busy. Please try again shortly.",
      httpStatus: classified.httpStatus === 429 ? 429 : 503,
    }
  }

  if (classified.category === "NETWORK_TRANSIENT") {
    return {
      category: "NETWORK",
      userMessage: "Could not reach the AI service due to a network error. Please check your connection and retry.",
      httpStatus: 503,
    }
  }

  return {
    category: "UNEXPECTED",
    userMessage: "AI analysis could not be completed right now. Please try again.",
    httpStatus: 500,
  }
}

export function redactSecrets(text: string): string {
  let safe = text
  const nvidiaKey = process.env.NVIDIA_API_KEY
  if (nvidiaKey) {
    safe = safe.split(nvidiaKey).join("[REDACTED]")
  }
  const geminiKey = process.env.GEMINI_API_KEY
  if (geminiKey) {
    safe = safe.split(geminiKey).join("[REDACTED]")
  }
  return safe
}

export function classifyNvidiaError(err: unknown): {
  category: "TIMEOUT" | "HTTP_TRANSIENT" | "NETWORK_TRANSIENT" | "NVIDIA_API_ERROR"
  httpStatus: number | null
  statusText: string | null
  isTransient: boolean
  message: string
} {
  const rawMessage = err instanceof Error ? err.message : String(err)
  const safeMessage = redactSecrets(rawMessage)
  const errName = err instanceof Error ? err.name : "UnknownError"

  const isTimeout =
    err instanceof NvidiaTimeoutError ||
    errName === "AbortError" ||
    /timed out|aborted/i.test(safeMessage)

  if (isTimeout) {
    return {
      category: "TIMEOUT",
      httpStatus: null,
      statusText: null,
      isTransient: true,
      message: safeMessage,
    }
  }

  if (err instanceof NvidiaHttpError) {
    const isTransient = TRANSIENT_HTTP_STATUSES.has(err.status)
    return {
      category: isTransient ? "HTTP_TRANSIENT" : "NVIDIA_API_ERROR",
      httpStatus: err.status,
      statusText: err.statusText,
      isTransient,
      message: safeMessage,
    }
  }

  if (/fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i.test(safeMessage)) {
    return {
      category: "NETWORK_TRANSIENT",
      httpStatus: null,
      statusText: null,
      isTransient: true,
      message: safeMessage,
    }
  }

  return {
    category: "NVIDIA_API_ERROR",
    httpStatus: null,
    statusText: null,
    isTransient: false,
    message: safeMessage,
  }
}

export type UsageSource = "provider" | "estimated" | "unavailable"

export interface NvidiaUsageMetadata {
  inputTokens: number | null
  outputTokens: number | null
  totalTokens: number | null
}

export interface NvidiaCallResult {
  text: string
  usage: NvidiaUsageMetadata
  usageSource: UsageSource
  provider: string
  model: string
  elapsedMs: number
  attempts: number
}

export class NvidiaRetryFailureError extends Error {
  attempts: number
  elapsedMs: number
  causeError: unknown

  constructor(message: string, attempts: number, elapsedMs: number, causeError: unknown) {
    super(message)
    this.name = "NvidiaRetryFailureError"
    this.attempts = attempts
    this.elapsedMs = elapsedMs
    this.causeError = causeError
  }
}

export function extractProviderUsage(rawUsage: unknown): {
  usage: NvidiaUsageMetadata
  usageSource: UsageSource
} {
  if (!rawUsage || typeof rawUsage !== "object") {
    return {
      usage: { inputTokens: null, outputTokens: null, totalTokens: null },
      usageSource: "unavailable",
    }
  }
  const obj = rawUsage as Record<string, unknown>
  const prompt = typeof obj.prompt_tokens === "number" && Number.isFinite(obj.prompt_tokens) && obj.prompt_tokens >= 0
    ? Math.round(obj.prompt_tokens)
    : null
  const completion = typeof obj.completion_tokens === "number" && Number.isFinite(obj.completion_tokens) && obj.completion_tokens >= 0
    ? Math.round(obj.completion_tokens)
    : null
  const rawTotal = typeof obj.total_tokens === "number" && Number.isFinite(obj.total_tokens) && obj.total_tokens >= 0
    ? Math.round(obj.total_tokens)
    : null
  const total = rawTotal ?? (prompt !== null && completion !== null ? prompt + completion : null)

  if (prompt === null && completion === null && total === null) {
    return {
      usage: { inputTokens: null, outputTokens: null, totalTokens: null },
      usageSource: "unavailable",
    }
  }

  return {
    usage: { inputTokens: prompt, outputTokens: completion, totalTokens: total },
    usageSource: "provider",
  }
}

export async function callNvidiaWithTimeoutMetadata(
  apiKey: string,
  promptText: string,
  options?:
    | {
        systemPrompt?: string
        timeoutMs?: number
        maxTokens?: number
        temperature?: number
      }
    | number
): Promise<NvidiaCallResult> {
  const startedAt = Date.now()
  const opts = typeof options === "number" ? { timeoutMs: options } : options
  const timeoutMs = opts?.timeoutMs ?? NVIDIA_TIMEOUT_MS
  const maxTokens = opts?.maxTokens ?? NVIDIA_MAX_TOKENS
  const temperature = opts?.temperature ?? 0.2
  const systemPrompt =
    opts?.systemPrompt ??
    "You are an expert software delivery consultant. Keep internal reasoning brief and output ONLY valid JSON matching the requested schema."

  const controller = new AbortController()
  let stallTimer: ReturnType<typeof setTimeout> | null = null
  let hardTimer: ReturnType<typeof setTimeout> | null = null

  let rejectTimeout: ((err: Error) => void) | null = null

  const resetStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer)
    stallTimer = setTimeout(() => {
      controller.abort()
      if (rejectTimeout) rejectTimeout(new NvidiaTimeoutError(timeoutMs))
    }, timeoutMs)
  }

  const timeoutPromise = new Promise<never>((_, reject) => {
    rejectTimeout = reject
    resetStallTimer()
    hardTimer = setTimeout(() => {
      controller.abort()
      reject(new NvidiaTimeoutError(NVIDIA_MAX_TOTAL_ATTEMPT_MS))
    }, NVIDIA_MAX_TOTAL_ATTEMPT_MS)
  })

  const requestPromise = (async () => {
    const response = await fetch(NVIDIA_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
      },
      body: JSON.stringify({
        model: NVIDIA_MODEL_ID,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: promptText },
        ],
        temperature,
        top_p: 0.95,
        max_tokens: maxTokens,
        chat_template_kwargs: {
          enable_thinking: false,
          thinking: false,
        },
        stream: true,
        stream_options: {
          include_usage: true,
        },
      }),
      signal: controller.signal,
    })

    resetStallTimer()

    if (!response.ok) {
      let detail = response.statusText || "Request failed"
      try {
        const errBody = await response.text()
        if (errBody) {
          try {
            const parsed = JSON.parse(errBody)
            detail =
              parsed?.error?.message ||
              parsed?.detail ||
              parsed?.message ||
              errBody.slice(0, 300)
          } catch {
            detail = errBody.slice(0, 300)
          }
        }
      } catch {
        // Ignore body read error on non-OK response
      }
      throw new NvidiaHttpError(response.status, response.statusText, detail)
    }

    const contentType = response.headers.get("content-type") || ""
    if (!contentType.includes("text/event-stream") || !response.body) {
      const data = await response.json()
      const content = data?.choices?.[0]?.message?.content
      if (typeof content !== "string" || !content.trim()) {
        const finishReason = data?.choices?.[0]?.finish_reason ?? "unknown"
        throw new Error(`NVIDIA NIM returned empty message content (finish_reason=${finishReason})`)
      }
      const { usage, usageSource } = extractProviderUsage(data?.usage)
      return {
        text: content,
        usage,
        usageSource,
        provider: "nvidia-nim",
        model: NVIDIA_MODEL_ID,
        elapsedMs: Date.now() - startedAt,
        attempts: 1,
      }
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    let contentText = ""
    let finishReason = "unknown"
    let rawUsage: unknown = null

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      resetStallTimer()

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""

      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line.startsWith("data:")) continue
        const payload = line.slice(5).trim()
        if (!payload || payload === "[DONE]") continue
        try {
          const parsed = JSON.parse(payload)
          if (parsed?.usage && typeof parsed.usage === "object") {
            rawUsage = parsed.usage
          }
          const choice = parsed?.choices?.[0]
          if (choice?.finish_reason) {
            finishReason = choice.finish_reason
          }
          const deltaContent = choice?.delta?.content
          if (typeof deltaContent === "string") {
            contentText += deltaContent
          }
        } catch {
          // Ignore partial SSE line parse error
        }
      }
    }

    if (!contentText.trim()) {
      throw new Error(`NVIDIA NIM stream completed with empty content (finish_reason=${finishReason})`)
    }

    const { usage, usageSource } = extractProviderUsage(rawUsage)
    return {
      text: contentText,
      usage,
      usageSource,
      provider: "nvidia-nim",
      model: NVIDIA_MODEL_ID,
      elapsedMs: Date.now() - startedAt,
      attempts: 1,
    }
  })()

  try {
    return await Promise.race([requestPromise, timeoutPromise])
  } finally {
    if (stallTimer) clearTimeout(stallTimer)
    if (hardTimer) clearTimeout(hardTimer)
  }
}

export async function callNvidiaWithTimeout(
  apiKey: string,
  promptText: string,
  options?:
    | {
        systemPrompt?: string
        timeoutMs?: number
        maxTokens?: number
        temperature?: number
      }
    | number
): Promise<string> {
  const res = await callNvidiaWithTimeoutMetadata(apiKey, promptText, options)
  return res.text
}

export async function callNvidiaWithRetryMetadata(
  promptText: string,
  options?: {
    systemPrompt?: string
    timeoutMs?: number
    maxTokens?: number
    temperature?: number
    maxAttempts?: number
    retryBackoffMs?: number
  }
): Promise<NvidiaCallResult> {
  const apiKey = process.env.NVIDIA_API_KEY?.trim()
  if (!apiKey) {
    throw new AiConfigError()
  }

  const startedAt = Date.now()
  const maxAttempts = options?.maxAttempts ?? NVIDIA_MAX_ATTEMPTS
  const retryBackoffMs = options?.retryBackoffMs ?? NVIDIA_RETRY_BACKOFF_MS

  let lastError: unknown = null
  let attemptsDone = 0

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attemptsDone = attempt
    try {
      console.log(`[NVIDIA NIM] Attempt ${attempt}/${maxAttempts} starting...`)
      const res = await callNvidiaWithTimeoutMetadata(apiKey, promptText, options)
      console.log(`[NVIDIA NIM] Attempt ${attempt} succeeded (${res.text.length} chars)`)
      return {
        ...res,
        elapsedMs: Date.now() - startedAt,
        attempts: attempt,
      }
    } catch (err: unknown) {
      lastError = err
      const classified = classifyNvidiaError(err)
      console.error(
        `[NVIDIA NIM] Attempt ${attempt}/${maxAttempts} failed: [${classified.category}] ${classified.message}`
      )

      if (attempt < maxAttempts && classified.isTransient) {
        console.log(`[NVIDIA NIM] Retrying in ${retryBackoffMs}ms...`)
        await new Promise((resolve) => setTimeout(resolve, retryBackoffMs))
        continue
      }
      break
    }
  }

  const finalClassified = classifyNvidiaError(lastError)
  throw new NvidiaRetryFailureError(
    `NVIDIA NIM call failed after ${attemptsDone} attempts: [${finalClassified.category}] ${finalClassified.message}`,
    attemptsDone,
    Date.now() - startedAt,
    lastError
  )
}

export async function callNvidiaWithRetry(
  promptText: string,
  options?: {
    systemPrompt?: string
    timeoutMs?: number
    maxTokens?: number
    temperature?: number
    maxAttempts?: number
    retryBackoffMs?: number
  }
): Promise<string> {
  const res = await callNvidiaWithRetryMetadata(promptText, options)
  return res.text
}

export function extractCleanJson(responseText: string): string {
  const stripped = responseText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim()

  const firstBrace = stripped.indexOf("{")
  const lastBrace = stripped.lastIndexOf("}")

  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    return stripped.slice(firstBrace, lastBrace + 1)
  }

  return stripped
}
