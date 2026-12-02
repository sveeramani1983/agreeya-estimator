import { notFound } from "next/navigation"
import {
  getProject,
  getHighLevelSchedule,
  getWBSComponents,
  getBillingMilestones,
} from "@/lib/actions"
import { HighLevelSchedulePanel } from "@/components/high-level-schedule-panel"

interface PageProps {
  params: Promise<{ id: string }>
}

export default async function SchedulePage({ params }: PageProps) {
  const { id } = await params

  const [
    project,
    highLevelSchedule,
    wbsComponents,
    billingMilestones,
  ] = await Promise.all([
    getProject(id),
    getHighLevelSchedule(id),
    getWBSComponents(id),
    getBillingMilestones(id),
  ])

  if (!project) notFound()

  return (
    <div className="pb-8">
      <HighLevelSchedulePanel
        project={project}
        initialSchedule={highLevelSchedule}
        wbsComponents={wbsComponents}
        billingMilestones={billingMilestones}
      />
    </div>
  )
}
