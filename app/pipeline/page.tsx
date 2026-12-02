import { getPipelineData } from "@/lib/actions"
import { PipelineClient } from "@/components/pipeline-client"
import { Target } from "lucide-react"
import Link from "next/link"

function fmt(n: number) {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `$${(n / 1_000).toFixed(0)}K`
  return `$${Math.round(n)}`
}

export default async function PipelinePage() {
  const data = await getPipelineData()
  const { metrics } = data

  const winRatePct = Math.round(metrics.winRate)
  const wonCount = data.wonThisYear.length
  const totalDecided = data.wonThisYear.length + data.lostThisYear.length

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-900/30 border border-blue-800/40">
            <Target className="h-5 w-5 text-blue-400" />
          </div>
          <div>
            <h1 className="text-2xl font-black tracking-tight text-foreground">Revenue Pipeline</h1>
            <p className="text-sm text-muted-foreground mt-0.5">Pursuit tracking and commercial forecast</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href="/pipeline/summary"
            className="flex items-center gap-2 rounded-lg border border-[#1E2D45] bg-[#0D1526] px-4 py-2 text-sm text-muted-foreground hover:text-foreground hover:border-[#2E3D55] transition-colors"
          >
            Executive Summary →
          </Link>
        </div>
      </div>

      {/* KPI tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          {
            label: "Total Active Pipeline",
            value: fmt(metrics.totalPipeline),
            sub: `${metrics.dealCount} active pursuit${metrics.dealCount !== 1 ? "s" : ""}`,
            color: "text-blue-400",
          },
          {
            label: "Weighted Forecast",
            value: fmt(metrics.weightedPipeline),
            sub: "Probability-adjusted",
            color: "text-purple-400",
          },
          {
            label: "Won This Year",
            value: fmt(metrics.wonRevenue),
            sub: `${wonCount} pursuit${wonCount !== 1 ? "s" : ""} closed`,
            color: "text-green-400",
          },
          {
            label: "Win Rate YTD",
            value: totalDecided > 0 ? `${winRatePct}%` : "No closed pursuits yet",
            sub: totalDecided > 0 ? `${wonCount} of ${totalDecided} closed` : "Draft & Submitted excluded",
            color: totalDecided === 0 ? "text-muted-foreground text-base" : winRatePct >= 50 ? "text-green-400" : winRatePct > 0 ? "text-amber-400" : "text-muted-foreground",
          },
        ].map(t => (
          <div key={t.label} className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-4">
            <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-2">{t.label}</p>
            <p className={`text-2xl font-black ${t.color}`}>{t.value}</p>
            <p className="text-xs text-muted-foreground mt-0.5">{t.sub}</p>
          </div>
        ))}
      </div>

      {/* 4-tab client component */}
      <PipelineClient data={data} />
    </div>
  )
}
