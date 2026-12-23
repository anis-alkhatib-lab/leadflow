"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, FileUp } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { api, useApi, write } from "@/lib/api";
import type { Conflict, ImportResult, Outcome } from "@/lib/types";
import { Badge, Empty, ErrorState, LeadLink, Loading, PageHeader, Stamp } from "./common";
import { Field } from "./lead-form";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const outcomes: Outcome[] = ["created", "duplicate", "conflict", "rejected"];

function ConflictQueue() {
  const t = useTranslations();
  const cache = useQueryClient();
  const result = useApi<Conflict[]>("/conflicts");
  const resolve = useMutation({
    mutationFn: (id: number) => write(`/conflicts/${id}/resolve`, "POST"),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ["/conflicts"] }); },
  });
  return <section className="panel">
    <header className="section-heading"><div><h2>{t("conflictQueue")}</h2><p>{t("conflictQueueText")}</p></div></header>
    {result.isPending ? <Loading /> : result.isError ? <ErrorState error={result.error} retry={() => void result.refetch()} /> :
      result.data.length === 0 ? <Empty title={t("noConflicts")} /> : <div className="table-wrap" role="region" aria-label={t("conflictQueue")} tabIndex={0}>
        <table><thead><tr><th>{t("source")}</th><th>{t("date")}</th><th>{t("leads")}</th><th>{t("actions")}</th></tr></thead>
          <tbody>{result.data.map((event) => <tr key={event.id}>
            <td>{t(event.source)}</td><td><Stamp value={event.created_at} time /></td>
            <td><div className="table-actions">{event.conflict_ids.map((id) => <LeadLink key={id} identifier={id}>{t("matchingLead", { id })}</LeadLink>)}</div></td>
            <td><Button variant="outline" size="small" disabled={resolve.isPending} onClick={() => resolve.mutate(event.id)}>{t("reviewed")}</Button></td>
          </tr>)}</tbody>
        </table>
      </div>}
    {resolve.isError && <ErrorState error={resolve.error} />}
  </section>;
}

export function Intake() {
  const t = useTranslations();
  const format = useFormatter();
  const cache = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({
    mutationFn: (selected: File) => {
      const body = new FormData();
      body.append("file", selected);
      return api<ImportResult>("/imports/csv", { method: "POST", body });
    },
    onSuccess: () => { void cache.invalidateQueries(); },
  });
  return <>
    <PageHeader title={t("intake")} description={t("intakeText")}
      actions={<Button asChild variant="outline"><a href="/sample-leads.csv" download><Download size={15} />{t("downloadCsv")}</a></Button>} />
    <div className="stack">
      <section className="panel"><form className="form" onSubmit={(event) => {
        event.preventDefault();
        if (file) upload.mutate(file);
      }}>
        <Field label={t("pickFile")}><Input className="file-input" type="file" accept=".csv,text/csv" onChange={(event) => { setFile(event.target.files?.[0] ?? null); upload.reset(); }} disabled={upload.isPending} /></Field>
        <p className="muted text-xs">{t("uploadHint")}</p>
        {upload.isError && <ErrorState error={upload.error} />}
        <div><Button type="submit" disabled={!file || upload.isPending}><FileUp size={15} />{t(upload.isPending ? "loading" : "uploadCsv")}</Button></div>
      </form></section>
      {upload.data && <section className="panel">
        <header className="section-heading"><h2>{t("importResults")}</h2></header>
        <div className="result-stats">{outcomes.map((key) => <div key={key}><span><Badge value={key} /></span>
          <strong data-testid={`import-${key}`}>{format.number(upload.data.totals[key])}</strong>
        </div>)}</div>
        <div className="table-wrap" role="region" tabIndex={0} aria-label={t("importResults")}>
          <table><thead><tr><th>{t("line")}</th><th>{t("outcome")}</th><th>{t("details")}</th></tr></thead>
            <tbody>{upload.data.rows.map((row) => <tr key={row.line}><td>{format.number(row.line)}</td>
              <td><Badge value={row.outcome} /></td>
              <td>{row.errors.map((error, index) => <div key={index}>{t.has(error.field) ? `${t(error.field)} · ` : ""}{t(error.code)}</div>)}
                {row.lead_id && <LeadLink identifier={row.lead_id}>{t("viewLead")}</LeadLink>}
                <div className="table-actions">{row.conflict_ids?.map((id) => <LeadLink key={id} identifier={id}>{t("matchingLead", { id })}</LeadLink>)}</div>
              </td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>}
      <ConflictQueue />
    </div>
  </>;
}
