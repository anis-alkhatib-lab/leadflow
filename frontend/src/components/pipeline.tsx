"use client";

import {
  DndContext, DragOverlay, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors,
} from "@dnd-kit/core";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { GripVertical } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { api, queryString, write } from "@/lib/api";
import { stages, type Lead, type Page, type Stage } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Avatar, Badge, ErrorState, LeadLink, Loading, PageHeader, Select } from "./common";
import { NewLeadButton } from "./lead-form";
import { FiltersBar, initialFilters, type LeadFilters } from "./lead-list";
import { Button } from "./ui/button";

export function StageSelector({ lead, change, disabled }: {
  lead: Lead; change: (stage: Stage) => void; disabled?: boolean;
}) {
  const t = useTranslations();
  return <Select aria-label={t("stageFor", { name: lead.name })} value={lead.stage}
    disabled={disabled} onChange={(event) => change(event.target.value as Stage)}>
    {stages.map((stage) => <option key={stage} value={stage}>{t(stage)}</option>)}
  </Select>;
}

function PipelineCard({ lead, move, disabled }: { lead: Lead; move: (lead: Lead, stage: Stage) => void; disabled: boolean }) {
  const t = useTranslations();
  const { setNodeRef, setActivatorNodeRef, listeners, isDragging } = useDraggable({
    id: lead.id, data: lead, disabled,
  });
  const subtitle = lead.company || lead.city || lead.email || lead.phone;
  return <article ref={setNodeRef} className={cn("board-card", isDragging && "dragging")} data-lead-id={lead.id}>
    <div><LeadLink identifier={lead.id}><bdi>{lead.name}</bdi></LeadLink>
      <small className="table-note" title={subtitle ?? undefined}><bdi>{subtitle}</bdi></small></div>
    <span className="drag-handle" ref={setActivatorNodeRef} {...listeners}
      aria-hidden="true"><GripVertical size={17} /></span>
    <div className="card-row"><Badge value={lead.category} />{lead.overdue && <Badge value="overdue" />}</div>
    <div className="table-owner muted">{lead.agent && <Avatar name={lead.agent.name} size="small" />}
      <small><bdi>{lead.agent?.name ?? t("unassigned")}</bdi></small></div>
    <StageSelector lead={lead} disabled={disabled} change={(stage) => move(lead, stage)} />
  </article>;
}

function Column({ stage, filters, move, disabled }: {
  stage: Stage; filters: LeadFilters; move: (lead: Lead, stage: Stage) => void; disabled: boolean;
}) {
  const t = useTranslations();
  const f = useFormatter();
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  const limit = 12;
  const result = useInfiniteQuery({
    queryKey: ["board", stage, filters], initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => api<Page<Lead>>(`/leads${queryString({ ...filters, stage, page: pageParam, limit })}`, { signal }),
    getNextPageParam: (last, pages) => pages.length * limit < last.total ? pages.length + 1 : undefined,
  });
  const total = result.data?.pages[0]?.total;
  return <section ref={setNodeRef} className={cn("board-column", isOver && "over")} data-stage={stage} aria-label={t(stage)}>
    <header className="column-header"><span className={`stage-dot ${stage}`} /><h2>{t(stage)}</h2>
      <span className="count">{total === undefined ? "—" : f.number(total)}</span></header>
    <div className="board-list">
      {result.isPending ? <Loading /> : result.isError && !result.data ? <ErrorState error={result.error} retry={() => void result.refetch()} /> :
        result.data?.pages.flatMap((page) => page.items.map((lead) =>
          <PipelineCard key={lead.id} lead={lead} move={move} disabled={disabled} />))}
      {total === 0 && <p className="board-empty">{t("emptyStage")}</p>}
      {result.isFetchNextPageError && <ErrorState error={result.error} />}
      {result.hasNextPage && <Button variant="outline" size="small" disabled={result.isFetchingNextPage} onClick={() => void result.fetchNextPage()}>
        {t(result.isFetchingNextPage ? "loading" : "loadMore")}
      </Button>}
    </div>
  </section>;
}

export function Pipeline() {
  const t = useTranslations();
  const [filters, setFilters] = useState(initialFilters);
  const [active, setActive] = useState<Lead | null>(null);
  const cache = useQueryClient();
  const board = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef<number | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const id = useId();
  const mutation = useMutation({
    mutationFn: ({ lead, stage }: { lead: Lead; stage: Stage }) => write<Lead>(`/leads/${lead.id}/stage`, "PATCH", { stage }),
    onSuccess: async () => { await cache.invalidateQueries(); },
  });
  const isMoving = mutation.isPending;
  useEffect(() => {
    if (isMoving || restoreFocus.current === null) return;
    const selector = board.current?.querySelector<HTMLSelectElement>(
      `[data-lead-id="${restoreFocus.current}"] select`,
    );
    restoreFocus.current = null;
    if (document.activeElement === document.body || document.activeElement === selector) {
      (selector ?? board.current)?.focus();
    }
  }, [isMoving]);

  function move(lead: Lead, stage: Stage) {
    if (lead.stage === stage) return;
    const focused = document.activeElement;
    if (focused?.matches(`[data-lead-id="${lead.id}"] select`)) restoreFocus.current = lead.id;
    mutation.mutate({ lead, stage });
  }
  return <>
    <PageHeader title={t("pipeline")} description={t("pipelineText")} actions={<NewLeadButton />} />
    <div className="stack">
      <FiltersBar dashboard values={filters} update={setFilters} clear={() => setFilters(initialFilters)} />
      {mutation.isError && <ErrorState error={mutation.error} retry={() => { if (mutation.variables) mutation.mutate(mutation.variables); }} />}
      <DndContext id={id} sensors={sensors} collisionDetection={pointerWithin}
        accessibility={{
          screenReaderInstructions: { draggable: t("stageInstructions") },
          announcements: {
            onDragStart: ({ active }) => t("dragStart", { name: active.data.current?.name ?? active.id }),
            onDragOver: ({ active, over }) => over ? t("dragOver", {
              name: active.data.current?.name ?? active.id, stage: t(String(over.id)),
            }) : undefined,
            onDragEnd: ({ active, over }) => over ? t("dragEnd", {
              name: active.data.current?.name ?? active.id, stage: t(String(over.id)),
            }) : t("dragCancel"),
            onDragCancel: () => t("dragCancel"),
          },
        }}
        onDragStart={(event) => setActive(event.active.data.current as Lead)}
        onDragCancel={() => setActive(null)}
        onDragEnd={(event) => {
          setActive(null);
          if (event.over) move(event.active.data.current as Lead, event.over.id as Stage);
        }}>
        <div ref={board} className="board-scroll" tabIndex={0} role="region" aria-label={t("pipeline")}>
          <div className="board">{stages.map((stage) => <Column key={stage} stage={stage}
            filters={filters} move={move} disabled={mutation.isPending} />)}</div>
        </div>
        <DragOverlay dropAnimation={null}>{active && <div className="drag-preview"><bdi>{active.name}</bdi></div>}</DragOverlay>
      </DndContext>
    </div>
  </>;
}
