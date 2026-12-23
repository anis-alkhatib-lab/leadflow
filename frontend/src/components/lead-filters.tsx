"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { useApi } from "@/lib/api";
import { normalizeLeadFilterDate, unassignedLeadOwner, type LeadFilters } from "@/lib/lead-filters";
import { sources, type Agent } from "@/lib/types";
import { ErrorState, Select } from "./common";
import { Button } from "./ui/button";
import { DateField } from "./ui/date-field";

function DateFilter({ label, value, update }: { label: string; value: string; update: (date: string) => void }) {
  const t = useTranslations();
  const [draft, setDraft] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  return <DateField label={label} value={draft ?? value}
    error={touched && draft !== null ? t("invalidDateFormat") : undefined}
    onBlur={() => setTouched(true)} onChange={(input) => {
      const date = normalizeLeadFilterDate(input);
      if (date === null) {
        setDraft(input);
      } else {
        setDraft(null);
        setTouched(false);
        update(date);
      }
    }} />;
}

export function FiltersBar({ values, update, children, clear, dashboard }: {
  values: LeadFilters; update: (values: LeadFilters) => void; children?: React.ReactNode;
  clear: () => void; dashboard?: boolean;
}) {
  const t = useTranslations();
  const [reset, setReset] = useState(0);
  const agents = useApi<Agent[]>("/agents");
  return <div className={`panel filters ${dashboard ? "dashboard-filters" : ""}`}>
    {children}
    <label><span>{t("source")}</span><Select value={values.source} onChange={(e) => update({ ...values, source: e.target.value })}>
      <option value="">{t("allSources")}</option>
      {sources.map((source) => <option value={source} key={source}>{t(source)}</option>)}
    </Select></label>
    <label><span>{t("owner")}</span><Select value={values.agent} onChange={(e) => update({ ...values, agent: e.target.value })}>
      <option value="">{t("allOwners")}</option><option value={unassignedLeadOwner}>{t("unassigned")}</option>
      {agents.data?.map((agent) => <option value={agent.id} key={agent.id}>{agent.name}</option>)}
    </Select></label>
    <DateFilter key={`from-${reset}`} label={t("from")} value={values.date_from} update={(date) => update({ ...values, date_from: date })} />
    <DateFilter key={`to-${reset}`} label={t("to")} value={values.date_to} update={(date) => update({ ...values, date_to: date })} />
    <Button variant="ghost" onClick={() => { setReset((version) => version + 1); clear(); }}>{t("clear")}</Button>
    {agents.isError && <ErrorState error={agents.error} retry={() => void agents.refetch()} />}
  </div>;
}
