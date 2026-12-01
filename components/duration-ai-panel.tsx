"use client"

import { useState, useEffect, useCallback, useRef } from "react"
import Link from "next/link"
import {
  Sparkles,
  AlertCircle,
  RefreshCw,
  CheckCircle2,
  Clock,
  Calendar,
  ArrowRight,
  Check,
} from "lucide-react"

import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import type { DurationRecommendationData } from "@/lib/ai-duration-helpers"

interface DurationAIPanelProps {
  projectId: string
  totalEstimatedHours: number
  hasAuthoritativeDuration: boolean
  committedDurationValue: number
  committedDurationUnit: "weeks" | "months"
  committedStartDate: string
  onAcceptDuration: (params: {
    durationValue: number
    durationUnit: "weeks" | "months"
    startDate: string
  }) => Promise<void>
}

type PanelState = "loading" | "paused" | "ready" | "error"

export function DurationAIPanel({
  projectId,
  totalEstimatedHours,
  hasAuthoritativeDuration,
  committedDurationValue,
  committedDurationUnit,
  committedStartDate,
  onAcceptDuration,
}: DurationAIPanelProps) {
  const [state, setState] = useState<PanelState>("loading")
  const [data, setData] = useState<DurationRecommendationData | null>(null)
  const [isCached, setIsCached] = useState(false)
  const [pauseMessage, setPauseMessage] = useState("")
  const [actionUrl, setActionUrl] = useState("")
  const [errorMessage, setErrorMessage] = useState("")
  const [isRegenerating, setIsRegenerating] = useState(false)
  const [accepting, setAccepting] = useState(false)
  const [showAdjuster, setShowAdjuster] = useState(false)

  // Editable draft values (never alter authoritative timeline until user clicks Accept)
  const [draftDuration, setDraftDuration] = useState<number>(14)
  const [draftUnit, setDraftUnit] = useState<"weeks" | "months">("weeks")
  const [draftStartDate, setDraftStartDate] = useState<string>(committedStartDate || "")

  const inFlightRef = useRef(false)

  useEffect(() => {
    setDraftStartDate(committedStartDate || "")
  }, [committedStartDate])

  const fetchDurationRecommendation = useCallback(
    async (regenerate = false) => {
      if (inFlightRef.current) return

      if (totalEstimatedHours <= 0) {
        setState("paused")
        setPauseMessage(
          "Total estimated effort is 0 hours. Complete Estimate and Overhead before AI can recommend a delivery duration."
        )
        setActionUrl(`/projects/${projectId}/estimate`)
        return
      }

      inFlightRef.current = true
      if (regenerate) {
        setIsRegenerating(true)
      } else {
        setState("loading")
      }

      try {
        const res = await fetch(`/api/projects/${projectId}/ai-recommend`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tab: "duration", regenerate }),
        })

        let result: any = null
        try {
          result = await res.json()
        } catch {
          result = null
        }

        if (result?.status === "paused") {
          setState("paused")
          setPauseMessage(result.message)
          setActionUrl(result.actionUrl || `/projects/${projectId}/estimate`)
          return
        }

        if (!res.ok || !result || result.status === "error" || !result.data) {
          setState("error")
          setErrorMessage(
            typeof result?.error === "string" && result.error.trim()
              ? result.error
              : "AI analysis could not be completed right now. Please try again."
          )
          return
        }

        const rec = result.data as DurationRecommendationData
        setData(rec)
        setDraftDuration(rec.recommendedDurationValue)
        setDraftUnit(rec.recommendedDurationUnit)
        setIsCached(Boolean(result.cached))
        setState("ready")
      } catch {
        setState("error")
        setErrorMessage(
          "Could not reach the AI service due to a network error. Please check your connection and retry."
        )
      } finally {
        inFlightRef.current = false
        setIsRegenerating(false)
      }
    },
    [projectId, totalEstimatedHours]
  )

  useEffect(() => {
    fetchDurationRecommendation(false)
  }, [fetchDurationRecommendation])

  const handleAccept = async () => {
    if (accepting) return
    setAccepting(true)
    try {
      await onAcceptDuration({
        durationValue: Math.max(1, Math.round(draftDuration || 1)),
        durationUnit: draftUnit,
        startDate: draftStartDate,
      })
      setShowAdjuster(false)
    } finally {
      setAccepting(false)
    }
  }

  // Paused state (0 estimated hours)
  if (state === "paused") {
    return (
      <Card className="border-amber-800/40 bg-amber-900/10 shadow-sm print:hidden">
        <CardContent className="py-4 flex items-start gap-3">
          <AlertCircle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1 flex-1">
            <p className="text-sm font-semibold text-amber-300">
              Estimate Required Before Duration Planning
            </p>
            <p className="text-xs text-[#94A3B8]">{pauseMessage}</p>
            {actionUrl && (
              <div className="pt-1.5">
                <Link href={actionUrl}>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs border-amber-800/60 text-amber-300 hover:bg-amber-900/20 gap-1.5"
                  >
                    Go to Estimate Tab <ArrowRight className="h-3 w-3" />
                  </Button>
                </Link>
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    )
  }

  // Loading state
  if (state === "loading") {
    return (
      <Card className="border-blue-800/30 bg-blue-900/10 shadow-sm print:hidden">
        <CardContent className="py-4 flex items-center gap-3">
          <RefreshCw className="h-4 w-4 animate-spin text-blue-400 shrink-0" />
          <div className="text-xs text-blue-300 space-y-0.5">
            <p className="font-medium">
              AI is evaluating scope complexity and {totalEstimatedHours.toFixed(0)} estimated hours to recommend a project duration…
            </p>
            <p className="text-[11px] text-muted-foreground">
              You can also configure a manual duration or date range in Project Timeline below.
            </p>
          </div>
        </CardContent>
      </Card>
    )
  }

  // Error state (manual timeline controls below remain fully usable)
  if (state === "error") {
    return (
      <Card className="border-red-800/30 bg-red-900/10 shadow-sm print:hidden">
        <CardContent className="py-3.5 flex items-center justify-between gap-3">
          <div className="space-y-0.5 text-xs text-red-300">
            <div className="flex items-center gap-2 font-medium">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
              <span>{errorMessage}</span>
            </div>
            <p className="text-[11px] text-muted-foreground pl-6">
              You can still enter and apply a duration manually in Project Timeline below.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={isRegenerating}
            onClick={() => fetchDurationRecommendation(true)}
            className="h-7 text-xs border-red-800/50 text-red-300 hover:bg-red-900/20 gap-1 shrink-0"
          >
            <RefreshCw className={`h-3 w-3 ${isRegenerating ? "animate-spin" : ""}`} /> Retry
          </Button>
        </CardContent>
      </Card>
    )
  }

  if (!data) return null

  const isAdjusted =
    draftDuration !== data.recommendedDurationValue || draftUnit !== data.recommendedDurationUnit

  // Compact confirmed bar if authoritative duration is already accepted and user isn't re-adjusting
  if (hasAuthoritativeDuration && !showAdjuster) {
    return (
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-emerald-800/40 bg-emerald-950/20 px-4 py-3 text-xs print:hidden">
        <div className="flex items-center gap-2.5">
          <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          <div>
            <span className="font-semibold text-emerald-300">
              Authoritative Duration Accepted: {committedDurationValue} {committedDurationUnit}
            </span>
            <span className="text-muted-foreground ml-2">
              {committedStartDate
                ? `(Starts ${committedStartDate})`
                : "(Start date optional / TBD)"}
            </span>
            <span className="text-muted-foreground ml-2 hidden md:inline">
              • AI recommended: {data.recommendedDurationValue} {data.recommendedDurationUnit}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setShowAdjuster(true)}
            className="h-7 text-xs text-muted-foreground hover:text-foreground"
          >
            Review AI Duration
          </Button>
        </div>
      </div>
    )
  }

  return (
    <Card className="border-blue-800/40 bg-[#0D1526] shadow-md print:hidden">
      <CardHeader className="pb-3 border-b border-[#1E2D45]">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-blue-400" />
              <CardTitle className="text-base font-bold text-foreground">
                Recommended duration: {data.recommendedDurationValue} {data.recommendedDurationUnit}
              </CardTitle>
              <Badge className="bg-blue-900/40 text-blue-300 border-blue-800/60 text-[10px]">
                AI Suggestion
              </Badge>
              {isCached && (
                <Badge variant="outline" className="text-[10px] border-[#1E2D45] text-muted-foreground">
                  Cached
                </Badge>
              )}
            </div>
            <CardDescription className="text-xs text-[#94A3B8]">
              {data.minDurationValue && data.maxDurationValue
                ? `Typical range: ${data.minDurationValue}–${data.maxDurationValue} ${data.recommendedDurationUnit} • `
                : ""}
              Target team pace: ~{data.estimatedWeeklyTeamHours} hrs/week across {totalEstimatedHours.toFixed(0)} estimated hours
            </CardDescription>
          </div>

          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={isRegenerating}
            onClick={() => fetchDurationRecommendation(true)}
            className="h-8 text-xs text-muted-foreground hover:text-foreground gap-1.5 self-start sm:self-center"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRegenerating ? "animate-spin" : ""}`} />
            Regenerate
          </Button>
        </div>
      </CardHeader>

      <CardContent className="pt-4 space-y-4">
        <p className="text-xs text-slate-300 leading-relaxed">{data.rationale}</p>

        {data.keyFactors.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {data.keyFactors.map((factor, i) => (
              <Badge
                key={i}
                variant="outline"
                className="text-[11px] font-normal border-[#1E2D45] bg-[#111827] text-muted-foreground"
              >
                {factor}
              </Badge>
            ))}
          </div>
        )}

        {/* Human-in-the-loop acceptance & optional start date */}
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-2 border-t border-[#1E2D45] items-end">
          <div className="sm:col-span-3 space-y-1.5">
            <Label htmlFor="ai-dur-val" className="text-xs text-muted-foreground flex items-center gap-1">
              <Clock className="h-3 w-3" /> Duration
            </Label>
            <Input
              id="ai-dur-val"
              type="number"
              min={1}
              value={draftDuration}
              onChange={(e) => setDraftDuration(Math.max(1, Number(e.target.value)))}
              className="h-9 text-xs bg-[#111827] border-[#1E2D45]"
            />
          </div>

          <div className="sm:col-span-2 space-y-1.5">
            <Label htmlFor="ai-dur-unit" className="text-xs text-muted-foreground">
              Unit
            </Label>
            <Select value={draftUnit} onValueChange={(v) => setDraftUnit(v as "weeks" | "months")}>
              <SelectTrigger id="ai-dur-unit" className="h-9 text-xs bg-[#111827] border-[#1E2D45]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-[#0D1526] border-[#1E2D45]">
                <SelectItem value="weeks">Weeks</SelectItem>
                <SelectItem value="months">Months</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="sm:col-span-4 space-y-1.5">
            <Label htmlFor="ai-dur-start" className="text-xs text-muted-foreground flex items-center gap-1">
              <Calendar className="h-3 w-3" /> Start Date <span className="text-[10px]">(Optional)</span>
            </Label>
            <Input
              id="ai-dur-start"
              type="date"
              value={draftStartDate}
              onChange={(e) => setDraftStartDate(e.target.value)}
              className="h-9 text-xs bg-[#111827] border-[#1E2D45]"
            />
          </div>

          <div className="sm:col-span-3 flex items-center gap-2">
            <Button
              type="button"
              onClick={handleAccept}
              disabled={accepting}
              className="w-full h-9 text-xs font-bold bg-primary hover:bg-primary/90 text-white gap-1.5"
            >
              {accepting ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  Applying…
                </>
              ) : (
                <>
                  <Check className="h-3.5 w-3.5" />
                  {isAdjusted ? "Accept Duration" : "Accept Recommended"}
                </>
              )}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
