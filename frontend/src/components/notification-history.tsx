"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, RotateCcw } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { queryString, useApi, write } from "@/lib/api";
import type { Attempt, DeliveryStatus, Notification, Page } from "@/lib/types";
import { Badge, Empty, ErrorState, LeadLink, Loading, Modal, PageHeader, Pager, Select, Stamp, useToast } from "./common";
import { Button } from "./ui/button";

function Attempts({ item, close }: { item: Notification; close: () => void }) {
  const t = useTranslations();
  const result = useApi<Attempt[]>(`/notifications/${item.id}/attempts`, { poll: 3000 });
  return <Modal title={t("deliveryAttempts")} description={item.subject} close={close}>
    <div className="panel-body">
      {result.isPending ? <Loading /> : result.isError ? <ErrorState error={result.error} retry={() => void result.refetch()} /> :
        result.data.length === 0 ? <Empty title={t("noAttempts")} /> : <div className="stack">
          {result.data.map((attempt) => <div key={attempt.id}><div className="card-row">
            <Badge value={attempt.status} /><Stamp value={attempt.created_at} time /></div>
            {attempt.error && <p className="attempt-error" dir="auto">{attempt.error}</p>}</div>)}
        </div>}
    </div>
  </Modal>;
}

export function NotificationHistory() {
  const t = useTranslations();
  const f = useFormatter();
  const cache = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<Notification | null>(null);
  const result = useApi<Page<Notification>>(`/notifications${queryString({ status, page })}`, { poll: 3000 });
  const retry = useMutation({
    mutationFn: (id: number) => write<{ status: DeliveryStatus }>(`/notifications/${id}/retry`, "POST"),
    onSuccess: ({ status }) => {
      setPage(1);
      setStatus("");
      void cache.invalidateQueries();
      toast(t(status === "pending" ? "retried" : status === "cancelled" ? "notificationCancelled" : status));
    },
  });
  return <>
    <PageHeader title={t("notifications")} description={t("notificationsText")}
      actions={<Button asChild variant="outline"><a href="http://127.0.0.1:8025" target="_blank" rel="noreferrer">{t("mailpit")}<ExternalLink size={14} className="mirror" /></a></Button>} />
    <section className="panel">
      <header className="section-heading">
        <Select aria-label={t("status")} value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
          <option value="">{t("allStatuses")}</option><option value="pending">{t("pending")}</option>
          <option value="sent">{t("sent")}</option><option value="failed">{t("failed")}</option>
          <option value="cancelled">{t("cancelled")}</option>
        </Select>
      </header>
      {retry.isError && <ErrorState error={retry.error} />}
      {result.isPending ? <Loading /> : result.isError ? <ErrorState error={result.error} retry={() => void result.refetch()} /> :
        result.data.total === 0 ? <Empty title={t("noNotifications")} text={t("noNotificationsText")} /> : <>
          <div className="table-wrap" tabIndex={0} role="region" aria-label={t("notifications")}>
            <table className="table-min"><thead><tr><th>{t("type")}</th><th>{t("recipient")}</th><th>{t("status")}</th>
              <th>{t("date")}</th><th>{t("attempts")}</th><th>{t("actions")}</th></tr></thead>
              <tbody>{result.data.items.map((item) => <tr key={item.id}>
                <td><Badge value={item.kind} /><small className="table-note"><LeadLink identifier={item.lead_id}>{t("matchingLead", { id: f.number(item.lead_id) })}</LeadLink></small></td>
                <td><bdi>{item.recipient}</bdi></td><td><Badge value={item.status} /></td>
                <td><Stamp value={item.sent_at ?? item.created_at} time /></td>
                <td><Button size="small" variant="ghost" onClick={() => setDetail(item)} aria-label={`${t("attempts")} · ${item.subject}`}>{f.number(item.attempts)}</Button></td>
                <td>{item.status === "failed" && <Button variant="outline" size="small" disabled={retry.isPending} onClick={() => retry.mutate(item.id)}><RotateCcw size={13} />{t("retry")}</Button>}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <Pager page={page} total={result.data.total} change={setPage} /></>}
    </section>
    {detail && <Attempts item={detail} close={() => setDetail(null)} />}
  </>;
}
