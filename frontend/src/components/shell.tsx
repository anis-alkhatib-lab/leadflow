"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Bell, ChevronRight, FileUp, GitPullRequest, LayoutDashboard, List, Menu,
  PanelLeftClose, PanelLeftOpen, UsersRound, Workflow, X, Zap,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Avatar, ToastProvider } from "./common";
import { Button } from "./ui/button";

const sections = [
  { title: "workspace", items: [
    { key: "dashboard", slug: "", icon: LayoutDashboard },
    { key: "leads", slug: "/leads", icon: List },
    { key: "pipeline", slug: "/pipeline", icon: GitPullRequest },
    { key: "imports", slug: "/imports", icon: FileUp },
  ] },
  { title: "management", items: [
    { key: "agents", slug: "/agents", icon: UsersRound },
    { key: "automation", slug: "/automation", icon: Zap },
    { key: "notifications", slug: "/notifications", icon: Bell },
    { key: "webhooks", slug: "/webhooks", icon: Workflow },
  ] },
];

export function Shell({ children }: { children: ReactNode }) {
  const t = useTranslations();
  const locale = useLocale();
  const path = usePathname();
  const search = useSearchParams().toString();
  const base = `/${locale}`;
  const branch = path.slice(base.length);
  const active = sections.flatMap((section) => section.items)
    .find((item) => item.slug === branch || (item.slug && branch.startsWith(`${item.slug}/`)));
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 5000 } } }));
  const [collapsed, setCollapsed] = useState(false);
  const [navigation, setNavigation] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!navigation) return;
    const trigger = menuButton.current;
    closeButton.current?.focus();
    const responsive = window.matchMedia("(min-width: 851px)");
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") setNavigation(false);
    }
    function onResize(event: MediaQueryListEvent) {
      if (event.matches) setNavigation(false);
    }
    window.addEventListener("keydown", dismiss);
    responsive.addEventListener("change", onResize);
    return () => {
      window.removeEventListener("keydown", dismiss);
      responsive.removeEventListener("change", onResize);
      requestAnimationFrame(() => trigger?.focus());
    };
  }, [navigation]);
  return <QueryClientProvider client={client}><ToastProvider>
    <a href="#main" className="skip-link" inert={navigation}>{t("skipToContent")}</a>
    <div className={cn("shell", collapsed && "collapsed", navigation && "navigation-open")}>
      {navigation && <button className="navigation-scrim" tabIndex={-1} aria-label={t("close")} onClick={() => setNavigation(false)} />}
      <aside className="sidebar">
        <div className="brand-row">
          <Link className="brand" href={base} onClick={() => setNavigation(false)} aria-label="LeadFlow">
            <span className="brand-icon"><Workflow size={19} strokeWidth={2.25} /></span><span className="nav-text">LeadFlow</span>
          </Link>
          <Button ref={closeButton} className="mobile-close" variant="ghost" size="icon" onClick={() => setNavigation(false)} aria-label={t("close")}><X size={19} /></Button>
        </div>
        <nav className="nav" aria-label={t("workspace")}>
          {sections.map((section) => <div className="nav-group" key={section.title}>
            <div className="nav-caption">{t(section.title)}</div>
            {section.items.map(({ key, slug, icon: Icon }) => <Link
              key={key} href={base + slug} title={t(key)} aria-label={t(key)}
              className={cn("nav-link", active?.key === key && "nav-active")}
              aria-current={active?.key === key ? "page" : undefined} onClick={() => setNavigation(false)}>
              <Icon size={17} strokeWidth={1.8} /><span className="nav-text">{t(key)}</span>
            </Link>)}
          </div>)}
        </nav>
        <div className="sidebar-foot">
          <div className="workspace-profile" title={t("profile")}><Avatar name="Lead Flow" />
            <div className="nav-text"><strong>{t("salesWorkspace")}</strong><small>{t("localDemo")}</small></div>
          </div>
          <Button className="collapse-toggle" variant="ghost" size="icon" onClick={() => setCollapsed(!collapsed)}
            title={t(collapsed ? "expand" : "collapse")} aria-label={t(collapsed ? "expand" : "collapse")}>
            {collapsed ? <PanelLeftOpen size={17} className="mirror" /> : <PanelLeftClose size={17} className="mirror" />}
          </Button>
        </div>
      </aside>
      <div className="workspace-body" inert={navigation}>
        <header className="topbar">
          <div className="breadcrumbs">
            <Button ref={menuButton} className="menu-toggle" variant="ghost" size="icon" onClick={() => setNavigation(true)}
              aria-expanded={navigation} aria-label={t("openNavigation")}><Menu size={21} /></Button>
            <span className="breadcrumb-root">{t("workspace")}</span><ChevronRight size={14} className="mirror breadcrumb-root" />
            <span>{t(active?.key ?? "workspace")}</span>
          </div>
          <div className="top-actions">
            <Button size="icon" variant="ghost" asChild><Link href={`${base}/notifications`} aria-label={t("notifications")}><Bell size={18} /></Link></Button>
            <span className="top-divider" />
            <Button size="small" variant="outline" asChild><Link href={`/${locale === "en" ? "ar" : "en"}${branch}${search ? `?${search}` : ""}`} aria-label={t("language")}>
              <span lang={locale === "en" ? "ar" : "en"}>{locale === "en" ? "العربية" : "English"}</span>
            </Link></Button>
          </div>
        </header>
        <main className="main" id="main" tabIndex={-1}>{children}</main>
      </div>
    </div>
  </ToastProvider></QueryClientProvider>;
}
