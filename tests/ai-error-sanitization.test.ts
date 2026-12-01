import assert from "node:assert/strict"
import test from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  AiConfigError,
  AiResponseFormatError,
  NvidiaHttpError,
  NvidiaTimeoutError,
  sanitizeAiError,
} from "../lib/ai-provider"
import { POST as analyzeRfpPost } from "../app/api/analyze-rfp/route"
import { ScopeErrorCard } from "../components/scope-workspace"

const FORBIDDEN_PATTERNS = [
  /nvidia/i,
  /\bnim\b/i,
  /minimax/i,
  /NVIDIA_API_KEY/i,
  /GEMINI_API_KEY/i,
  /\.env/i,
  /\b429\b/,
  /\b503\b/,
  /\b504\b/,
  /\b500\b/,
  /HTTP \d+/i,
  /rawResponse/i,
  /at \w+ \(/i, // stack trace frame
]

function assertSanitizedMessage(msg: string) {
  assert.ok(msg.trim().length > 0, "Sanitized message must be non-empty")
  for (const pat of FORBIDDEN_PATTERNS) {
    assert.ok(!pat.test(msg), `Message "${msg}" leaked forbidden pattern ${pat}`)
  }
}

test("AI error sanitization and Scope retry behavior", async (t) => {
  await t.test("1. 429 and 503 map to 'temporarily busy'", () => {
    const res429 = sanitizeAiError(new NvidiaHttpError(429, "Too Many Requests", "NVIDIA rate limit exceeded"))
    assert.equal(res429.category, "BUSY")
    assert.equal(res429.userMessage, "AI service is temporarily busy. Please try again shortly.")
    assertSanitizedMessage(res429.userMessage)

    const res503 = sanitizeAiError(new NvidiaHttpError(503, "Service Unavailable", "Upstream NIM busy"))
    assert.equal(res503.category, "BUSY")
    assert.equal(res503.userMessage, "AI service is temporarily busy. Please try again shortly.")
    assertSanitizedMessage(res503.userMessage)
  })

  await t.test("2. timeout maps to timeout message", () => {
    const resTimeout = sanitizeAiError(new NvidiaTimeoutError(60000))
    assert.equal(resTimeout.category, "TIMEOUT")
    assert.equal(resTimeout.userMessage, "AI analysis timed out. Please try again shortly.")
    assertSanitizedMessage(resTimeout.userMessage)
  })

  await t.test("3. network failure maps to connection message", () => {
    const resNet = sanitizeAiError(new Error("fetch failed: ECONNRESET integrate.api.nvidia.com"))
    assert.equal(resNet.category, "NETWORK")
    assert.equal(
      resNet.userMessage,
      "Could not reach the AI service due to a network error. Please check your connection and retry."
    )
    assertSanitizedMessage(resNet.userMessage)
  })

  await t.test("4. missing API configuration maps cleanly without naming env vars", () => {
    const resConfig1 = sanitizeAiError(new AiConfigError())
    assert.equal(resConfig1.category, "NOT_CONFIGURED")
    assert.equal(resConfig1.userMessage, "AI service is not configured. Please contact your administrator.")
    assertSanitizedMessage(resConfig1.userMessage)

    const resConfig2 = sanitizeAiError(new Error("NVIDIA_API_KEY environment variable is not configured."))
    assert.equal(resConfig2.category, "NOT_CONFIGURED")
    assert.equal(resConfig2.userMessage, "AI service is not configured. Please contact your administrator.")
    assertSanitizedMessage(resConfig2.userMessage)
  })

  await t.test("5. malformed JSON maps to processing failure", () => {
    const resSyntax = sanitizeAiError(new SyntaxError("Unexpected token '<' in JSON"))
    assert.equal(resSyntax.category, "INVALID_RESPONSE")
    assert.equal(resSyntax.userMessage, "AI returned a response that could not be processed. Please try again.")
    assertSanitizedMessage(resSyntax.userMessage)

    const resFmt = sanitizeAiError(new AiResponseFormatError("empty content"))
    assert.equal(resFmt.category, "INVALID_RESPONSE")
    assertSanitizedMessage(resFmt.userMessage)
  })

  await t.test("6. unexpected error maps to generic safe message", () => {
    const resUnexpected = sanitizeAiError(
      new Error("NVIDIA NIM HTTP 400: minimaxai/minimax-m3.1-flash rejected prompt at handler.ts:42")
    )
    assert.equal(resUnexpected.category, "UNEXPECTED")
    assert.equal(resUnexpected.userMessage, "AI analysis could not be completed right now. Please try again.")
    assertSanitizedMessage(resUnexpected.userMessage)
  })

  await t.test("7. API error response payload leaks no provider/model/key/rawResponse/prompt/stack", async () => {
    const prevKey = process.env.NVIDIA_API_KEY
    delete process.env.NVIDIA_API_KEY

    try {
      const fd = new FormData()
      fd.append("text", "Build a secure portal with at least fifty characters of requirements text.")
      const req = new Request("http://localhost:3000/api/analyze-rfp", {
        method: "POST",
        body: fd,
      })

      const res = await analyzeRfpPost(req)
      const json = await res.json()
      const serialized = JSON.stringify(json)

      assert.equal(json.success, false)
      assert.equal(json.rawResponse, undefined)
      assert.equal(json.error, "AI service is not configured. Please contact your administrator.")
      assertSanitizedMessage(serialized)
    } finally {
      if (prevKey !== undefined) process.env.NVIDIA_API_KEY = prevKey
    }
  })

  await t.test("8-10. ScopeErrorCard renders persistent retry UI, disables during retry, and indicates preserved analysis", () => {
    const htmlWithExisting = renderToStaticMarkup(
      React.createElement(ScopeErrorCard, {
        errorMessage: "AI service is temporarily busy. Please try again shortly.",
        onRetry: () => {},
        retrying: false,
        canRetry: true,
        hasExistingAnalysis: true,
      })
    )

    assert.ok(htmlWithExisting.includes("AI service is temporarily busy. Please try again shortly."))
    assert.ok(htmlWithExisting.includes("Retry Analysis"))
    assert.ok(
      htmlWithExisting.includes("Your previous successful analysis and source requirements remain preserved below.")
    )

    // During active retry, button is disabled and shows Retrying… to prevent concurrent retries
    const htmlRetrying = renderToStaticMarkup(
      React.createElement(ScopeErrorCard, {
        errorMessage: "AI service is temporarily busy. Please try again shortly.",
        onRetry: () => {},
        retrying: true,
        canRetry: true,
        hasExistingAnalysis: true,
      })
    )
    assert.ok(htmlRetrying.includes("disabled"))
    assert.ok(htmlRetrying.includes("Retrying"))
  })
})
