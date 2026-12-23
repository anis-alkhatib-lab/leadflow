"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { write } from "@/lib/api";
import { stages, type Lead, type Stage } from "@/lib/types";
import { Select } from "./common";

export function useStageUpdate(onSuccess?: () => void) {
  const cache = useQueryClient();
  const mutation = useMutation({
    mutationFn: ({ id, stage }: { id: number; stage: Stage }) =>
      write<Lead>(`/leads/${id}/stage`, "PATCH", { stage }),
    onSuccess: async () => {
      await cache.invalidateQueries();
      onSuccess?.();
    },
  });
  return {
    ...mutation,
    retry() {
      if (mutation.variables) mutation.mutate(mutation.variables);
    },
  };
}

export function StageSelector({ lead, change, disabled }: {
  lead: Lead; change: (stage: Stage) => void; disabled?: boolean;
}) {
  const t = useTranslations();
  return <Select aria-label={t("stageFor", { name: lead.name })} value={lead.stage}
    disabled={disabled} onChange={(event) => change(event.target.value as Stage)}>
    {stages.map((stage) => <option key={stage} value={stage}>{t(stage)}</option>)}
  </Select>;
}
