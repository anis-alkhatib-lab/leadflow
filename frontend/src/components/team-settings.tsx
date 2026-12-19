"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Clock3, Plus, RotateCcw } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { useApi, write } from "@/lib/api";
import type { Agent, AutomationSettings, N8nStatus } from "@/lib/types";
import { Avatar, Badge, Empty, ErrorState, Loading, Modal, PageHeader, Stamp, useToast } from "./common";
import { contactEmail, Field } from "./lead-form";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const agentSchema = z.object({
  name: z.string().trim().min(1, "requiredName").max(120, "too_long"),
  email: z.string().trim().pipe(contactEmail),
  active: z.boolean(),
});
type AgentValues = z.input<typeof agentSchema>;

function AgentForm({ agent, close }: { agent?: Agent; close: () => void }) {
  const t = useTranslations();
  const cache = useQueryClient();
  const toast = useToast();
  const { handleSubmit, register, formState: { errors } } = useForm<AgentValues>({
    resolver: zodResolver(agentSchema),
    defaultValues: agent ?? { name: "", email: "", active: true },
  });
  const save = useMutation({
    mutationFn: (values: AgentValues) => write<Agent>(agent ? `/agents/${agent.id}` : "/agents", agent ? "PUT" : "POST", values),
    onSuccess: () => { void cache.invalidateQueries(); toast(t("agentSaved")); close(); },
  });
  return <Modal title={t(agent ? "editAgent" : "addAgent")} close={close}>
    <form className="form" noValidate onSubmit={handleSubmit((values) => save.mutate(values))}>
      <Field label={t("name")} error={errors.name?.message && t(errors.name.message)}><Input {...register("name")} dir="auto" aria-invalid={Boolean(errors.name)} /></Field>
      <Field label={t("email")} error={errors.email?.message && t(errors.email.message)}><Input {...register("email")} dir="ltr" type="email" aria-invalid={Boolean(errors.email)} /></Field>
      <label className="checkbox-label"><input type="checkbox" {...register("active")} />{t("active")}</label>
      {save.isError && <ErrorState error={save.error} />}
      <div className="form-footer"><Button variant="outline" onClick={close}>{t("cancel")}</Button>
        <Button type="submit" disabled={save.isPending}>{t(save.isPending ? "loading" : "save")}</Button></div>
    </form>
  </Modal>;
}

export function Agents() {
  const t = useTranslations();
  const toast = useToast();
  const cache = useQueryClient();
  const [edit, setEdit] = useState<Agent | "new" | null>(null);
  const result = useApi<Agent[]>("/agents");
  const toggle = useMutation({
    mutationFn: ({ id, name, email, active }: Agent) => write<Agent>(`/agents/${id}`, "PUT", { name, email, active: !active }),
    onSuccess: () => { void cache.invalidateQueries(); toast(t("agentSaved")); },
  });
  return <>
    <PageHeader title={t("agents")} description={t("agentsText")}
      actions={<Button onClick={() => setEdit("new")}><Plus size={16} />{t("addAgent")}</Button>} />
    <section className="panel">
      {toggle.isError && <ErrorState error={toggle.error} />}
      {result.isPending ? <Loading /> : result.isError ? <ErrorState error={result.error} retry={() => void result.refetch()} /> :
        result.data.length === 0 ? <Empty title={t("emptyAgents")} text={t("emptyAgentsText")} /> :
          <div className="table-wrap" tabIndex={0} role="region" aria-label={t("agents")}>
            <table><thead><tr><th>{t("agent")}</th><th>{t("email")}</th><th>{t("status")}</th><th>{t("actions")}</th></tr></thead>
              <tbody>{result.data.map((agent) => <tr key={agent.id}>
                <td><div className="table-person"><Avatar name={agent.name} /><bdi>{agent.name}</bdi></div></td>
                <td><bdi>{agent.email}</bdi></td><td><Badge value={agent.active ? "active" : "inactive"} /></td>
                <td><div className="table-actions"><Button size="small" variant="outline" onClick={() => setEdit(agent)}>{t("editAgent")}</Button>
                  <Button size="small" variant="ghost" disabled={toggle.isPending} onClick={() => toggle.mutate(agent)}>{t(agent.active ? "deactivate" : "activate")}</Button></div></td>
              </tr>)}</tbody>
            </table>
          </div>}
    </section>
    {edit && <AgentForm agent={edit === "new" ? undefined : edit} close={() => setEdit(null)} />}
  </>;
}

const keywordList = (value: string) => [...new Set(value.split(/[,،]/).map((part) => part.trim()).filter(Boolean))];
const keywordSchema = z.string().refine((value) =>
  keywordList(value).length <= 30 && keywordList(value).every((part) => part.length <= 120), "too_long");
const rulesSchema = z.object({ sales: keywordSchema, rental: keywordSchema });
const followUpRules = [
  ["assignmentRule", "assignmentText"], ["reminderRule", "reminderText"], ["scheduleRule", "scheduleText"],
] as const;

function SettingsForm({ data }: { data: AutomationSettings }) {
  const t = useTranslations();
  const f = useFormatter();
  const toast = useToast();
  const cache = useQueryClient();
  const { handleSubmit, register, formState: { errors } } = useForm<z.input<typeof rulesSchema>>({
    resolver: zodResolver(rulesSchema),
    defaultValues: { sales: data.rules.sales.join(", "), rental: data.rules.rental.join(", ") },
  });
  const save = useMutation({
    mutationFn: ({ sales, rental }: z.input<typeof rulesSchema>) =>
      write("/settings/rules", "PUT", { sales: keywordList(sales), rental: keywordList(rental) }),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ["/settings"] }); toast(t("saved")); },
  });
  const clock = useMutation({
    mutationFn: (hours: number) => write("/settings/clock", "PUT", { hours }),
    onSuccess: async () => { await cache.invalidateQueries(); toast(t("clockUpdated")); },
  });
  return <div className="stack">
    <div className="two-panels">
      <section className="panel"><header className="section-heading"><div><h2>{t("keywordRules")}</h2><p>{t("keywordText")}</p></div></header>
        <form className="form pt-0" onSubmit={handleSubmit((values) => save.mutate(values))}>
          <Field label={t("salesKeywords")} error={errors.sales?.message && t(errors.sales.message)}><textarea className="input" dir="auto" {...register("sales")} /></Field>
          <Field label={t("rentalKeywords")} error={errors.rental?.message && t(errors.rental.message)}><textarea className="input" dir="auto" {...register("rental")} /></Field>
          {save.isError && <ErrorState error={save.error} />}
          <div><Button type="submit" disabled={save.isPending}>{t(save.isPending ? "loading" : "save")}</Button></div>
        </form></section>
      <section className="panel"><header className="section-heading"><h2>{t("followUpRules")}</h2></header>
        <div className="panel-body pt-0 rule-list">{followUpRules.map(([title, detail]) => <div key={title} className="rule-row">
          <div><h3>{t(title)}</h3><p>{t(detail)}</p></div><Badge value="enabled" />
        </div>)}</div></section>
    </div>
    {data.demo_mode && <section className="panel">
      <header className="section-heading"><div><h2>{t("demoClock")}</h2><p>{t("demoClockText")}</p></div></header>
      <div className="panel-body pt-0 stack"><div className="clock-line">
        <Clock3 size={17} /><strong><Stamp value={data.now} time /></strong><span className="badge">{t("clockValue", { hours: f.number(data.clock_hours) })}</span>
      </div>
      {clock.isError && <ErrorState error={clock.error} />}
      <div className="clock-line">
        <Button onClick={() => clock.mutate(data.clock_hours + 24)} disabled={clock.isPending || data.clock_hours + 24 > 2160}>{t("advanceClock")}</Button>
        <Button variant="outline" onClick={() => clock.mutate(0)} disabled={clock.isPending || data.clock_hours === 0}><RotateCcw size={14} />{t("resetClock")}</Button>
      </div></div>
    </section>}
  </div>;
}

function WorkflowStatus() {
  const t = useTranslations("n8nStatus");
  const result = useApi<N8nStatus>("/settings/n8n");
  const data = result.data;
  return <section className="panel">
    <header className="section-heading">
      <div><h2>{t("title")}</h2><p>{t(data?.available ? "available" : result.isPending ? "loading" : "unavailable")}</p></div>
      {data?.editor_url && <Button asChild size="small" variant="outline">
        <a href={data.editor_url} target="_blank" rel="noreferrer">{t("openEditor")}</a>
      </Button>}
    </header>
    {data && <div className="panel-body pt-0 stack">
      <p>{t(data.reminder_owner === "n8n" ? "n8nOwner" : "leadflowOwner")}</p>
      <div className="rule-list">{data.workflows.map(({ key, enabled, recent }) => <div key={key} className="rule-row">
        <div>
          <h3>{t(`${key}.name`)}</h3><p>{t(`${key}.description`)}</p>
          <p>{t("recent")} · {recent === null
            ? t("historyUnavailable") : recent.length === 0 ? t("noRuns") : null}</p>
          {Boolean(recent?.length) && <ul>
            {recent?.map(({ status, started_at, stopped_at }, index) => <li key={`${started_at}-${index}`}>
              <Stamp value={stopped_at ?? started_at} time /> · {t(`run.${["success", "error", "running", "waiting", "canceled", "crashed"].includes(status ?? "") ? status : "unknown"}`)}
            </li>)}
          </ul>}
        </div>
        <span className="badge">{t(enabled === null ? "unknown" : enabled ? "enabled" : "disabled")}</span>
      </div>)}</div>
    </div>}
  </section>;
}

export function Automation() {
  const t = useTranslations();
  const result = useApi<AutomationSettings>("/settings");
  return <>
    <PageHeader title={t("automation")} description={t("automationText")} />
    <div className="stack">
      {result.isPending ? <Loading /> : result.isError ? <ErrorState error={result.error} retry={() => void result.refetch()} /> : <SettingsForm data={result.data} />}
      <WorkflowStatus />
    </div>
  </>;
}
