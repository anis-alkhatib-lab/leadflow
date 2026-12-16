"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CircleDot, Pencil } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import { useApi, write } from "@/lib/api";
import type { Activity, Lead, LeadDetails, Stage } from "@/lib/types";
import { Badge, ErrorState, Loading, PageHeader, Stamp, useToast } from "./common";
import { LeadForm } from "./lead-form";
import { StageSelector } from "./pipeline";
import { Button } from "./ui/button";

const historyLabels = {
  created: "activityCreated", assigned: "activityAssigned", edited: "activityEdited", follow_up: "activityFollowUp",
} as const;

function Timeline({ items }: { items: Activity[] }) {
  const t = useTranslations();
  return <ol className="timeline">
    {items.map((item) => <li key={item.id}><CircleDot size={13} /><div>
      {item.kind === "stage" && item.previous_stage && item.stage
        ? t("activityStage", { previous: t(item.previous_stage), current: t(item.stage) })
        : item.kind !== "stage" && t(historyLabels[item.kind])}
      <Stamp value={item.created_at} time />
    </div></li>)}
  </ol>;
}

export function LeadDetailsScreen({ id }: { id: number }) {
  const t = useTranslations();
  const locale = useLocale();
  const toast = useToast();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const path = `/leads/${id}`;
  const result = useApi<LeadDetails>(path);
  const update = useMutation({
    mutationFn: (stage: Stage | null) => stage
      ? write<Lead>(`${path}/stage`, "PATCH", { stage })
      : write<Lead>(`${path}/assign`, "POST"),
    onSuccess: async (_, stage) => { await cache.invalidateQueries(); toast(t(stage ? "stageUpdated" : "assigned")); },
  });
  if (result.isPending) return <Loading />;
  if (result.isError) return <ErrorState error={result.error} retry={() => void result.refetch()} />;
  const { lead, activity } = result.data;
  return <>
    <div className="mb-3"><Button variant="ghost" size="small" asChild><Link href={`/${locale}/leads`}><ArrowLeft size={15} className="mirror" />{t("backToLeads")}</Link></Button></div>
    <PageHeader title={lead.name} description={lead.company || lead.city || t("leadDetails")}
      actions={<><StageSelector lead={lead} disabled={update.isPending} change={(stage) => update.mutate(stage)} />
        <Button onClick={() => setOpen(true)} variant="outline"><Pencil size={15} />{t("editLead")}</Button></>} />
    <div className="stack">
      {update.isError && <ErrorState error={update.error} />}
      <div className="two-panels">
        <section className="panel">
          <header className="section-heading"><h2>{t("contactInfo")}</h2></header>
          <div className="panel-body pt-0"><dl className="definition-list">
            <div><dt>{t("email")}</dt><dd>{lead.email ? <bdi>{lead.email}</bdi> : "—"}</dd></div>
            <div><dt>{t("phone")}</dt><dd>{lead.phone ? <bdi dir="ltr">{lead.phone}</bdi> : "—"}</dd></div>
            <div><dt>{t("company")}</dt><dd><bdi>{lead.company || "—"}</bdi></dd></div>
            <div><dt>{t("city")}</dt><dd><bdi>{lead.city || "—"}</bdi></dd></div>
            <div><dt>{t("owner")}</dt><dd><bdi>{lead.agent?.name ?? t("unassigned")}</bdi></dd></div>
            <div><dt>{t("source")}</dt><dd>{t(lead.source)}</dd></div>
            <div><dt>{t("category")}</dt><dd><Badge value={lead.category} /></dd></div>
            <div><dt>{t("createdAt")}</dt><dd><Stamp value={lead.created_at} time /></dd></div>
            <div><dt>{t("followUp")}</dt><dd className="card-row"><Stamp value={lead.follow_up_at} time />{lead.overdue && <Badge value="overdue" />}</dd></div>
            <div><dt>{t("leadLanguage")}</dt><dd>{lead.locale === "en" ? "English" : "العربية"}</dd></div>
          </dl>
          {!lead.agent && <div className="mt-4"><Button variant="outline" onClick={() => update.mutate(null)} disabled={update.isPending}>{t("assignOwner")}</Button></div>}
          </div>
        </section>
        <section className="panel"><header className="section-heading"><h2>{t("activity")}</h2></header><Timeline items={activity} /></section>
      </div>
      <section className="panel"><header className="section-heading"><h2>{t("inquiry")}</h2></header>
        <p className="panel-body pt-0 inquiry" dir="auto">{lead.inquiry || t("noInquiry")}</p>
      </section>
    </div>
    {open && <LeadForm lead={lead} close={() => setOpen(false)} />}
  </>;
}
