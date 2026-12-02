import {
  callNvidiaWithRetryMetadata,
  classifyNvidiaError,
  NVIDIA_MODEL_ID,
  NvidiaRetryFailureError,
  sanitizeAiError,
} from "@/lib/ai-provider"
import {
  getProposalSections,
  getProposalSourceSnapshot,
  recordAiUsageEvent,
  saveProposalSection,
} from "@/lib/actions"
import {
  buildSectionContext,
  PROPOSAL_SECTION_DEFINITIONS,
  stripInternalIdsForPrompt,
  type ProposalGenerationUsage,
} from "@/lib/proposal-helpers"

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: projectId } = await params
  const startedAt = Date.now()
  let sectionKey = ""
  let regenerate = false

  try {
    const body = await request.json().catch(() => ({}))
    sectionKey = typeof body.sectionKey === "string" ? body.sectionKey.trim() : ""
    regenerate = Boolean(body.regenerate)

    const def = PROPOSAL_SECTION_DEFINITIONS.find((d) => d.key === sectionKey)
    if (!def) {
      return Response.json(
        { success: false, status: "error", error: "Invalid proposal section key." },
        { status: 400 }
      )
    }

    const [snapshot, existingSections] = await Promise.all([
      getProposalSourceSnapshot(projectId),
      getProposalSections(projectId),
    ])

    if (!snapshot) {
      return Response.json(
        { success: false, status: "error", error: "Project not found." },
        { status: 404 }
      )
    }

    const { contextHash, groundingRefs, contextData } = buildSectionContext(
      sectionKey,
      snapshot
    )

    const existing = existingSections.find((s) => s.section_key === sectionKey)

    if (
      !regenerate &&
      existing &&
      existing.generated_text &&
      existing.context_hash === contextHash
    ) {
      const elapsedMs = Date.now() - startedAt
      await recordAiUsageEvent({
        projectId,
        workflow: "proposal_section_generation",
        operation: "cached_response",
        sectionKey,
        provider: "nvidia-nim",
        model: NVIDIA_MODEL_ID,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        usageSource: "unavailable",
        elapsedMs,
        attempts: 0,
        result: "success",
        cached: true,
        regenerated: false,
      })
      const usage: ProposalGenerationUsage = {
        projectId,
        sectionKey,
        provider: "nvidia-nim",
        model: NVIDIA_MODEL_ID,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        elapsedMs,
        result: "success",
      }
      return Response.json({
        status: "ready",
        cached: true,
        sectionKey,
        content: existing.generated_text,
        groundingRefs,
        contextHash,
        usage,
      })
    }

    const customerFacingContext = stripInternalIdsForPrompt(contextData)

    const prompt = `You are a Principal Proposal Architect drafting ONE section of a customer-facing software delivery proposal.

SECTION TO DRAFT: ${def.sortOrder}. ${def.title}
SECTION PURPOSE: ${def.description}
PROJECT: ${snapshot.project.name}${snapshot.project.client_name ? ` (Client: ${snapshot.project.client_name})` : ""}

GROUNDED SOURCE DATA FOR THIS SECTION ONLY:
${JSON.stringify(customerFacingContext, null, 2)}

STRICT GROUNDING & CUSTOMER-FACING PROSE RULES:
1. Write ONLY the narrative content for "${def.title}" using ONLY the grounded source data above.
2. NEVER invent customer facts, certifications, AgreeYa credentials, past performance, SLAs, contract terms, hourly rates, dollar amounts, calendar dates, resource quantities, or delivery commitments that do not appear in the grounded source data.
3. Do not describe source requirements as missing when source requirements, scope summary, or extracted requirements are present. An empty optional project description does not mean requirements are absent.
4. Only note genuinely missing information when the relevant data for that topic is actually absent from the grounded source data.
5. Write polished, customer-facing proposal prose. Do NOT expose internal estimator terminology such as context hashes, database IDs, AI confidence internals, model/provider details, or raw internal estimator mechanics.
6. Output plain text with clean section paragraphs and bullet points (no JSON wrapper, no HTML tags).`

    const aiResult = await callNvidiaWithRetryMetadata(prompt, {
      systemPrompt:
        "You are a Principal Proposal Architect. Write concise, accurate, grounded proposal prose using ONLY the provided project data.",
      temperature: 0.2,
      maxTokens: 2048,
    })

    const generatedText = aiResult.text.trim()
    if (!generatedText) {
      throw new Error("AI response returned empty message content")
    }

    await saveProposalSection(projectId, sectionKey, {
      generatedText,
      status: "ai_draft",
      contextHash,
      groundingRefs,
      markGeneratedNow: true,
    })

    await recordAiUsageEvent({
      projectId,
      workflow: "proposal_section_generation",
      operation: regenerate ? "regenerate" : "generate",
      sectionKey,
      provider: aiResult.provider,
      model: aiResult.model,
      inputTokens: aiResult.usage.inputTokens,
      outputTokens: aiResult.usage.outputTokens,
      totalTokens: aiResult.usage.totalTokens,
      usageSource: aiResult.usageSource,
      elapsedMs: aiResult.elapsedMs,
      attempts: aiResult.attempts,
      result: "success",
      cached: false,
      regenerated: regenerate,
    })

    const usage: ProposalGenerationUsage = {
      projectId,
      sectionKey,
      provider: aiResult.provider,
      model: aiResult.model,
      inputTokens: aiResult.usage.inputTokens,
      outputTokens: aiResult.usage.outputTokens,
      totalTokens: aiResult.usage.totalTokens,
      elapsedMs: aiResult.elapsedMs,
      result: "success",
    }

    return Response.json({
      status: "ready",
      cached: false,
      sectionKey,
      content: generatedText,
      groundingRefs,
      contextHash,
      usage,
    })
  } catch (err: unknown) {
    const classified = classifyNvidiaError(err)
    const safe = sanitizeAiError(err)
    console.error(`[Proposal AI] Error generating section '${sectionKey}':`, classified)

    const attempts = err instanceof NvidiaRetryFailureError ? err.attempts : 1
    const elapsedMs =
      err instanceof NvidiaRetryFailureError ? err.elapsedMs : Date.now() - startedAt

    if (sectionKey) {
      await recordAiUsageEvent({
        projectId,
        workflow: "proposal_section_generation",
        operation: regenerate ? "regenerate" : "generate",
        sectionKey,
        provider: "nvidia-nim",
        model: NVIDIA_MODEL_ID,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        usageSource: "unavailable",
        elapsedMs,
        attempts,
        result: "error",
        errorCategory: safe.category,
        cached: false,
        regenerated: regenerate,
      })
    }

    const usage: ProposalGenerationUsage = {
      projectId,
      sectionKey,
      provider: "nvidia-nim",
      model: NVIDIA_MODEL_ID,
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      elapsedMs,
      result: "error",
    }

    return Response.json(
      {
        success: false,
        status: "error",
        error: safe.userMessage,
        errorCategory: safe.category,
        usage,
      },
      { status: safe.httpStatus }
    )
  }
}
