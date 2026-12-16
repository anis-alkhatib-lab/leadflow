import { notFound } from "next/navigation";
import { Dashboard } from "@/components/dashboard";
import { Imports, Webhooks } from "@/components/intake-tools";
import { LeadDetailsScreen } from "@/components/lead-details";
import { LeadList } from "@/components/lead-list";
import { NotificationHistory } from "@/components/notification-history";
import { Pipeline } from "@/components/pipeline";
import { Agents, Automation } from "@/components/team-settings";

const routes = {
  leads: LeadList, pipeline: Pipeline, imports: Imports, agents: Agents,
  automation: Automation, notifications: NotificationHistory, webhooks: Webhooks,
};

export default async function Page({ params }: { params: Promise<{ segments?: string[] }> }) {
  const { segments = [] } = await params;
  if (segments.length === 0) return <Dashboard />;
  if (segments.length === 2 && segments[0] === "leads" && /^[1-9]\d{0,8}$/.test(segments[1])) {
    return <LeadDetailsScreen id={Number(segments[1])} />;
  }
  if (segments.length === 1 && Object.hasOwn(routes, segments[0])) {
    const Screen = routes[segments[0] as keyof typeof routes];
    return <Screen />;
  }
  notFound();
}
