import { notFound } from "next/navigation"
import {
  getModelPricingConfigs,
  getPresalesBaseline,
  getProjectAiUsageEvents,
  getProposalSections,
  getProposalSourceSnapshot,
} from "@/lib/actions"
import { AiAnalyticsWorkspace } from "@/components/ai-analytics-workspace"

interface PageProps {
  params: Promise<{ id: string }>
}

export default async function AiAnalyticsPage({ params }: PageProps) {
  const { id } = await params

  const [events, pricingConfigs, baseline, proposalSnapshot, proposalRecords] =
    await Promise.all([
      getProjectAiUsageEvents(id),
      getModelPricingConfigs(),
      getPresalesBaseline(id),
      getProposalSourceSnapshot(id),
      getProposalSections(id),
    ])

  if (!proposalSnapshot) notFound()

  const isDemoMode =
    process.env.NODE_ENV !== "production" ||
    process.env.SKYNET_DEMO_MODE === "true"

  return (
    <AiAnalyticsWorkspace
      projectId={id}
      initialEvents={events}
      initialPricingConfigs={pricingConfigs}
      initialBaseline={baseline}
      proposalSnapshot={proposalSnapshot}
      proposalRecords={proposalRecords}
      isDemoMode={isDemoMode}
    />
  )
}
