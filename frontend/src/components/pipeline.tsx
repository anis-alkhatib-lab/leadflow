"use client";

import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Clock3, Inbox, Mail, Phone, Search, UserRound } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { useApi } from "@/lib/api";
import { demoReadOnly } from "@/lib/demo";
import { initialLeadFilters, overviewLeadPath, pipelineLeadQuery, type LeadFilters, type QueueView } from "@/lib/lead-filters";
import { stages, type DashboardData, type Lead, type Stage } from "@/lib/types";
import { Avatar, ErrorState, LeadLink, Loading, Stamp } from "./common";
import { FiltersBar } from "./lead-filters";
import { NewLeadButton } from "./lead-form";
import { StageSelector, useStageUpdate } from "./stage-update";
import { Button } from "./ui/button";
import styles from "./pipeline.module.css";

const queueViews = [
  { key: "all", icon: Inbox },
  { key: "overdue", icon: Clock3 },
  { key: "unassigned", icon: UserRound },
] as const;
const pageSize = 12;

function QueueLead({ lead, selected, open }: { lead: Lead; selected: boolean; open: () => void }) {
  const t = useTranslations();
  return <li>
    <button type="button" className={styles.lead} data-lead-id={lead.id} aria-pressed={selected} onClick={open}>
      <Avatar name={lead.name} />
      <span>
        <span className={styles.leadName}><bdi>{lead.name}</bdi></span>
        <span className={styles.company}><bdi>{lead.company || lead.city || lead.email || lead.phone}</bdi></span>
        <span className={styles.tags}>
          <span className={styles.stageTag} data-stage={lead.stage}>{t(lead.stage)}</span>
          {lead.overdue && <span className={styles.late}><Clock3 size={12} aria-hidden="true" />{t("overdue")}</span>}
          {!lead.agent && <span className={styles.unassigned}>{t("unassigned")}</span>}
        </span>
      </span>
      <ChevronRight className={styles.chevron} size={16} aria-hidden="true" />
    </button>
  </li>;
}

function QueueLeadDetails({ lead, pending, move, children }: {
  lead: Lead; pending: boolean; move: (stage: Stage) => void; children: React.ReactNode;
}) {
  const t = useTranslations();
  return <>
    <div className={styles.identity}>
      <Avatar name={lead.name} />
      <div className={styles.identityText}>
        <h2><bdi>{lead.name}</bdi></h2>
        {(lead.company || lead.city) && <p>
          <bdi>{lead.company}</bdi>{lead.company && lead.city && " · "}<bdi>{lead.city}</bdi>
        </p>}
        {lead.email && <p className={styles.contact}><Mail size={14} aria-hidden="true" /><bdi>{lead.email}</bdi></p>}
        {lead.phone && <p className={styles.contact}><Phone size={14} aria-hidden="true" /><bdi dir="ltr">{lead.phone}</bdi></p>}
      </div>
    </div>
    <ol className={styles.timeline} aria-label={t("stage")}>
      {stages.map((stage) => <li key={stage} className={styles.step} aria-current={lead.stage === stage ? "step" : undefined}>
        {t(stage)}
      </li>)}
    </ol>
    {!demoReadOnly && <div className={styles.actions}>
      <div>
        <span>{t("queue.move")}</span>
        <StageSelector lead={lead} disabled={pending} change={move} />
      </div>
      {children}
    </div>}
    <div className={styles.detailContent}>
      {lead.overdue && <p className={styles.alert}><Clock3 size={16} aria-hidden="true" />{t("overdueNote")}</p>}
      <section className={styles.inquiry}>
        <h3>{t("queue.inquiry")}</h3>
        <p dir="auto">{lead.inquiry || t("noInquiry")}</p>
      </section>
      <section className={styles.record}>
        <h3>{t("leadDetails")}</h3>
        <dl className={styles.facts}>
          <div><dt>{t("owner")}</dt><dd>{lead.agent ? <bdi>{lead.agent.name}</bdi> : <span className={styles.unassigned}>{t("unassigned")}</span>}</dd></div>
          <div><dt>{t("source")}</dt><dd>{t(lead.source)}</dd></div>
          <div><dt>{t("category")}</dt><dd>{t(lead.category)}</dd></div>
          <div><dt>{t("queue.received")}</dt><dd><Stamp value={lead.created_at} time /></dd></div>
        </dl>
        <LeadLink identifier={lead.id}>{t("viewLead")}</LeadLink>
      </section>
    </div>
  </>;
}

export function Pipeline() {
  const t = useTranslations();
  const format = useFormatter();
  const [view, setView] = useState<QueueView>("all");
  const [filters, setFilters] = useState(initialLeadFilters);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<number>();
  const [showDetail, setShowDetail] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const detail = useRef<HTMLElement>(null);
  const queueScroll = useRef(0);
  const restoreStageFocus = useRef<number | null>(null);
  const mutation = useStageUpdate();
  const cache = useQueryClient();

  const q = search.trim();
  const counts = useApi<DashboardData>(overviewLeadPath(filters, q));
  const query = pipelineLeadQuery(filters, view, q, pageSize);
  const results = useInfiniteQuery(query);
  const leads = results.data?.pages.flatMap((page) => page.items) ?? [];
  const selected = leads.find((lead) => lead.id === selectedId) ?? leads[0];
  const mobileDetail = showDetail && selected?.id === selectedId;
  const total = results.data?.pages[0]?.total;

  useEffect(() => {
    if (mobileDetail && window.matchMedia("(max-width: 720px)").matches) back.current?.focus();
  }, [mobileDetail]);

  useEffect(() => {
    if (mutation.isPending || results.isFetching || restoreStageFocus.current === null) return;
    const target = restoreStageFocus.current === selected?.id ? detail.current?.querySelector("select") : searchInput.current;
    restoreStageFocus.current = null;
    const focused = document.activeElement;
    if (focused === document.body || focused === target) target?.focus();
  }, [mutation.isPending, results.isFetching, selected?.id]);

  function loadMore() {
    if (!results.data || results.isFetching) return;
    // Offset boundaries can move while the queue is idle. Read the expanded range from page one.
    void cache.fetchInfiniteQuery({ ...query, pages: results.data.pages.length + 1, staleTime: 0 })
      .catch(() => { /* The query exposes read errors. */ });
  }

  function updateCriteria({
    filters: nextFilters = filters, view: nextView = view, search: nextSearch = search,
  }: { filters?: LeadFilters; view?: QueueView; search?: string }) {
    const [nextKey] = pipelineLeadQuery(nextFilters, nextView, nextSearch.trim(), pageSize).queryKey;
    if (nextKey !== query.queryKey[0]) {
      cache.removeQueries({ queryKey: [nextKey], exact: true, type: "inactive" });
      setSelectedId(undefined);
      setShowDetail(false);
    }
    setFilters(nextFilters);
    setView(nextView);
    setSearch(nextSearch);
  }

  function retryQueueRead() {
    if (results.isFetching) return;
    restoreStageFocus.current = selected?.id ?? null;
    void results.refetch();
  }

  function openLead(lead: Lead) {
    queueScroll.current = window.scrollY;
    setSelectedId(lead.id);
    setShowDetail(true);
  }

  function backToQueue() {
    setShowDetail(false);
    requestAnimationFrame(() => {
      const row = list.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
      (row ?? searchInput.current)?.focus({ preventScroll: true });
      window.scrollTo(0, queueScroll.current);
    });
  }

  return <section className={styles.queue} data-show-detail={mobileDetail}>
    <header className={styles.masthead}>
      <div className={styles.mastheadTop}>
        <h1>{t("queue.title")}</h1>
        <NewLeadButton />
      </div>
      <div className={styles.metrics} role="group" aria-label={t("queue.views")}>
        {queueViews.map(({ key, icon: Icon }) => {
          const count = counts.data?.[key === "all" ? "total" : key];
          return <button key={key} type="button" className={styles.metric} data-filter={key}
            aria-pressed={view === key} onClick={() => updateCriteria({ view: key })}>
            <Icon size={16} aria-hidden="true" />
            <strong>{count === undefined ? "—" : format.number(count)}</strong>
            <span>{t(`queue.${key}`)}</span>
          </button>;
        })}
      </div>
    </header>
    <details className={styles.filters}>
      <summary>{t("queue.filters")}</summary>
      <FiltersBar dashboard values={filters} update={(values) => updateCriteria({ filters: values })}
        clear={() => updateCriteria({ filters: initialLeadFilters })} />
    </details>
    {results.isRefetchError && <ErrorState error={results.error} message={t("queue.refreshFailed")} retry={retryQueueRead} />}
    <div className={styles.workbench}>
      <section className={styles.listPane} aria-label={t("queue.list")}>
        {counts.isError && <ErrorState error={counts.error} retry={() => void counts.refetch()} />}
        <div className={styles.listHeader}>
          <div className={styles.listTitle}>
            <h2>{t(`queue.${view}`)}</h2>
            <span aria-live="polite">{total === undefined ? "—" : format.number(total)}</span>
          </div>
          <label className={styles.search}>
            <Search size={16} aria-hidden="true" />
            <input ref={searchInput} type="search" aria-label={t("search")} placeholder={t("search")}
              maxLength={120} value={search} onChange={(event) => updateCriteria({ search: event.target.value })} />
          </label>
        </div>
        {results.isPending && <Loading />}
        {results.isError && !results.data && <ErrorState error={results.error} retry={() => void results.refetch()} />}
        {total === 0 && <p className={styles.empty}>{t("emptyLeads")}</p>}
        <ul ref={list} className={styles.list} role="list">
          {leads.map((lead) => <QueueLead key={lead.id} lead={lead} selected={selected?.id === lead.id}
            open={() => openLead(lead)} />)}
        </ul>
        {results.hasNextPage && <div className={styles.pagination}>
          <Button variant="outline" size="small" disabled={results.isFetching} onClick={loadMore}>
            {t(results.isFetching ? "loading" : "loadMore")}
          </Button>
        </div>}
      </section>
      <section ref={detail} className={styles.detailPane} aria-label={t("queue.selected")}>
        <button ref={back} type="button" className={styles.back} onClick={backToQueue}>
          <ArrowLeft size={17} aria-hidden="true" />{t("queue.back")}
        </button>
        {selected ? <QueueLeadDetails key={selected.id} lead={selected} pending={mutation.isPending}
          move={(stage) => {
            if (stage === selected.stage) return;
            if (detail.current?.contains(document.activeElement)) restoreStageFocus.current = selected.id;
            mutation.mutate({ id: selected.id, stage });
          }}>
          {mutation.isError && mutation.variables?.id === selected.id && <ErrorState error={mutation.error}
            retry={() => {
              restoreStageFocus.current = selected.id;
              mutation.retry();
            }} />}
        </QueueLeadDetails> : !results.isPending && <p className={styles.empty}>{t("queue.choose")}</p>}
      </section>
    </div>
  </section>;
}
