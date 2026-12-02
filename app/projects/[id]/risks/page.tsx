import { getAllAssumptionsAndRisks, getWBSComponents } from "@/lib/actions"
import { RisksWorkspace } from "@/components/risks-workspace"

export default async function RisksPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const [items, wbsComponents] = await Promise.all([
    getAllAssumptionsAndRisks(id),
    getWBSComponents(id),
  ])

  return (
    <RisksWorkspace
      projectId={id}
      initialItems={items}
      wbsComponents={wbsComponents}
    />
  )
}
