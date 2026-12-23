"use client";

import { ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Inbox, LoaderCircle, X } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import Link from "next/link";
import { ApiError } from "@/lib/api";
import { cn, initials } from "@/lib/utils";
import { Button } from "./ui/button";

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return <div className="page-heading">
    <div><h1><bdi>{title}</bdi></h1>{description && <p><bdi>{description}</bdi></p>}</div>
    {actions && <div className="heading-actions">{actions}</div>}
  </div>;
}

export function Loading() {
  const t = useTranslations();
  return <div className="state" role="status"><LoaderCircle className="animate-spin" size={20} />{t("loading")}</div>;
}

export function ErrorState({ error, retry, message }: { error: unknown; retry?: () => void; message?: string }) {
  const t = useTranslations();
  const code = error instanceof ApiError ? error.message : "requestFailed";
  return <div className="error-state" role="alert">
    <CircleAlert size={18} />
    <span>{message ?? (t.has(code) ? t(code) : t("requestFailed"))}</span>
    {retry && <Button variant="outline" size="small" onClick={retry}>{t("tryAgain")}</Button>}
  </div>;
}

export function Empty({ title, text }: { title: string; text?: string }) {
  return <div className="state empty-state"><span className="empty-icon"><Inbox size={20} /></span>
    <strong>{title}</strong>{text && <span>{text}</span>}
  </div>;
}

export function Select({ className, children, ...props }: ComponentProps<"select">) {
  return <span className="select-wrap"><select className={cn("input", className)} {...props}>{children}</select>
    <ChevronDown size={14} aria-hidden="true" />
  </span>;
}

export function Badge({ value }: { value: string }) {
  const t = useTranslations();
  return <span className={`badge tone-${value}`}>{t.has(value) ? t(value) : value}</span>;
}

export function Avatar({ name, size = "" }: { name: string; size?: "small" | "" }) {
  const color = (name.codePointAt(0) ?? 0) % 4;
  return <span aria-hidden="true" className={cn(`avatar avatar-${color}`, size === "small" && "avatar-small")}>{initials(name)}</span>;
}

export function Stamp({ value, time = false }: { value: string | null; time?: boolean }) {
  const format = useFormatter();
  if (!value) return <>—</>;
  const timeZone = time ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC";
  return <time dateTime={value}>{format.dateTime(new Date(value), time
    ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone }
    : { month: "short", day: "numeric", year: "numeric" })}</time>;
}

export function LeadLink({ identifier, children }: { identifier: number; children: ReactNode }) {
  const locale = useLocale();
  return <Link className="text-link" href={`/${locale}/leads/${identifier}`}>{children}</Link>;
}

export function Pager({ page, total, limit = 20, change }: {
  page: number; total: number; limit?: number; change: (page: number) => void;
}) {
  const t = useTranslations();
  const f = useFormatter();
  const current = Math.min(total, (page - 1) * limit + 1);
  return <div className="pagination">
    <span>{t("results", { start: f.number(current), end: f.number(Math.min(total, page * limit)), total: f.number(total) })}</span>
    <div>
      <Button variant="outline" size="icon" aria-label={t("previous")} onClick={() => change(page - 1)} disabled={page === 1}>
        <ChevronLeft size={16} className="mirror" />
      </Button>
      <Button variant="outline" size="icon" aria-label={t("next")} onClick={() => change(page + 1)} disabled={page * limit >= total}>
        <ChevronRight size={16} className="mirror" />
      </Button>
    </div>
  </div>;
}

export function Modal({ title, description, close, children }: {
  title: string; description?: string; close: () => void; children: ReactNode;
}) {
  const t = useTranslations();
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const descriptionId = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);
  return <dialog ref={dialog} className="modal" aria-labelledby={headingId}
    aria-describedby={description ? descriptionId : undefined} onCancel={(event) => {
    event.preventDefault();
    close();
  }}>
    <div className="modal-heading"><div><h2 id={headingId}>{title}</h2>{description && <p id={descriptionId} dir="auto">{description}</p>}</div>
      <Button variant="ghost" size="icon" onClick={close} aria-label={t("close")}><X size={19} /></Button>
    </div>
    {children}
  </dialog>;
}

const ToastContext = createContext<(text: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = useCallback((text: string) => {
    if (timer.current) clearTimeout(timer.current);
    setMessage(text);
    timer.current = setTimeout(() => setMessage(""), 3800);
  }, []);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return <ToastContext.Provider value={notify}>{children}<div className={message ? "toast toast-visible" : "sr-only"} role="status" aria-atomic="true">{message}</div></ToastContext.Provider>;
}

export function useToast() { return useContext(ToastContext); }
