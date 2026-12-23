import { api, queryString } from "@/lib/api";
import { normalizeDateInput } from "@/lib/date-input";
import type { Lead, Page } from "@/lib/types";

export type LeadFilters = { source: string; agent: string; date_from: string; date_to: string };
export const unassignedLeadOwner = "0";
export const initialLeadFilters: LeadFilters = { source: "", agent: "", date_from: "", date_to: "" };

export function initialLeadListFilters(ownerParam: string | null): LeadFilters {
  const agent = ownerParam?.trim() ?? "";
  const id = Number(agent);
  return {
    ...initialLeadFilters,
    agent: /^\+?\d+$/.test(agent) && Number.isSafeInteger(id) ? String(id) : "",
  };
}

export function normalizeLeadFilterDate(input: string) {
  return normalizeDateInput(input);
}

export type QueueView = "all" | "overdue" | "unassigned";

type LeadListOptions = {
  q?: string;
  queue?: QueueView;
  stage?: string;
  category?: string;
  sort?: string;
  page?: number;
  limit?: number;
};

function leadFilterQuery(
  { source, agent, date_from, date_to }: LeadFilters,
  options: LeadListOptions = {},
) {
  return queryString({ source, agent, date_from, date_to, ...options });
}

export function overviewLeadPath(filters: LeadFilters, q?: string) {
  return `/dashboard${leadFilterQuery(filters, { q })}`;
}

export function leadListPath(filters: LeadFilters, options: LeadListOptions) {
  return `/leads${leadFilterQuery(filters, options)}`;
}

export function pipelineLeadQuery(filters: LeadFilters, queue: QueueView, q: string, limit: number) {
  const options = { queue, q, limit };
  return {
    queryKey: [leadListPath(filters, options)],
    initialPageParam: 1,
    getNextPageParam: (last: Page<Lead>, pages: Page<Lead>[]) =>
      pages.length * limit < last.total ? pages.length + 1 : undefined,
    queryFn: ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
      api<Page<Lead>>(leadListPath(filters, { ...options, page: pageParam }), { signal }),
  };
}
