import { notFound } from "next/navigation"
import { getProposalSections, getProposalSourceSnapshot } from "@/lib/actions"
import { ProposalWorkspace } from "@/components/proposal-workspace"

interface PageProps {
  params: Promise<{ id: string }>
}

export default async function ProposalPage({ params }: PageProps) {
  const { id } = await params

  const [snapshot, records] = await Promise.all([
    getProposalSourceSnapshot(id),
    getProposalSections(id),
  ])

  if (!snapshot) notFound()

  return (
    <ProposalWorkspace
      projectId={id}
      initialRecords={records}
      snapshot={snapshot}
    />
  )
}
