"use client";

import { CalendarDays } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useId, useRef } from "react";
import { normalizeDateInput } from "@/lib/date-input";
import { Input } from "./input";

interface DateFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  error?: string;
}

export function DateField({
  label, value, onChange, onBlur, error,
}: DateFieldProps) {
  const t = useTranslations();
  const locale = useLocale();
  const id = useId();
  const picker = useRef<HTMLInputElement>(null);
  const localized = locale === "ar";
  const descriptionId = `${id}-format`;
  const errorId = `${id}-error`;

  return <div className="date-field">
    <label htmlFor={id} className="field-label">{label}</label>
    <div className={localized ? "localized-date" : undefined}>
      <Input
        id={id} lang={locale} type={localized ? "text" : "date"}
        dir={localized ? "ltr" : undefined} value={value}
        placeholder={localized ? t("dateExample") : undefined} aria-invalid={Boolean(error)}
        aria-describedby={[localized && descriptionId, error && errorId].filter(Boolean).join(" ") || undefined}
        onChange={(event) => onChange(event.target.value)} onBlur={onBlur}
      />
      {localized && <>
        <button type="button" className="date-picker-button" aria-label={t("openDatePicker", { field: label })}
          onClick={() => {
            const control = picker.current;
            if (!control) return;
            try {
              if (control.showPicker) control.showPicker();
              else control.click();
            } catch {
              document.getElementById(id)?.focus();
            }
          }}><CalendarDays size={15} aria-hidden="true" /></button>
        <input ref={picker} className="date-picker-proxy" aria-hidden="true" tabIndex={-1}
          type="date" lang={locale} value={normalizeDateInput(value) ?? ""}
          onChange={(event) => onChange(event.target.value)} />
      </>}
    </div>
    {localized && <span id={descriptionId} className="sr-only">{t("dateFormat")}</span>}
    {error && <span id={errorId} className="field-error" role="alert">{error}</span>}
  </div>;
}
