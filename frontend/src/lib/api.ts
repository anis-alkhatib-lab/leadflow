import { useQuery } from "@tanstack/react-query";
import type { Issue } from "@/lib/types";

export class ApiError extends Error {
  constructor(
    public status: number,
    public payload: { detail?: string | Issue[]; outcome?: string; lead_id?: number | null },
  ) {
    super(typeof payload.detail === "string" ? payload.detail : payload.detail?.[0]?.code ?? "requestFailed");
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === "string") headers.set("Content-Type", "application/json");
  const response = await fetch(`/api${path}`, { ...init, headers, cache: "no-store" });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, result);
  return result as T;
}

export function write<T>(path: string, method: "POST" | "PUT" | "PATCH", body?: unknown) {
  return api<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
}

export function useApi<T>(path: string, options?: { poll?: number; enabled?: boolean }) {
  return useQuery({
    queryKey: [path],
    queryFn: ({ signal }) => api<T>(path, { signal }),
    refetchInterval: options?.poll,
    enabled: options?.enabled,
  });
}

export function queryString(values: Record<string, string | number | undefined>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  const result = query.toString();
  return result ? `?${result}` : "";
}
