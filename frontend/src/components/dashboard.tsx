"use client";

import { ArrowUpRight, Clock3, Target, UsersRound } from "lucide-react";
import Link from "next/link";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { queryString, useApi } from "@/lib/api";
import type { DashboardData } from "@/lib/types";
import { ErrorState, Loading, PageHeader } from "./common";
import { NewLeadButton } from "./lead-form";
import { FiltersBar, initialFilters, LeadTable } from "./lead-list";
import { Button } from "./ui/button";

const sourceColors = { manual: "#087568", csv: "#4b809c", webhook: "#8a74a7" };

export function Dashboard() {
  const t = useTranslations();
  const f = useFormatter();
  const locale = useLocale();
  const [filters, setFilters] = useState(initialFilters);
  const result = useApi<DashboardData>(`/dashboard${queryString(filters)}`, { poll: 15000 });
  const data = result.data;
  const dateLabel = (value: string) => f.dateTime(new Date(`${value}T00:00:00Z`), { month: "short", day: "numeric" });
  const metrics = data && [
    { label: "totalLeads", note: "totalNote", value: f.number(data.total), icon: UsersRound, color: "" },
    { label: "overdueLeads", note: "overdueNote", value: f.number(data.overdue), icon: Clock3, color: "amber" },
    { label: "winRate", note: "winRateNote", value: data.won_rate === null ? "—" : f.number(data.won_rate / 100, { style: "percent", maximumFractionDigits: 1 }), icon: Target, color: "blue" },
  ];
  return <>
    <PageHeader title={t("dashboard")} description={t("overviewText")} actions={<NewLeadButton />} />
    <div className="stack">
      <FiltersBar dashboard values={filters} update={setFilters} clear={() => setFilters(initialFilters)} />
      {result.isPending && <section className="panel"><Loading /></section>}
      {result.isError && <ErrorState error={result.error} retry={() => void result.refetch()} />}
      {data && <>
        <div className="metrics">{metrics?.map(({ label, note, value, icon: Icon, color }) => <section key={label} className="panel metric">
          <h2 className="metric-head">{t(label)}<span className={`metric-icon ${color}`}><Icon size={17} /></span></h2>
          <strong className="metric-value" data-testid={label}>{value}</strong><p className="metric-note">{t(note)}</p>
        </section>)}</div>
        <div className="dashboard-charts">
          <section className="panel">
            <header className="section-heading"><div><h2>{t("leadVolume")}</h2><p>{t("volumeText")}</p></div></header>
            <div className="chart-shell">
              <ResponsiveContainer width="100%" height={169} minWidth={0}>
                <AreaChart data={data.trend} margin={{ left: 0, right: 12, top: 4, bottom: 1 }}>
                  <CartesianGrid vertical={false} stroke="#e1e9eb" strokeDasharray="3 3" />
                  <XAxis dataKey="date" reversed={locale === "ar"} tickFormatter={dateLabel} axisLine={false} tickLine={false} minTickGap={23} tick={{ fontSize: 10, fill: "#52666d" }} />
                  <YAxis width={28} allowDecimals={false} axisLine={false} tickLine={false} tickFormatter={(value: number) => f.number(value)} tick={{ fontSize: 10, fill: "#52666d" }} />
                  <Tooltip labelFormatter={(value) => dateLabel(String(value))} formatter={(value) => [f.number(Number(value)), t("totalLeads")]} contentStyle={{ borderRadius: 8, borderColor: "#dce5e7", fontSize: 12 }} />
                  <Area type="monotone" dataKey="count" stroke="#087568" strokeWidth={2} fill="#d9efea" isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </section>
          <section className="panel">
            <header className="section-heading"><div><h2>{t("leadSources")}</h2><p>{t("sourcesText")}</p></div></header>
            <div className="source-list">{data.sources.map(({ key, count }) => <div key={key}>
              <div className="source-label"><span className="source-dot" style={{ background: sourceColors[key] }} />{t(key)}<strong>{f.number(count)}</strong></div>
              <div className="source-track"><div className="source-fill" style={{ background: sourceColors[key], width: `${data.total ? count * 100 / data.total : 0}%` }} /></div>
            </div>)}</div>
          </section>
        </div>
        <section className="panel">
          <header className="section-heading"><h2>{t("recentLeads")}</h2><div className="heading-actions">
            {data.unassigned > 0 && <Button asChild size="small" variant="ghost"><Link href={`/${locale}/leads?agent=0`}>{t("unassigned")} ({f.number(data.unassigned)})</Link></Button>}
            <Button asChild size="small" variant="outline"><Link href={`/${locale}/leads`}>{t("viewAll")}<ArrowUpRight size={14} className="mirror" /></Link></Button>
          </div></header>
          <LeadTable rows={data.recent} recent />
        </section>
      </>}
    </div>
  </>;
}
