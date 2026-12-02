import { notFound } from "next/navigation"
import { getVersionsHistoryBundle } from "@/lib/actions"
import { VersionsWorkspace } from "@/components/versions-workspace"

export default async function VersionsPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const bundle = await getVersionsHistoryBundle(id)
  if (!bundle) notFound()

  let defaultCreator = "Estimator"
  try {
    const { currentUser } = await import("@clerk/nextjs/server")
    const user = await currentUser()
    if (user) {
      defaultCreator =
        [user.firstName, user.lastName].filter(Boolean).join(" ").trim() ||
        user.emailAddresses?.[0]?.emailAddress ||
        "Estimator"
    }
  } catch {}

  return (
    <VersionsWorkspace
      projectId={id}
      initialVersions={bundle.versions}
      currentSnapshot={bundle.currentSnapshot}
      currentSummary={bundle.currentSummary}
      defaultCreator={defaultCreator}
    />
  )
}
