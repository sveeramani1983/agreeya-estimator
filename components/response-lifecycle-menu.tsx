"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { MoreHorizontal, Archive, RotateCcw, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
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
import { archiveResponse, restoreArchivedResponse, deleteProject } from "@/lib/actions"
import type { ProjectStatus } from "@/lib/types"

interface ResponseLifecycleMenuProps {
  projectId: string
  projectName: string
  status: ProjectStatus
  archivedAt: string | null | undefined
}

export function ResponseLifecycleMenu({
  projectId,
  projectName,
  status,
  archivedAt,
}: ResponseLifecycleMenuProps) {
  const router = useRouter()
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [confirmText, setConfirmText] = useState("")
  const [busy, setBusy] = useState(false)

  const handleArchive = async () => {
    setBusy(true)
    try {
      await archiveResponse(projectId)
      toast.success("Response archived")
      setArchiveOpen(false)
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to archive response")
    } finally {
      setBusy(false)
    }
  }

  const handleRestore = async () => {
    setBusy(true)
    try {
      await restoreArchivedResponse(projectId)
      toast.success("Response restored")
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to restore response")
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async () => {
    if (confirmText.trim() !== "DELETE") return
    setBusy(true)
    try {
      await deleteProject(projectId)
      toast.success("Response deleted permanently")
      setDeleteOpen(false)
      router.push("/projects")
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete response")
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 border-[#1E2D45] bg-[#111827] text-muted-foreground hover:text-foreground"
              aria-label="More response actions"
            >
              <MoreHorizontal className="h-4 w-4" />
              More
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            {archivedAt ? (
              <DropdownMenuItem onClick={handleRestore} disabled={busy}>
                <RotateCcw className="mr-2 h-4 w-4" /> Restore Response
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onClick={() => setArchiveOpen(true)}>
                <Archive className="mr-2 h-4 w-4" /> Archive Response
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
          {!archivedAt && status === "draft" && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem
                  className="text-red-500 focus:text-red-500"
                  onClick={() => {
                    setConfirmText("")
                    setDeleteOpen(true)
                  }}
                >
                  <Trash2 className="mr-2 h-4 w-4" /> Delete Response
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={archiveOpen} onOpenChange={setArchiveOpen}>
        <AlertDialogContent className="border-[#1E2D45] bg-[#111827]">
          <AlertDialogHeader>
            <AlertDialogTitle>Archive “{projectName}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This Response will be removed from active work lists but retained for reporting and history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleArchive} disabled={busy}>
              {busy ? "Archiving..." : "Archive"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          setDeleteOpen(open)
          if (!open) setConfirmText("")
        }}
      >
        <AlertDialogContent className="border-[#1E2D45] bg-[#111827]">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{projectName}”?</AlertDialogTitle>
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
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="DELETE"
                className="font-mono"
              />
            </div>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={busy || confirmText.trim() !== "DELETE"}
              onClick={handleDelete}
            >
              {busy ? "Deleting..." : "Delete Response"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
