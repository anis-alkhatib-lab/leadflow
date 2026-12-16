"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { cloneElement, useId, useState, type HTMLAttributes, type ReactElement } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { ApiError, write } from "@/lib/api";
import { normalizeDateInput } from "@/lib/date-input";
import type { Intake, Lead, Locale } from "@/lib/types";
import { localDateTime } from "@/lib/utils";
import { ErrorState, LeadLink, Modal, Select, useToast } from "./common";
import { Button } from "./ui/button";
import { DateField } from "./ui/date-field";
import { Input } from "./ui/input";

function validPhone(value: string) {
  const cleaned = value.normalize("NFKC").replace(/[\s\p{P}\p{Bidi_Control}]/gu, "")
    .replace(/\p{Decimal_Number}/gu, (digit) => {
      const codePoint = digit.codePointAt(0)!;
      let first = codePoint;
      while (first > 0 && /\p{Decimal_Number}/u.test(String.fromCodePoint(first - 1))) first -= 1;
      return String((codePoint - first) % 10);
    }).replace(/^00/, "+");
  return /^\+[1-9][0-9]{7,14}$/.test(cleaned);
}

const short = z.string().trim().max(120, "too_long");
export const contactEmail = z.email({ pattern: z.regexes.unicodeEmail, error: "invalid_email" }).max(254, "too_long");

const leadSchema = z.object({
  name: short.min(1, "requiredName"),
  email: z.string().trim().refine((value) => !value || contactEmail.safeParse(value).success, "invalid_email"),
  phone: z.string().trim().max(80, "too_long").refine((value) => !value || validPhone(value), "invalid_phone"),
  company: short,
  city: short,
  inquiry: z.string().trim().max(4000, "too_long"),
  locale: z.enum(["en", "ar"]),
  follow_up_at: z.string().transform((value, context) => {
    const date = normalizeDateInput(value, true);
    if (date === null) {
      context.addIssue({ code: "custom", message: "invalidDateTimeFormat" });
      return z.NEVER;
    }
    return date;
  }),
}).refine((value) => Boolean(value.email || value.phone), { path: ["phone"], message: "contact_required" });

type Values = z.input<typeof leadSchema>;

export function Field({ label, error, children }: {
  label: string; error?: string; children: ReactElement<HTMLAttributes<HTMLElement>>;
}) {
  const errorId = useId();
  return <div>
    <label><span className="field-label">{label}</span>{error
      ? cloneElement(children, { "aria-invalid": true, "aria-describedby": [children.props["aria-describedby"], errorId].filter(Boolean).join(" ") })
      : children}</label>
    {error && <span id={errorId} className="field-error" role="alert">{error}</span>}
  </div>;
}

export function NewLeadButton() {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  return <>
    <Button onClick={() => setOpen(true)}><Plus size={16} />{t("newLead")}</Button>
    {open && <LeadForm close={() => setOpen(false)} />}
  </>;
}

export function LeadForm({ close, lead }: { close: () => void; lead?: Lead }) {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const toast = useToast();
  const cache = useQueryClient();
  const initialSchedule = localDateTime(lead?.follow_up_at ?? null);
  const { register, control, handleSubmit, setError, formState: { errors } } = useForm<Values>({
    resolver: zodResolver(leadSchema),
    defaultValues: {
      name: lead?.name ?? "", email: lead?.email ?? "", phone: lead?.phone ?? "",
      company: lead?.company ?? "", city: lead?.city ?? "", inquiry: lead?.inquiry ?? "",
      locale: lead?.locale ?? locale, follow_up_at: initialSchedule,
    },
  });
  const save = useMutation({
    mutationFn: (values: Values) => write<Lead | Intake>(lead ? `/leads/${lead.id}` : "/leads", lead ? "PUT" : "POST", {
      ...values, email: values.email || null, phone: values.phone || null,
      follow_up_at: values.follow_up_at === initialSchedule
        ? lead?.follow_up_at ?? null
        : values.follow_up_at ? new Date(values.follow_up_at).toISOString() : null,
    }),
    onSuccess: () => {
      void cache.invalidateQueries();
      toast(t(lead ? "leadUpdated" : "leadCreated"));
      close();
    },
    onError: (error) => {
      if (!(error instanceof ApiError)) return;
      if (error.payload.outcome === "conflict") void cache.invalidateQueries({ queryKey: ["/conflicts"] });
      if (Array.isArray(error.payload.detail)) {
        let focused = false;
        for (const issue of error.payload.detail) {
          const field = issue.code === "contact_required" ? "phone" : issue.field.split(".").at(-1);
          if (field && Object.hasOwn(leadSchema.shape, field)) {
            setError(field as keyof Values, { message: issue.code }, { shouldFocus: !focused });
            focused = true;
          } else {
            setError("root.server", { message: issue.code });
          }
        }
      }
    },
  });
  const conflict = save.error instanceof ApiError ? save.error.payload : undefined;
  const fields = ["name", "company", "email", "phone", "city"] as const;
  return <Modal title={t(lead ? "editLead" : "createLead")} description={t("leadFormText")} close={close}>
    <form className="form" noValidate onSubmit={handleSubmit((values) => save.mutate(values))}>
      <div className="form-grid">
        {fields.map((field) => <Field key={field} label={t(field)} error={errors[field]?.message && t(errors[field].message)}>
          <Input {...register(field)} aria-invalid={Boolean(errors[field])} required={field === "name"}
            dir={field === "email" || field === "phone" ? "ltr" : "auto"}
            type={field === "email" ? "email" : field === "phone" ? "tel" : "text"} />
        </Field>)}
        <Field label={t("leadLanguage")}><Select {...register("locale")}><option value="en">English</option><option value="ar">العربية</option></Select></Field>
        <div className="form-wide"><Field label={t("inquiry")} error={errors.inquiry?.message && t(errors.inquiry.message)}>
          <textarea className="input" dir="auto" {...register("inquiry")} aria-invalid={Boolean(errors.inquiry)} />
        </Field></div>
        <div className="form-wide">
          <Controller name="follow_up_at" control={control} render={({ field, fieldState }) =>
            <DateField withTime label={t("followUpTime")} inputRef={field.ref}
              value={field.value} onChange={field.onChange} onBlur={field.onBlur}
              error={fieldState.error?.message && t(fieldState.error.message)} />} />
        </div>
      </div>
      {conflict?.outcome === "conflict" || conflict?.outcome === "duplicate" ? <div className="error-state" role="alert">
        {t(conflict.outcome === "conflict" ? "conflictMessage" : "duplicateMessage")}
        {conflict.lead_id && <LeadLink identifier={conflict.lead_id}>{t("viewLead")}</LeadLink>}
      </div> : save.error && !Array.isArray(conflict?.detail) && <ErrorState error={save.error} />}
      {errors.root?.server?.message && <div className="error-state" role="alert">{t(errors.root.server.message)}</div>}
      <div className="form-footer"><Button variant="outline" onClick={close}>{t("cancel")}</Button>
        <Button type="submit" disabled={save.isPending}>{t(save.isPending ? "loading" : lead ? "save" : "createLead")}</Button></div>
    </form>
  </Modal>;
}
