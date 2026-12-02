import { getDb } from "@/lib/db"
import {
  NVIDIA_MODEL_ID,
  NVIDIA_TIMEOUT_MS,
  NVIDIA_MAX_ATTEMPTS,
  NVIDIA_RETRY_BACKOFF_MS,
  AiConfigError,
  AiResponseFormatError,
  callNvidiaWithTimeoutMetadata,
  classifyNvidiaError,
  sanitizeAiError,
  extractCleanJson,
  type NvidiaCallResult,
} from "@/lib/ai-provider"
import { recordAiUsageEvent } from "@/lib/actions"

const MAX_FILE_SIZE = 10 * 1024 * 1024 // 10 MB
const MAX_TEXT_LENGTH = 25000

interface LibraryComponentRow {
  id: string
  category: string | null
  component_name: string
  description: string | null
  complexity: "simple" | "medium" | "complex" | "very_complex" | "spike"
  story_points: number
  base_hours: number
}

const VALID_WBS_CATEGORIES = new Set([
  "User Story",
  "Frontend",
  "Backend",
  "Integration",
  "Data/Analytics",
  "Infrastructure",
  "Security",
  "Mobile",
  "Other",
])

const CUSTOM_COMPLEXITY_DEFAULTS: Record<
  "simple" | "medium" | "complex" | "very_complex" | "spike",
  { sp: number; hrs: number }
> = {
  simple:       { sp: 2,  hrs: 8  },
  medium:       { sp: 5,  hrs: 20 },
  complex:      { sp: 13, hrs: 52 },
  very_complex: { sp: 21, hrs: 84 },
  spike:        { sp: 0,  hrs: 0  },
}

const VALID_FIBONACCI_SP = new Set([0.5, 1, 2, 3, 5, 8, 13, 21])
const HRS_PER_SP = 4

// ── PDF extraction via pdfjs-dist (legacy build, no worker) ───────────────────

async function extractTextFromPDF(buffer: Buffer): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pdfjsLib = require("pdfjs-dist/legacy/build/pdf.js")

  const uint8Array = new Uint8Array(buffer)
  const loadingTask = pdfjsLib.getDocument({
    data: uint8Array,
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: true,
    verbosity: 0,
  })

  const pdf = await loadingTask.promise
  console.log("[RFP] PDF pages:", pdf.numPages)

  const parts: string[] = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i)
    const content = await page.getTextContent()
    const pageText = content.items
      .filter((item: any) => "str" in item)
      .map((item: any) => item.str)
      .join(" ")
    parts.push(pageText)
  }

  return parts.join("\n")
}

// ── Gemini prompt ─────────────────────────────────────────────────────────────

const buildPrompt = (text: string, libraryItems: LibraryComponentRow[]) => {
  const libraryCatalogJson = JSON.stringify(
    libraryItems.map((item) => ({
      id: item.id,
      componentName: item.component_name,
      category: item.category || "Other",
      description: item.description || "",
      complexity: item.complexity,
      storyPoints: item.story_points,
      baseHours: item.base_hours,
    })),
    null,
    2
  )

  return `
You are an expert software delivery consultant analyzing an RFP (Request for Proposal) document.

Analyze the following RFP and return a JSON response with this exact structure:

{
  "projectTitle": "string",
  "clientName": "string",
  "projectType": "string",
  "summary": "string (2-3 sentence overview)",
  "timeline": {
    "submissionDeadline": "string or null",
    "projectStartDate": "string or null",
    "projectDuration": "string or null",
    "keyMilestones": ["string"]
  },
  "budget": {
    "estimatedValue": "string or null",
    "budgetRange": "string or null",
    "contractType": "string (Fixed/T&M/Hybrid/Unknown)"
  },
  "requirements": [
    {
      "id": "REQ-001",
      "title": "string",
      "description": "string",
      "type": "functional|non-functional|compliance|technical",
      "priority": "must-have|should-have|nice-to-have",
      "complexity": "simple|medium|complex|very-complex"
    }
  ],
  "technicalRequirements": [
    { "category": "string", "requirement": "string" }
  ],
  "complianceRequirements": [
    { "standard": "string", "description": "string", "mandatory": true }
  ],
  "evaluationCriteria": [
    { "criterion": "string", "weight": "string or null", "description": "string" }
  ],
  "redFlags": [
    { "severity": "high|medium|low", "title": "string", "description": "string", "recommendation": "string" }
  ],
  "opportunities": [
    { "title": "string", "description": "string" }
  ],
  "suggestedWBS": [
    {
      "source": "library|custom",
      "libraryComponentId": "string (exact id from Component Library when source is 'library', or null when source is 'custom')",
      "category": "Frontend|Backend|Integration|Data/Analytics|Infrastructure|Security|Mobile|User Story|Other",
      "componentName": "string",
      "description": "string",
      "complexity": "simple|medium|complex|very_complex|spike",
      "storyPoints": 5,
      "baseHours": 20,
      "confidence": "high|medium|low|spike",
      "sourceRequirementIds": ["REQ-001"],
      "rationale": "string"
    }
  ],
  "bidRecommendation": {
    "recommendation": "pursue|caution|no-bid",
    "score": 75,
    "rationale": "string",
    "keyRisks": ["string"],
    "keyStrengths": ["string"]
  },
  "questionsForClient": [
    { "category": "string", "question": "string", "importance": "critical|important|nice-to-know" }
  ]
}

Current Component Library (prefer matching RFP requirements to these entries):
${libraryCatalogJson}

Rules:
- Return ONLY valid JSON, no markdown, no explanation
- If information is not found, use null
- For suggestedWBS:
  1. Prefer matching RFP requirements to existing Component Library entries above rather than inventing new components.
  2. When a Component Library entry reasonably matches an RFP requirement, set "source": "library", set "libraryComponentId" to that entry's exact "id", and preserve the library entry's exact "componentName", "category", "description", "complexity", "storyPoints", and "baseHours" without inventing alternative estimates.
  3. Only create a custom component ("source": "custom", "libraryComponentId": null) when no reasonable Component Library entry matches the requirement.
  4. For custom components ("source": "custom"):
     - Use only allowed categories: Frontend, Backend, Integration, Data/Analytics, Infrastructure, Security, Mobile, User Story, Other (use "Data/Analytics", never "Data").
     - Use only Fibonacci storyPoints: 1, 2, 3, 5, 8, 13, 21 (or 0 for spike).
     - Align complexity, storyPoints, and baseHours with the estimator rules (1 SP = 4 hours): Simple = 2 SP / 8 baseHours, Medium = 5 SP / 20 baseHours, Complex = 13 SP / 52 baseHours, Very Complex (very_complex) = 21 SP / 84 baseHours, Spike = 0 SP / 0 baseHours (with confidence = "spike").
  5. Traceability:
     - Every suggestedWBS component MUST include "sourceRequirementIds" referencing one or more exact requirement "id" values (e.g. "REQ-001") from the "requirements" array above.
     - Only use requirement IDs that actually appear in "requirements"; never invent requirement IDs.
     - If a legitimate cross-cutting component cannot be tied to a single requirement, set "sourceRequirementIds": [] and explicitly label "rationale" as a cross-cutting technical need.
- Identify at least 3 red flags if any exist
- Generate at least 5 clarifying questions

RFP Document:
${text}
`
}

const MAX_RATIONALE_LENGTH = 500

function normalizeTraceability(
  raw: any,
  validReqIdMap: Map<string, string>
): { sourceRequirementIds: string[]; rationale: string } {
  const rawList = Array.isArray(raw?.sourceRequirementIds) ? raw.sourceRequirementIds : []
  const seen = new Set<string>()
  const sourceRequirementIds: string[] = []

  for (const entry of rawList) {
    if (typeof entry !== "string") continue
    const trimmed = entry.trim()
    if (!trimmed) continue
    const canonical = validReqIdMap.get(trimmed.toUpperCase())
    if (!canonical || seen.has(canonical)) continue
    seen.add(canonical)
    sourceRequirementIds.push(canonical)
  }

  let rationale =
    typeof raw?.rationale === "string"
      ? raw.rationale.trim().replace(/\s+/g, " ").slice(0, MAX_RATIONALE_LENGTH)
      : ""

  if (sourceRequirementIds.length === 0 && !rationale) {
    rationale = "Cross-cutting technical need."
  }

  return { sourceRequirementIds, rationale }
}

export function reconcileSuggestedWBS(
  rawWbs: any[],
  libraryItems: LibraryComponentRow[],
  rawRequirements?: any[]
) {
  if (!Array.isArray(rawWbs)) return []

  const validReqIdMap = new Map<string, string>()
  if (Array.isArray(rawRequirements)) {
    for (const req of rawRequirements) {
      if (typeof req?.id !== "string") continue
      const trimmed = req.id.trim()
      if (/^REQ-\d+$/i.test(trimmed)) {
        validReqIdMap.set(trimmed.toUpperCase(), trimmed)
      }
    }
  }

  const libById = new Map<string, LibraryComponentRow>()
  const libByName = new Map<string, LibraryComponentRow>()

  for (const item of libraryItems) {
    libById.set(item.id, item)
    libByName.set(item.component_name.trim().toLowerCase(), item)
  }

  return rawWbs.map((raw) => {
    const candidateId = typeof raw?.libraryComponentId === "string" ? raw.libraryComponentId.trim() : ""
    const candidateName = typeof raw?.componentName === "string" ? raw.componentName.trim().toLowerCase() : ""

    const matchedLib =
      (candidateId ? libById.get(candidateId) : undefined) ??
      (candidateName ? libByName.get(candidateName) : undefined)

    const validConfidences = new Set(["high", "medium", "low", "spike"])
    const { sourceRequirementIds, rationale } = normalizeTraceability(raw, validReqIdMap)

    if (matchedLib) {
      const libComplexity = matchedLib.complexity || "medium"
      const confidence =
        libComplexity === "spike"
          ? "spike"
          : validConfidences.has(raw?.confidence) && raw.confidence !== "spike"
          ? raw.confidence
          : "medium"

      return {
        source: "library" as const,
        libraryComponentId: matchedLib.id,
        category: matchedLib.category || "Other",
        componentName: matchedLib.component_name,
        description: matchedLib.description || raw?.description || "",
        complexity: libComplexity,
        storyPoints: matchedLib.story_points,
        baseHours: matchedLib.base_hours,
        confidence,
        sourceRequirementIds,
        rationale,
      }
    }

    // Custom AI-generated item: align with WBSWorkspace estimator rules
    const normalizedComplexityRaw =
      typeof raw?.complexity === "string" ? raw.complexity.trim().toLowerCase().replace("-", "_") : "medium"
    const complexity = (
      normalizedComplexityRaw in CUSTOM_COMPLEXITY_DEFAULTS ? normalizedComplexityRaw : "medium"
    ) as keyof typeof CUSTOM_COMPLEXITY_DEFAULTS

    const rawCategory = typeof raw?.category === "string" ? raw.category.trim() : "Other"
    const normalizedCategory =
      rawCategory === "Data"
        ? "Data/Analytics"
        : VALID_WBS_CATEGORIES.has(rawCategory)
        ? rawCategory
        : "Other"

    let storyPoints: number
    let baseHours: number

    if (complexity === "spike") {
      storyPoints = 0
      baseHours = 0
    } else {
      const defaults = CUSTOM_COMPLEXITY_DEFAULTS[complexity]
      const parsedSp = Number(raw?.storyPoints)
      storyPoints = VALID_FIBONACCI_SP.has(parsedSp) ? parsedSp : defaults.sp
      // Always follow estimator's 1 SP = 4 hrs rule for custom items (matching defaults: 8, 20, 52, 84)
      baseHours = storyPoints === defaults.sp ? defaults.hrs : storyPoints * HRS_PER_SP
    }

    const confidence =
      complexity === "spike"
        ? "spike"
        : validConfidences.has(raw?.confidence) && raw.confidence !== "spike"
        ? raw.confidence
        : "medium"

    return {
      source: "custom" as const,
      libraryComponentId: null,
      category: normalizedCategory,
      componentName: typeof raw?.componentName === "string" && raw.componentName.trim() ? raw.componentName.trim() : "Custom Component",
      description: typeof raw?.description === "string" ? raw.description : "",
      complexity,
      storyPoints,
      baseHours,
      confidence,
      sourceRequirementIds,
      rationale,
    }
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// ── Route handler ─────────────────────────────────────────────────────────────

export async function POST(request: Request) {
  // Step 1 — Verify API key (never log the key or its prefix)
  const nvidiaApiKey = process.env.NVIDIA_API_KEY?.trim()
  console.log("[RFP] NVIDIA_API_KEY configured:", !!nvidiaApiKey)

  if (!nvidiaApiKey) {
    const safe = sanitizeAiError(new AiConfigError())
    console.error("[RFP] AI provider configuration missing")
    return Response.json(
      { success: false, error: safe.userMessage, errorCategory: safe.category },
      { status: safe.httpStatus }
    )
  }

  // Step 2 — Parse form data
  let extractedText = ""
  let rawPastedText: string | null = null
  let filename = "pasted-text.txt"
  let fileSize = 0
  let projectId: string | null = null

  try {
    const formData = await request.formData()
    console.log("[RFP] Form data keys:", [...formData.keys()])

    const file = formData.get("file") as File | null
    const pastedText = formData.get("text") as string | null
    const rawProjectId = formData.get("projectId")
    if (typeof rawProjectId === "string" && rawProjectId.trim()) {
      projectId = rawProjectId.trim()
    }

    console.log("[RFP] File received:", file?.name, file?.size)
    console.log("[RFP] Text received length:", pastedText?.length)

    if (pastedText && pastedText.trim().length > 10) {
      rawPastedText = pastedText
      extractedText = pastedText.trim()
      filename = "pasted-text.txt"
      fileSize = new TextEncoder().encode(extractedText).length
      console.log("[RFP] Using pasted text, length:", extractedText.length)
    } else if (file && file.size > 0) {
      if (file.size > MAX_FILE_SIZE) {
        return Response.json(
          { success: false, error: "File exceeds 10 MB limit" },
          { status: 413 }
        )
      }

      filename = file.name
      fileSize = file.size
      const buffer = Buffer.from(await file.arrayBuffer())
      console.log("[RFP] File buffer size:", buffer.length)

      const lowerName = file.name.toLowerCase()

      if (lowerName.endsWith(".txt")) {
        extractedText = buffer.toString("utf-8")
      } else if (lowerName.endsWith(".pdf")) {
        try {
          extractedText = await extractTextFromPDF(buffer)
        } catch (pdfErr) {
          console.error("[RFP] PDF extraction error:", pdfErr)
          return Response.json(
            {
              success: false,
              error: "PDF text extraction failed. Please copy and paste the RFP text instead.",
              suggestion: "paste",
            },
            { status: 422 }
          )
        }
      } else if (lowerName.endsWith(".docx") || lowerName.endsWith(".doc")) {
        try {
          const mammoth = await import("mammoth")
          const result = await mammoth.extractRawText({ buffer })
          extractedText = result.value
        } catch (docxErr) {
          console.error("[RFP] DOCX extraction error:", docxErr)
          return Response.json(
            {
              success: false,
              error: "DOCX extraction failed. Please copy and paste the text instead.",
              suggestion: "paste",
            },
            { status: 422 }
          )
        }
      } else {
        return Response.json(
          { success: false, error: "Unsupported file type. Use PDF, DOCX, or TXT." },
          { status: 400 }
        )
      }
    } else {
      return Response.json(
        { success: false, error: "No content provided. Please upload a file or paste text." },
        { status: 400 }
      )
    }
  } catch (formErr) {
    console.error("[RFP] Form parsing error:", formErr)
    return Response.json(
      {
        success: false,
        error: "Failed to read form data: " + (formErr instanceof Error ? formErr.message : "Unknown"),
      },
      { status: 400 }
    )
  }

  // Step 3 — Validate extracted text
  if (!extractedText || extractedText.trim().length < 20) {
    return Response.json(
      {
        success: false,
        error: "No readable text found. Please paste the RFP content directly.",
        suggestion: "paste",
      },
      { status: 422 }
    )
  }

  console.log("[RFP] Extracted text length:", extractedText.length)

  // Step 4 — Load current Component Library & Call NVIDIA NIM
  const truncated = extractedText.length > MAX_TEXT_LENGTH
  const truncatedText = extractedText.slice(0, MAX_TEXT_LENGTH)

  let libraryItems: LibraryComponentRow[] = []
  try {
    const db = getDb()
    libraryItems = db
      .prepare(
        "SELECT id, category, component_name, description, complexity, story_points, base_hours FROM component_library ORDER BY category, component_name"
      )
      .all() as LibraryComponentRow[]
  } catch (dbErr) {
    console.warn("[RFP] Failed to load component_library:", dbErr)
  }

  const batchStart = Date.now()
  try {
    const promptText = buildPrompt(truncatedText, libraryItems)
    let responseText = ""
    let aiResult: NvidiaCallResult | null = null
    let attemptsUsed = 0

    for (let attempt = 1; attempt <= NVIDIA_MAX_ATTEMPTS; attempt++) {
      attemptsUsed = attempt
      const attemptStart = Date.now()
      console.log(
        `[RFP] Sending to NVIDIA NIM (${NVIDIA_MODEL_ID}, attempt ${attempt}/${NVIDIA_MAX_ATTEMPTS}, timeout ${NVIDIA_TIMEOUT_MS}ms), text length: ${truncatedText.length}, library items: ${libraryItems.length}`
      )

      try {
        aiResult = await callNvidiaWithTimeoutMetadata(nvidiaApiKey, promptText, NVIDIA_TIMEOUT_MS)
        responseText = aiResult.text
        const elapsedMs = Date.now() - attemptStart
        console.log(
          `[RFP] NVIDIA NIM response received on attempt ${attempt}/${NVIDIA_MAX_ATTEMPTS} in ${elapsedMs}ms, length: ${responseText.length}`
        )
        break
      } catch (attemptErr) {
        const elapsedMs = Date.now() - attemptStart
        const info = classifyNvidiaError(attemptErr)

        console.error(
          `[RFP] NVIDIA NIM attempt ${attempt}/${NVIDIA_MAX_ATTEMPTS} failed after ${elapsedMs}ms | category=${info.category} | status=${info.httpStatus ?? "N/A"} | transient=${info.isTransient} | message=${info.message}`
        )

        if (info.isTransient && attempt < NVIDIA_MAX_ATTEMPTS) {
          console.warn(
            `[RFP] Transient NVIDIA NIM failure (${info.category}${info.httpStatus ? ` HTTP ${info.httpStatus}` : ""}); retrying in ${NVIDIA_RETRY_BACKOFF_MS}ms...`
          )
          await sleep(NVIDIA_RETRY_BACKOFF_MS)
          continue
        }

        const safe = sanitizeAiError(attemptErr)
        await recordAiUsageEvent({
          projectId,
          workflow: "scope_analysis",
          operation: "generate",
          provider: "nvidia-nim",
          model: NVIDIA_MODEL_ID,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          usageSource: "unavailable",
          elapsedMs: Date.now() - batchStart,
          attempts: attemptsUsed,
          result: "error",
          errorCategory: safe.category,
          cached: false,
          regenerated: false,
        })
        return Response.json(
          {
            success: false,
            error: safe.userMessage,
            errorCategory: safe.category,
          },
          { status: safe.httpStatus }
        )
      }
    }

    const cleanJson = extractCleanJson(responseText)

    let analysis
    try {
      analysis = JSON.parse(cleanJson)
      if (!analysis || typeof analysis !== "object") {
        throw new AiResponseFormatError("Parsed AI response is not an object")
      }
    } catch (parseErr) {
      const parseMsg = parseErr instanceof Error ? parseErr.message : String(parseErr)
      console.error(
        `[RFP] NVIDIA NIM failure | category=JSON_PARSE_ERROR | responseLength=${responseText.length} | message=${parseMsg}`
      )
      const safe = sanitizeAiError(new AiResponseFormatError())
      await recordAiUsageEvent({
        projectId,
        workflow: "scope_analysis",
        operation: "generate",
        provider: aiResult?.provider || "nvidia-nim",
        model: aiResult?.model || NVIDIA_MODEL_ID,
        inputTokens: aiResult?.usage.inputTokens ?? null,
        outputTokens: aiResult?.usage.outputTokens ?? null,
        totalTokens: aiResult?.usage.totalTokens ?? null,
        usageSource: aiResult?.usageSource ?? "unavailable",
        elapsedMs: Date.now() - batchStart,
        attempts: attemptsUsed,
        result: "error",
        errorCategory: safe.category,
        cached: false,
        regenerated: false,
      })
      return Response.json(
        {
          success: false,
          error: safe.userMessage,
          errorCategory: safe.category,
        },
        { status: safe.httpStatus }
      )
    }

    await recordAiUsageEvent({
      projectId,
      workflow: "scope_analysis",
      operation: "generate",
      provider: aiResult?.provider || "nvidia-nim",
      model: aiResult?.model || NVIDIA_MODEL_ID,
      inputTokens: aiResult?.usage.inputTokens ?? null,
      outputTokens: aiResult?.usage.outputTokens ?? null,
      totalTokens: aiResult?.usage.totalTokens ?? null,
      usageSource: aiResult?.usageSource ?? "unavailable",
      elapsedMs: Date.now() - batchStart,
      attempts: attemptsUsed,
      result: "success",
      cached: false,
      regenerated: false,
    })

    if (analysis && Array.isArray(analysis.suggestedWBS)) {
      analysis.suggestedWBS = reconcileSuggestedWBS(
        analysis.suggestedWBS,
        libraryItems,
        analysis.requirements
      )
    }

    const sourceText = rawPastedText !== null
      ? rawPastedText.slice(0, MAX_TEXT_LENGTH)
      : truncatedText

    return Response.json({
      success: true,
      analysis,
      truncated,
      filename,
      fileSize,
      sourceText,
    })
  } catch (nvidiaErr) {
    const info = classifyNvidiaError(nvidiaErr)
    const safe = sanitizeAiError(nvidiaErr)
    console.error(
      `[RFP] Unexpected NVIDIA NIM failure | category=${info.category} | status=${info.httpStatus ?? "N/A"} | message=${info.message}`
    )
    return Response.json(
      {
        success: false,
        error: safe.userMessage,
        errorCategory: safe.category,
      },
      { status: safe.httpStatus }
    )
  }
}
