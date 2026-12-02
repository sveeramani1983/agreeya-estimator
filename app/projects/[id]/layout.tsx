import { getProject, getAssumptionCounts } from "@/lib/actions"
import { notFound } from "next/navigation"
import { ProjectTabs } from "@/components/project-tabs"
import { ProjectStatusControl } from "@/components/project-status-control"
import { ResponseLifecycleMenu } from "@/components/response-lifecycle-menu"
import { ProjectHeader } from "@/components/project-header"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import Link from "next/link"
import { Building2, ExternalLink } from "lucide-react"
import { headers } from "next/headers"

export default async function ProjectLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ id: string }>
}) {
  const headersList = await headers()
  if (headersList.get("x-is-pdf") === "1") {
    return <>{children}</>
  }

  const { id } = await params
  const [project, riskCounts] = await Promise.all([
    getProject(id),
    getAssumptionCounts(id),
  ])

  if (!project) {
    notFound()
  }

  return (
    <div className="flex flex-col h-full space-y-8">
      <div className="space-y-6">
        {/* Breadcrumbs */}
        <Breadcrumb className="print:hidden">
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink render={<Link href="/projects">Estimates</Link>} />
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>{project.name}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>

        {/* Main Header Area */}
        <div className="flex items-start justify-between">
          <div className="flex-1 min-w-0">
            <ProjectHeader
              projectId={id}
              initialName={project.name}
              initialClientName={project.client_name}
              status={project.status}
              updatedAt={project.updated_at}
            />
            {project.client_name && (
              <div className="mt-1.5">
                {project.client_id ? (
                  <Link
                    href={`/clients/${project.client_id}`}
                    className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-primary transition-colors group"
                  >
                    <Building2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{project.client_name}</span>
                    <ExternalLink className="h-3 w-3 opacity-0 group-hover:opacity-70 transition-opacity" />
                  </Link>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                    <Building2 className="h-3.5 w-3.5 shrink-0" />
                    {project.client_name}
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <ProjectStatusControl
              projectId={id}
              project={project}
              currentQuotedPrice={project.total_cost ?? 0}
            />
            <ResponseLifecycleMenu
              projectId={id}
              projectName={project.name}
              status={project.status}
              archivedAt={project.archived_at}
            />
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="border-b">
          <ProjectTabs projectId={id} riskCount={riskCounts.highRisks} />
        </div>
      </div>

      <div className="flex-1">
        {children}
      </div>
    </div>
  )
}
