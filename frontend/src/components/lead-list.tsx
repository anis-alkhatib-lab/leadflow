"use client";

import { Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useDeferredValue, useState } from "react";
import { queryString, useApi } from "@/lib/api";
import { normalizeDateInput } from "@/lib/date-input";
import { categories, sources, stages, type Agent, type Lead, type Page } from "@/lib/types";
import { Avatar, Badge, Empty, ErrorState, LeadLink, Loading, PageHeader, Pager, Select, Stamp } from "./common";
import { NewLeadButton } from "./lead-form";
import { Button } from "./ui/button";
import { DateField } from "./ui/date-field";
import { Input } from "./ui/input";

export type LeadFilters = { source: string; agent: string; date_from: string; date_to: string };
export const initialFilters: LeadFilters = { source: "", agent: "", date_from: "", date_to: "" };

function DateFilter({ label, value, update }: { label: string; value: string; update: (date: string) => void }) {
  const t = useTranslations();
  const [draft, setDraft] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  return <DateField label={label} value={draft ?? value}
    error={touched && draft !== null ? t("invalidDateFormat") : undefined}
    onBlur={() => setTouched(true)} onChange={(input) => {
      const date = normalizeDateInput(input, false);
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
      <option value="">{t("allOwners")}</option><option value="0">{t("unassigned")}</option>
      {agents.data?.map((agent) => <option value={agent.id} key={agent.id}>{agent.name}</option>)}
    </Select></label>
    <DateFilter key={`from-${reset}`} label={t("from")} value={values.date_from} update={(date) => update({ ...values, date_from: date })} />
    <DateFilter key={`to-${reset}`} label={t("to")} value={values.date_to} update={(date) => update({ ...values, date_to: date })} />
    <Button variant="ghost" onClick={() => { setReset((version) => version + 1); clear(); }}>{t("clear")}</Button>
    {agents.isError && <ErrorState error={agents.error} retry={() => void agents.refetch()} />}
  </div>;
}

export function LeadTable({ rows, recent = false }: { rows: Lead[]; recent?: boolean }) {
  const t = useTranslations();
  if (!rows.length) return <Empty title={t("emptyLeads")} text={t("emptyLeadsText")} />;
  return <div className="table-wrap" tabIndex={0} role="region" aria-label={t(recent ? "recentLeads" : "leads")}>
    <table className="table-min">
      <thead><tr><th>{t("lead")}</th><th>{t("stage")}</th>
        {!recent && <th>{t("category")}</th>}<th>{t("source")}</th><th>{t("owner")}</th><th>{t("createdAt")}</th>
      </tr></thead>
      <tbody>{rows.map((row) => <tr key={row.id}>
        <td><div className="table-person"><Avatar name={row.name} /><div>
          <LeadLink identifier={row.id}><bdi>{row.name}</bdi></LeadLink>
          <small><bdi>{row.company || row.email || row.phone}</bdi></small>
        </div></div></td>
        <td><div className="card-row"><Badge value={row.stage} />{row.overdue && <Badge value="overdue" />}</div></td>
        {!recent && <td><Badge value={row.category} /></td>}<td>{t(row.source)}</td>
        <td>{row.agent ? <span className="table-owner"><Avatar name={row.agent.name} size="small" /><bdi>{row.agent.name}</bdi></span> : <span className="muted">{t("unassigned")}</span>}</td>
        <td><Stamp value={row.created_at} /></td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export function LeadList() {
  const t = useTranslations();
  const params = useSearchParams();
  const [filters, setFilters] = useState<LeadFilters>({ ...initialFilters, agent: params.get("agent") ?? "" });
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const [stage, setStage] = useState("");
  const [category, setCategory] = useState("");
  const [sort, setSort] = useState("newest");
  const [page, setPage] = useState(1);
  const result = useApi<Page<Lead>>(`/leads${queryString({ ...filters, q: deferred, stage, category, sort, page })}`);
  function clear() {
    setPage(1); setFilters(initialFilters); setQuery(""); setStage(""); setCategory(""); setSort("newest");
  }
  return <>
    <PageHeader title={t("leads")} description={t("leadsText")} actions={<NewLeadButton />} />
    <div className="stack">
      <FiltersBar values={filters} update={(next) => { setFilters(next); setPage(1); }} clear={clear}>
        <label className="search-field"><span>{t("search")}</span><div className="search-input"><Search size={16} />
          <Input type="search" value={query} maxLength={120} placeholder={t("searchHint")} onChange={(e) => { setQuery(e.target.value); setPage(1); }} />
        </div></label>
        <label><span>{t("stage")}</span><Select value={stage} onChange={(e) => { setStage(e.target.value); setPage(1); }}>
          <option value="">{t("allStages")}</option>{stages.map((key) => <option key={key} value={key}>{t(key)}</option>)}
        </Select></label>
        <label><span>{t("category")}</span><Select value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }}>
          <option value="">{t("allCategories")}</option>{categories.map((key) => <option key={key} value={key}>{t(key)}</option>)}
        </Select></label>
        <label><span>{t("sort")}</span><Select value={sort} onChange={(e) => { setSort(e.target.value); setPage(1); }}>
          <option value="newest">{t("newest")}</option><option value="oldest">{t("oldest")}</option>
          <option value="name">{t("sortName")}</option><option value="stage">{t("sortStage")}</option>
        </Select></label>
      </FiltersBar>
      <section className="panel">
        {result.isPending ? <Loading /> : result.isError ? <ErrorState error={result.error} retry={() => void result.refetch()} /> :
          <><LeadTable rows={result.data.items} /><Pager page={page} total={result.data.total} change={setPage} /></>}
      </section>
    </div>
  </>;
}
