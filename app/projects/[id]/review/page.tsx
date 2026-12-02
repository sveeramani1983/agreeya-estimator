import { notFound } from "next/navigation"
import { getReviewApprovalBundle } from "@/lib/actions"
import { ReviewApprovalWorkspace } from "@/components/review-approval-workspace"

interface PageProps {
  params: Promise<{ id: string }>
}

export default async function ReviewPage({ params }: PageProps) {
  const { id } = await params
  const bundle = await getReviewApprovalBundle(id)
  if (!bundle) notFound()

  let defaultApproverName = "Presales Reviewer"
  try {
    const { currentUser } = await import("@clerk/nextjs/server")
    const user = await currentUser()
    if (user) {
      defaultApproverName =
        [user.firstName, user.lastName].filter(Boolean).join(" ").trim() ||
        user.emailAddresses?.[0]?.emailAddress ||
        "Presales Reviewer"
    }
  } catch {
    // Fallback when Clerk context is unavailable
  }

  return (
    <ReviewApprovalWorkspace
      project={bundle.project}
      initialEvaluation={bundle.evaluation}
      proposalReadiness={bundle.proposalReadiness}
      proposalExecSummary={bundle.proposalExecSummary}
      wbsComponents={bundle.wbsComponents}
      laborCosts={bundle.laborCosts}
      additionalCosts={bundle.additionalCosts}
      assumptions={bundle.assumptions}
      risks={bundle.risks}
      initialApprovals={bundle.approvals}
      initialLatestApproval={bundle.latestApproval}
      initialReviewNotes={bundle.reviewNotes}
      defaultApproverName={defaultApproverName}
    />
  )
}
