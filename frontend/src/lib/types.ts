export const stages = ["new", "contacted", "qualified", "won", "lost"] as const;
export const sources = ["manual", "csv", "webhook"] as const;
export const categories = ["sales", "rental", "other"] as const;
export type Stage = typeof stages[number];
export type Source = typeof sources[number];
export type Category = typeof categories[number];
export type Locale = "en" | "ar";
export type Outcome = "created" | "duplicate" | "conflict" | "rejected";
export type DeliveryStatus = "pending" | "sent" | "failed" | "cancelled";

export interface Agent {
  id: number;
  name: string;
  email: string;
  active: boolean;
}

export interface Lead {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  company: string;
  city: string;
  inquiry: string;
  locale: Locale;
  stage: Stage;
  category: Category;
  source: Source;
  agent: Agent | null;
  created_at: string;
  follow_up_at: string | null;
  overdue: boolean;
}

export interface Activity {
  id: number;
  kind: "created" | "assigned" | "edited" | "stage" | "follow_up";
  previous_stage: Stage | null;
  stage: Stage | null;
  created_at: string;
}

export interface LeadDetails { lead: Lead; activity: Activity[] }
export interface Page<T> { items: T[]; total: number }
export interface Intake { outcome: Outcome; lead_id: number | null; conflict_ids: number[] }
export interface Issue { field: string; code: string; message?: string }
export interface Conflict { id: number; source: Source; created_at: string; conflict_ids: number[] }
export interface ImportResult {
  totals: Record<Outcome, number>;
  rows: (Partial<Intake> & { line: number; outcome: Outcome; errors: Issue[] })[];
}
export interface DashboardData {
  total: number;
  overdue: number;
  won_rate: number | null;
  unassigned: number;
  stages: { key: Stage; count: number }[];
  sources: { key: Source; count: number }[];
  trend: { date: string; count: number }[];
  recent: Lead[];
}
export interface AutomationSettings {
  rules: Record<"sales" | "rental", string[]>;
  clock_hours: number;
  demo_mode: boolean;
  now: string;
}

export interface N8nStatus {
  available: boolean;
  editor_url: string | null;
  reminder_owner: "leadflow" | "n8n";
  workflows: {
    key: "intake" | "followUp" | "dailyReport";
    enabled: boolean | null;
    recent: { status: string | null; started_at: string | null; stopped_at: string | null }[] | null;
  }[];
}
export interface Notification {
  id: number;
  lead_id: number;
  kind: "assignment" | "reminder" | "follow_up";
  recipient: string;
  subject: string;
  status: DeliveryStatus;
  attempts: number;
  last_error: string | null;
  created_at: string;
  sent_at: string | null;
}
export interface Attempt {
  id: number;
  status: DeliveryStatus;
  error: string | null;
  created_at: string;
}
