"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { 
  MoreHorizontal, 
  Copy, 
  Trash2, 
  Archive,
  RotateCcw,
  ExternalLink,
  ArrowUpDown,
  Search
} from "lucide-react"
import { format } from "date-fns"

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Separator } from "@/components/ui/separator"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { toast } from "sonner"
import { deleteProject, duplicateProject, archiveResponse, restoreArchivedResponse, getProjectSummaryData } from "@/lib/actions"
import { Project, ProjectStatus } from "@/lib/types"

interface ProjectsTableProps {
  initialProjects: (Project & { quoted_price?: number })[]
  readinessMap?: Record<string, string>
  currentUserName?: string | null
}

const readinessColors: Record<string, string> = {
  "Approved": "bg-green-900/30 text-green-300 border-green-800/50",
  "Ready for Approval": "bg-blue-900/30 text-blue-300 border-blue-800/50",
  "Needs Review": "bg-amber-900/30 text-amber-300 border-amber-800/50",
  "Approval Outdated": "bg-orange-900/30 text-orange-300 border-orange-800/50",
  "Not Ready": "bg-[#1E2D45] text-[#94A3B8] border-[#2D3F5A]",
}

const statusColors: Record<ProjectStatus, string> = {
  draft: "bg-[#1E2D45] text-[#94A3B8] border-[#2D3F5A]",
  submitted: "bg-blue-900/30 text-blue-300 border-blue-800/50",
  won: "bg-green-900/30 text-green-300 border-green-800/50",
  lost: "bg-red-900/30 text-red-300 border-red-800/50",
}

export function ProjectsTable({ initialProjects, readinessMap = {}, currentUserName = null }: ProjectsTableProps) {
  const [projects, setProjects] = useState(initialProjects)
  const [search, setSearch] = useState("")
  const [archiveFilter, setArchiveFilter] = useState<"active" | "archived" | "all">("active")
  const [sortConfig, setSortConfig] = useState<{ key: keyof Project; direction: 'asc' | 'desc' } | null>(null)
  const [projectToDelete, setProjectToDelete] = useState<(Project & { quoted_price?: number }) | null>(null)
  const [deleteConfirmText, setDeleteConfirmText] = useState("")
  const [deleting, setDeleting] = useState(false)
  const [projectToArchive, setProjectToArchive] = useState<(Project & { quoted_price?: number }) | null>(null)
  const [archiving, setArchiving] = useState(false)
  const [selectedProject, setSelectedProject] = useState<Project | null>(null)
  const [summaryData, setSummaryData] = useState<{ baseHours: number, contingencyAndOverhead: number, finalCost: number } | null>(null)
  const [loadingSummary, setLoadingSummary] = useState(false)
  const router = useRouter()

  const handleViewSummary = async (project: Project) => {
    setSelectedProject(project)
    setSummaryData(null)
    setLoadingSummary(true)
    try {
      const data = await getProjectSummaryData(project.id)
      setSummaryData(data)
    } catch (error) {
      console.error("Error fetching summary:", error)
      toast.error("Failed to load project summary")
    } finally {
      setLoadingSummary(false)
    }
  }

  const handleSort = (key: keyof Project) => {
    let direction: 'asc' | 'desc' = 'asc'
    if (sortConfig && sortConfig.key === key && sortConfig.direction === 'asc') {
      direction = 'desc'
    }
    setSortConfig({ key, direction })
  }

  const sortedProjects = [...projects].sort((a, b) => {
    if (!sortConfig) return 0
    const { key, direction } = sortConfig
    const aValue = a[key] ?? ""
    const bValue = b[key] ?? ""
    
    if (aValue < bValue) return direction === 'asc' ? -1 : 1
    if (aValue > bValue) return direction === 'asc' ? 1 : -1
    return 0
  })

  const activeCount = projects.filter(p => !p.archived_at).length
  const archivedCount = projects.filter(p => Boolean(p.archived_at)).length

  const filteredProjects = sortedProjects.filter((p) => {
    const matchesArchive =
      archiveFilter === "all"
        ? true
        : archiveFilter === "archived"
        ? Boolean(p.archived_at)
        : !p.archived_at
    const matchesSearch =
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      (p.client_name ?? "").toLowerCase().includes(search.toLowerCase())
    return matchesArchive && matchesSearch
  })

  const handleDelete = async () => {
    if (!projectToDelete || deleteConfirmText.trim() !== "DELETE") return
    setDeleting(true)
    try {
      await deleteProject(projectToDelete.id)
      setProjects(projects.filter(p => p.id !== projectToDelete.id))
      toast.success("Response deleted permanently")
      setProjectToDelete(null)
      setDeleteConfirmText("")
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete response")
    } finally {
      setDeleting(false)
    }
  }

  const handleArchive = async () => {
    if (!projectToArchive) return
    setArchiving(true)
    try {
      await archiveResponse(projectToArchive.id, currentUserName)
      setProjects(projects.map(p => p.id === projectToArchive.id ? { ...p, archived_at: new Date().toISOString(), archived_by: currentUserName } : p))
      toast.success("Response archived")
      setProjectToArchive(null)
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to archive response")
    } finally {
      setArchiving(false)
    }
  }

  const handleRestore = async (project: Project & { quoted_price?: number }) => {
    try {
      await restoreArchivedResponse(project.id)
      setProjects(projects.map(p => p.id === project.id ? { ...p, archived_at: null, archived_by: null } : p))
      toast.success("Response restored")
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to restore response")
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search responses or clients..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-8"
          />
        </div>
        <div className="inline-flex items-center rounded-lg border border-[#1E2D45] bg-[#0D1526] p-1 gap-1">
          {(
            [
              { key: "active", label: `Active (${activeCount})` },
              { key: "archived", label: `Archived (${archivedCount})` },
              { key: "all", label: `All (${projects.length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setArchiveFilter(tab.key)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                archiveFilter === tab.key
                  ? "bg-primary text-primary-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-md border border-[#1E2D45] bg-[#111827]">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="cursor-pointer" onClick={() => handleSort('name')}>
                Response <ArrowUpDown className="ml-2 h-4 w-4 inline-block" />
              </TableHead>
              <TableHead className="cursor-pointer" onClick={() => handleSort('client_name')}>
                Client <ArrowUpDown className="ml-2 h-4 w-4 inline-block" />
              </TableHead>
              <TableHead className="cursor-pointer" onClick={() => handleSort('status')}>
                Pursuit Status <ArrowUpDown className="ml-2 h-4 w-4 inline-block" />
              </TableHead>
              <TableHead>
                Response Readiness
              </TableHead>
              <TableHead className="text-right cursor-pointer" onClick={() => handleSort('total_hours')}>
                Est. Hours <ArrowUpDown className="ml-2 h-4 w-4 inline-block" />
              </TableHead>
              <TableHead className="text-right cursor-pointer" onClick={() => handleSort('resource_hours_loaded')}>
                Resource Hours <ArrowUpDown className="ml-2 h-4 w-4 inline-block" />
              </TableHead>
              <TableHead className="text-right cursor-pointer" onClick={() => handleSort('total_cost')}>
                Labor Cost <ArrowUpDown className="ml-2 h-4 w-4 inline-block" />
              </TableHead>
              <TableHead className="text-right">
                Quoted Price
              </TableHead>
              <TableHead className="cursor-pointer" onClick={() => handleSort('updated_at')}>
                Last Updated <ArrowUpDown className="ml-2 h-4 w-4 inline-block" />
              </TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredProjects.length > 0 ? (
              filteredProjects.map((project) => {
                const quotedPrice = Math.round(project.quoted_price ?? project.total_cost ?? 0);
                const readiness = readinessMap[project.id] ?? "Not Ready";
                return (
                <TableRow key={project.id} className="cursor-pointer hover:bg-[#1E2D45]/50 transition-colors" onClick={() => router.push(`/projects/${project.id}/review`)}>
                  <TableCell className="font-medium">{project.name}</TableCell>
                  <TableCell>
                    {project.client_id ? (
                      <Link
                        href={`/clients/${project.client_id}`}
                        onClick={e => e.stopPropagation()}
                        className="hover:text-primary transition-colors hover:underline underline-offset-2"
                      >
                        {project.client_name}
                      </Link>
                    ) : (
                      project.client_name
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Badge variant="outline" className={statusColors[project.status]}>
                        {project.status.charAt(0).toUpperCase() + project.status.slice(1)}
                      </Badge>
                      {project.archived_at && (
                        <Badge variant="outline" className="bg-zinc-800/50 text-zinc-300 border-zinc-700">
                          Archived
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className={readinessColors[readiness] ?? readinessColors["Not Ready"]}>
                      {readiness}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">{project.total_hours?.toFixed(1) || "0.0"}</TableCell>
                  <TableCell className="text-right">{project.resource_hours_loaded?.toFixed(1) || "0.0"}</TableCell>
                  <TableCell className="text-right">${project.total_cost?.toLocaleString('en-US') || "0"}</TableCell>
                  <TableCell className="text-right font-semibold text-green-400">${quotedPrice.toLocaleString('en-US')}</TableCell>
                  <TableCell>{format(new Date(project.updated_at), "MMM d, yyyy")}</TableCell>
                  <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button variant="ghost" className="h-8 w-8 p-0">
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        }
                      />
                      <DropdownMenuContent align="end">
                        <DropdownMenuGroup>
                          <DropdownMenuLabel>Actions</DropdownMenuLabel>
                          <DropdownMenuItem onClick={() => router.push(`/projects/${project.id}/review`)}>
                            <ExternalLink className="mr-2 h-4 w-4" /> Open
                          </DropdownMenuItem>
                          {!project.archived_at && (
                            <DropdownMenuItem onClick={async () => {
                              const toastId = toast.loading("Duplicating response…")
                              try {
                                const { id } = await duplicateProject(project.id)
                                toast.dismiss(toastId)
                                toast.success("Response duplicated")
                                router.push(`/projects/${id}/estimate`)
                              } catch {
                                toast.error("Failed to duplicate response", { id: toastId })
                              }
                            }}>
                              <Copy className="mr-2 h-4 w-4" /> Duplicate
                            </DropdownMenuItem>
                          )}
                          {project.archived_at ? (
                            <DropdownMenuItem onClick={() => handleRestore(project)}>
                              <RotateCcw className="mr-2 h-4 w-4" /> Restore Response
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem onClick={() => setProjectToArchive(project)}>
                              <Archive className="mr-2 h-4 w-4" /> Archive Response
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuGroup>
                        {!project.archived_at && project.status === "draft" && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuGroup>
                              <DropdownMenuItem
                                className="text-red-500 focus:text-red-500"
                                onClick={() => {
                                  setDeleteConfirmText("")
                                  setProjectToDelete(project)
                                }}
                              >
                                <Trash2 className="mr-2 h-4 w-4" /> Delete Response
                              </DropdownMenuItem>
                            </DropdownMenuGroup>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
                );
              })
            ) : (
              <TableRow>
                <TableCell colSpan={10} className="h-24 text-center">
                  No responses found.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <AlertDialog
        open={!!projectToDelete}
        onOpenChange={(open) => {
          if (!open) {
            setProjectToDelete(null)
            setDeleteConfirmText("")
          }
        }}
      >
        <AlertDialogContent className="border-[#1E2D45] bg-[#111827]">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{projectToDelete?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the working response and its related response data:
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3 text-sm text-muted-foreground">
            <ul className="list-disc pl-5 space-y-1 text-xs">
              <li>Scope analysis</li>
              <li>WBS / estimate</li>
              <li>Overhead configuration</li>
              <li>Resource plan</li>
              <li>Commercials</li>
              <li>Schedule</li>
              <li>Risks &amp; Assumptions</li>
              <li>Proposal drafts</li>
              <li>Review state</li>
              <li>Versions</li>
            </ul>
            <div className="pt-2 space-y-1.5">
              <label className="block text-xs font-semibold text-foreground">
                Type DELETE to confirm
              </label>
              <Input
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder="DELETE"
                className="font-mono"
              />
            </div>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting || deleteConfirmText.trim() !== "DELETE"}
              onClick={handleDelete}
            >
              {deleting ? "Deleting..." : "Delete Response"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={!!projectToArchive}
        onOpenChange={(open) => !open && setProjectToArchive(null)}
      >
        <AlertDialogContent className="border-[#1E2D45] bg-[#111827]">
          <AlertDialogHeader>
            <AlertDialogTitle>Archive “{projectToArchive?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This Response will be removed from active work lists but retained for reporting and history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={archiving}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleArchive} disabled={archiving}>
              {archiving ? "Archiving..." : "Archive"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Sheet open={!!selectedProject} onOpenChange={(open) => !open && setSelectedProject(null)}>
        <SheetContent className="sm:max-w-2xl sm:!max-w-2xl">
          <SheetHeader>
            <SheetTitle>Project Summary</SheetTitle>
            <SheetDescription>
              Overview for {selectedProject?.name}
            </SheetDescription>
          </SheetHeader>
          {selectedProject && (
            <div className="mt-6 space-y-6">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <p className="text-sm text-muted-foreground">Client</p>
                  <p className="font-medium">{selectedProject.client_name}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-sm text-muted-foreground">Status</p>
                  <Badge variant="outline" className={statusColors[selectedProject.status] + " capitalize"}>
                    {selectedProject.status}
                  </Badge>
                </div>
              </div>
              
              <div className="rounded-xl border bg-muted/30 p-5 space-y-4 shadow-sm">
                <div className="flex justify-between items-center">
                  <span className="text-sm text-muted-foreground">Total Base Hours</span>
                  <span className="font-semibold">
                    {summaryData ? summaryData.baseHours.toFixed(1) : loadingSummary ? "..." : selectedProject.total_hours?.toFixed(1) || "0.0"}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-sm text-muted-foreground">Contingency & Overhead</span>
                  <span className="font-semibold text-primary">
                    {summaryData ? summaryData.contingencyAndOverhead.toFixed(1) : loadingSummary ? "..." : "0.0"}
                  </span>
                </div>
                <Separator />
                <div className="flex justify-between items-center">
                  <span className="text-base font-bold text-foreground">Total Estimated Cost</span>
                  <span className="text-xl font-bold text-primary">
                    ${summaryData ? summaryData.finalCost.toLocaleString('en-US') : loadingSummary ? "..." : selectedProject.total_cost?.toLocaleString('en-US') || "0"}
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium">Description</p>
                <p className="text-sm text-muted-foreground bg-[#0D1526] p-3 rounded-md border border-[#1E2D45] italic">
                  {selectedProject.description || "No description provided."}
                </p>
              </div>

              <div className="pt-4 flex gap-2">
                <Button className="flex-1 bg-sidebar text-white hover:bg-sidebar-accent" onClick={() => router.push(`/projects/${selectedProject.id}`)}>
                  Open Workspace
                </Button>
                <Button variant="outline" onClick={() => setSelectedProject(null)}>
                  Close
                </Button>
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}
