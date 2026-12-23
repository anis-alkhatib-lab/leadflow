import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import type { Notification } from "../src/lib/types";

const root = resolve(process.cwd(), "..");
const inbox = process.env.LEADFLOW_E2E_MAILPIT_URL ?? "http://127.0.0.1:8025";
const compose = (...args: string[]) => execFileSync("docker", ["compose", ...args], { cwd: root });
const suffix = Date.now();

async function findLead(request: APIRequestContext, email: string) {
  const response = await request.get(`/api/leads?q=${encodeURIComponent(email)}`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()).items[0];
}

async function deliveries(request: APIRequestContext, id: number) {
  const matches = new Map<number, Notification>();
  let scanned = 0;
  for (let page = 1; ; page += 1) {
    const response = await request.get(`/api/notifications?page=${page}`);
    expect(response.ok()).toBeTruthy();
    const { items, total }: { items: Notification[]; total: number } = await response.json();
    for (const item of items) {
      if (item.lead_id === id) matches.set(item.id, item);
    }
    scanned += items.length;
    if (items.length === 0 || scanned >= total) return [...matches.values()];
  }
}

test("Arabic mobile edits show no scheduling controls and fit long names", async ({ browser, baseURL, request }) => {
  const name = "س".repeat(120);
  const email = `mobile.${suffix}@example.com`;
  const created = await request.post("/api/leads", { data: {
    name, email, locale: "ar", inquiry: "شقة للبيع",
  } });
  expect(created.status()).toBe(201);
  const { lead_id: id } = await created.json();
  const estimated = await findLead(request, email);
  expect(estimated.category).toBe("sales");

  const context = await browser.newContext({
    baseURL, locale: "ar-SA", timezoneId: "Asia/Riyadh", viewport: { width: 320, height: 780 },
    isMobile: true, hasTouch: true,
  });
  try {
    const page = await context.newPage();
    await page.goto(`/ar/leads/${id}`);
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.getByRole("button", { name: "تعديل العميل", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "تاريخ ووقت المتابعة", exact: true })).toHaveCount(0);
    await page.getByLabel("المدينة", { exact: true }).fill("الرياض");
    await page.getByRole("button", { name: "حفظ التغييرات", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    const updated = await findLead(request, email);
    expect(updated.city).toBe("الرياض");

    await page.goto("/ar/pipeline");
    await page.getByRole("searchbox", { name: "البحث عن عميل" }).fill(email);
    await page.getByRole("region", { name: "قائمة العملاء" }).getByRole("button", { name }).click();
    const stage = page.getByRole("region", { name: "العميل المحدد" }).getByRole("combobox");
    await stage.focus();
    await stage.press("ArrowDown");
    await expect(stage).toHaveValue("contacted");
    await expect(stage).toBeFocused();

    await page.goto("/ar");
    const endDate = page.getByRole("textbox", { name: "إلى", exact: true });
    await expect(endDate).toHaveAttribute("placeholder", "٢٠٢٦-١٢-٣١");
    await endDate.fill("٢٠٠٠-٠٢-٣٠");
    await endDate.press("Tab");
    await expect(endDate).toHaveAttribute("aria-invalid", "true");
    await endDate.fill("٢٠٠٠-٠٢-٢٩");
    await expect(page.getByTestId("winRate")).toHaveText("—");
    await page.getByRole("button", { name: "مسح عوامل التصفية" }).click();
    await expect(endDate).toHaveValue("");
    await expect(page.getByTestId("winRate")).not.toHaveText("—");

    await page.goto("/ar/leads?agent=0");
    await page.getByRole("link", { name: "التبديل إلى الإنجليزية", exact: true }).click();
    await expect(page).toHaveURL(/\/en\/leads\?agent=0$/);
    await expect(page.getByRole("combobox", { name: "Owner", exact: true })).toHaveValue("0");
  } finally {
    await context.close();
  }
});

test("Arabic intake deduplicates CSV, sends one reminder and persists a stage with activity", async ({ page, request }) => {
  const email = `arabic.${suffix}@example.com`;
  const name = `أمل الحربي ${suffix}`;
  await page.goto("/ar");
  await page.getByRole("button", { name: "عميل جديد", exact: true }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("الاسم", { exact: true }).fill(name);
  await form.getByRole("button", { name: "إنشاء عميل", exact: true }).click();
  await expect(form.getByRole("alert")).toHaveText("أدخل بريداً إلكترونياً أو رقم هاتف دولياً.");
  await form.getByLabel("البريد الإلكتروني").fill(email);
  await form.getByLabel("الاستفسار", { exact: true }).fill("أرغب في شراء شقة في الرياض.");
  await form.getByRole("button", { name: "إنشاء عميل", exact: true }).click();
  await expect(form).toBeHidden();
  let lead = await findLead(request, email);
  expect(lead.category).toBe("sales");
  expect(lead.agent).toBeTruthy();
  await expect.poll(async () => (await deliveries(request, lead.id))[0]?.status).toBe("sent");

  await page.goto("/en/imports");
  await page.getByLabel("Choose CSV file").setInputFiles({
    name: "repeat.csv", mimeType: "text/csv",
    buffer: Buffer.from(`name,email,phone\nRepeated,${email.toUpperCase()},\nMissing,,\n`),
  });
  await page.getByRole("button", { name: "Import CSV", exact: true }).click();
  await expect(page.getByTestId("import-duplicate")).toHaveText("1");
  await expect(page.getByTestId("import-rejected")).toHaveText("1");
  expect((await deliveries(request, lead.id)).filter((row: { kind: string }) => row.kind === "assignment")).toHaveLength(1);

  try {
    await page.goto("/en/automation");
    await page.getByRole("button", { name: "Advance 24 hours" }).click();
    await expect.poll(async () => (await deliveries(request, lead.id))
      .filter((row: { kind: string }) => row.kind === "reminder").map((row: { status: string }) => row.status)).toEqual(["sent"]);
    await page.goto(`/en/leads/${lead.id}`);
    const stage = page.getByLabel(`Stage for ${name}`);
    await stage.focus();
    await stage.press("ArrowDown");
    await expect(stage).toHaveValue("contacted");
    await expect(page.getByText("New → Contacted")).toBeVisible();
    await page.reload();
    await expect(stage).toHaveValue("contacted");
    await expect(page.getByText("New → Contacted")).toBeVisible();
    await page.getByRole("button", { name: "Edit lead" }).click();
    await page.getByLabel("City").fill("Riyadh");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Riyadh").first()).toBeVisible();
    lead = await findLead(request, email);
    expect(lead.city).toBe("Riyadh");
    const mail = await (await request.get(`${inbox}/api/v1/search?query=${encodeURIComponent(`arabic.${suffix}@example.com`)}`)).json();
    expect(mail.messages_count).toBe(2);
  } finally {
    expect((await request.put("/api/settings/clock", { data: { hours: 0 } })).ok()).toBeTruthy();
  }
});

test("keyboard stage retry restores focus and refreshes the filtered queue", async ({ page, request }) => {
  const name = `Retry stage ${suffix}`;
  const email = `stage.retry.${suffix}@example.com`;
  const created = await request.post("/api/leads", { data: { name, email } });
  expect(created.status()).toBe(201);
  const { lead_id: id } = await created.json();
  await page.goto("/en/pipeline");
  await page.getByText("Filters", { exact: true }).click();
  await page.getByRole("combobox", { name: "Source", exact: true }).selectOption("manual");
  await page.getByRole("searchbox", { name: "Search leads" }).fill(email);
  const detail = page.getByRole("region", { name: "Selected lead" });
  const stage = detail.getByRole("combobox", { name: `Stage for ${name}` });
  const row = page.getByRole("region", { name: "Lead queue" }).getByRole("button", { name });
  await expect(stage).toBeVisible();
  await page.route(`/api/leads/${id}/stage`, (route) =>
    route.fulfill({ status: 500, json: { detail: "requestFailed" } }), { times: 1 });
  await stage.focus();
  await stage.press("ArrowDown");
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(/The request could not be completed/);
  await expect(stage).toHaveValue("new");
  await expect(stage).toBeFocused();
  await expect(row).toContainText("New");
  const retry = page.getByRole("button", { name: "Try again" });
  await retry.focus();
  await retry.press("Enter");
  await expect(stage).toBeFocused();
  await expect(stage).toHaveValue("contacted");
  await expect(row).toContainText("Contacted");
  await detail.getByRole("link", { name: "Open lead" }).click();
  await expect(page.getByText(/^New → Contacted/)).toHaveCount(1);
  await page.reload();
  await expect(page.getByRole("combobox", { name: `Stage for ${name}` })).toHaveValue("contacted");
  await expect(page.getByText(/^New → Contacted/)).toHaveCount(1);
});

test("coordinator can review CSV and direct webhook conflicts together in Intake", async ({ page, request }) => {
  const email = `intake.email.${suffix}@example.com`;
  const phone = `+1202${suffix.toString().slice(-7)}`;
  const emailLead = await request.post("/api/leads", { data: { name: "Intake email match", email } });
  const phoneLead = await request.post("/api/leads", { data: { name: "Intake phone match", phone } });
  expect(emailLead.status()).toBe(201);
  expect(phoneLead.status()).toBe(201);
  const { lead_id: emailId } = await emailLead.json();
  const { lead_id: phoneId } = await phoneLead.json();
  const webhook = await request.post("/api/webhooks/leads", {
    headers: { Authorization: `Bearer ${process.env.WEBHOOK_TOKEN ?? "leadflow-local-demo"}` },
    data: { event_id: `intake-${suffix}`, name: "Webhook conflict", email, phone },
  });
  expect(webhook.status()).toBe(200);
  expect(await webhook.json()).toMatchObject({ outcome: "conflict" });

  await page.goto("/en");
  const navigation = page.getByRole("navigation");
  const intake = navigation.getByRole("link", { name: "Intake", exact: true });
  await intake.click();
  await expect(intake).toHaveAttribute("aria-current", "page");
  await expect(navigation.getByRole("link", { name: "Webhooks", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Intake", exact: true })).toBeVisible();

  const newEmail = `intake.new.${suffix}@example.com`;
  await page.getByLabel("Choose CSV file").setInputFiles({
    name: "mixed.csv", mimeType: "text/csv",
    buffer: Buffer.from([
      "name,email,phone",
      `New lead,${newEmail},`,
      `Duplicate,${email},`,
      `CSV conflict,${email},${phone}`,
      "Missing,,",
    ].join("\n")),
  });
  await page.getByRole("button", { name: "Import CSV", exact: true }).click();
  for (const outcome of ["created", "duplicate", "conflict", "rejected"]) {
    await expect(page.getByTestId(`import-${outcome}`)).toHaveText("1");
  }
  const results = page.getByRole("region", { name: "Import results" });
  await expect(results.getByRole("row", { name: /^5 Rejected/ })).toBeVisible();
  expect((await findLead(request, newEmail)).email).toBe(newEmail);

  const conflictQueue = page.getByRole("region", { name: "Contact conflicts" });
  const csvConflict = conflictQueue.getByRole("row").filter({ hasText: "CSV import" })
    .filter({ has: page.getByRole("link", { name: `Lead #${emailId}`, exact: true }) });
  const webhookConflict = conflictQueue.getByRole("row").filter({ hasText: "Webhook" })
    .filter({ has: page.getByRole("link", { name: `Lead #${emailId}`, exact: true }) });
  for (const conflict of [csvConflict, webhookConflict]) {
    await expect(conflict.getByRole("link", { name: `Lead #${emailId}`, exact: true })).toHaveAttribute("href", `/en/leads/${emailId}`);
    await expect(conflict.getByRole("link", { name: `Lead #${phoneId}`, exact: true })).toHaveAttribute("href", `/en/leads/${phoneId}`);
  }
  await csvConflict.getByRole("button", { name: "Mark reviewed" }).click();
  await expect(csvConflict).toHaveCount(0);

  await page.getByRole("link", { name: "Switch to Arabic" }).click();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(navigation.getByRole("link", { name: "استقبال الاستفسارات" })).toHaveAttribute("aria-current", "page");
  await expect(navigation.getByRole("link", { name: "خطافات الويب" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "استقبال الاستفسارات" })).toBeVisible();
  const localizedConflict = page.getByRole("region", { name: "تعارضات الاتصال" }).getByRole("row")
    .filter({ hasText: "خطاف ويب" }).filter({ has: page.locator(`a[href="/ar/leads/${emailId}"]`) });
  await expect(localizedConflict.locator(`a[href="/ar/leads/${phoneId}"]`)).toBeVisible();
  await localizedConflict.getByRole("button", { name: "تمت المراجعة" }).click();
  await expect(localizedConflict).toHaveCount(0);
});

test("webhook replay, pipeline persistence and one win out of four", async ({ page, request }) => {
  const email = `queue.${suffix}@example.com`;
  const name = `Queue Win ${suffix}`;
  const data = { event_id: `queue-${suffix}`, name, email, inquiry: "Looking to rent in Dubai" };
  const headers = { Authorization: `Bearer ${process.env.WEBHOOK_TOKEN ?? "leadflow-local-demo"}` };
  const settings = await (await request.get("/api/settings")).json();
  const actualTime = Date.parse(settings.now) - settings.clock_hours * 3600000;
  let hours = 72;
  for (; hours <= 2160; hours += 24) {
    const candidate = new Date(actualTime + hours * 3600000).toISOString().slice(0, 10);
    const report = await (await request.get(`/api/dashboard?source=webhook&date_from=${candidate}&date_to=${candidate}`)).json();
    if (report.total === 0) break;
  }
  const clock = await request.put("/api/settings/clock", { data: { hours } });
  expect(clock.ok()).toBeTruthy();
  const date = (await clock.json()).now.slice(0, 10);
  try {
    for (let index = 0; index < 3; index += 1) {
      const peer = await request.post("/api/webhooks/leads", {
        headers, data: { ...data, event_id: `peer-${index}-${suffix}`, email: `peer.${index}.${suffix}@example.com`, name: `Example ${index}` },
      });
      expect(peer.status()).toBe(201);
    }
    const first = await request.post("/api/webhooks/leads", { data, headers });
    expect(first.status()).toBe(201);
    const repeated = await request.post("/api/webhooks/leads", { data, headers });
    expect(repeated.status()).toBe(200);
    const original = await first.json();
    expect(await repeated.json()).toMatchObject({ lead_id: original.lead_id, replayed: true });

    const navigation = page.getByRole("navigation");
    const filterOverview = async () => {
      await page.getByRole("combobox", { name: "Source", exact: true }).selectOption("webhook");
      await page.getByLabel("From", { exact: true }).fill(date);
      await page.getByLabel("To", { exact: true }).fill(date);
    };
    await page.goto("/en");
    await filterOverview();
    await expect(page.getByTestId("totalLeads")).toHaveText("4");
    await expect(page.getByTestId("winRate")).toHaveText("0%");
    await navigation.getByRole("link", { name: "Pipeline" }).click();
    const selectLead = async () => {
      await page.getByRole("searchbox", { name: "Search leads" }).fill(email);
      const detail = page.getByRole("region", { name: "Selected lead" });
      return detail.getByRole("combobox", { name: `Stage for ${name}` });
    };
    const stage = await selectLead();
    await stage.selectOption("won");
    await expect(stage).toHaveValue("won");
    await page.getByRole("link", { name: "Open lead" }).click();
    await expect(page.getByText(/^New → Won/)).toHaveCount(1);
    await navigation.getByRole("link", { name: "Overview" }).click();
    await filterOverview();
    await expect(page.getByTestId("totalLeads")).toHaveText("4");
    await expect(page.getByTestId("winRate")).toHaveText("25%");
    await navigation.getByRole("link", { name: "Pipeline" }).click();
    await expect(await selectLead()).toHaveValue("won");
    await page.reload();
    await expect(await selectLead()).toHaveValue("won");
  } finally {
    expect((await request.put("/api/settings/clock", { data: { hours: 0 } })).ok()).toBeTruthy();
  }
});

test("Overview shows actionable reporting and opens the unassigned queue in both languages", async ({ page, request }) => {
  const name = `Recent inquiry ${suffix}`;
  const email = `recent.${suffix}@example.com`;
  const created = await request.post("/api/leads", { data: { name, email } });
  expect(created.status()).toBe(201);
  const { lead_id: leadId } = await created.json();
  const date = (await findLead(request, email)).created_at.slice(0, 10);
  const languages = [
    { locale: "en", volume: "Lead volume", sources: "Lead sources", recent: "Recent leads", unassigned: "Unassigned", owner: "Owner", until: "To" },
    { locale: "ar", volume: "حجم الاستفسارات", sources: "مصادر العملاء", recent: "أحدث العملاء", unassigned: "غير معيّن", owner: "المسؤول", until: "إلى" },
  ];
  for (const { locale, volume, sources, recent, unassigned, owner, until } of languages) {
    await page.goto(`/${locale}`);
    await expect(page.getByRole("heading", { name: sources, exact: true })).toBeVisible();
    await expect(page.getByTestId("overdueLeads")).toBeVisible();
    await expect(page.getByRole("heading", { name: volume, exact: true })).toHaveCount(0);
    await page.getByRole("textbox", { name: until, exact: true }).fill(date);
    const recentTable = page.getByRole("region", { name: recent, exact: true });
    await expect(recentTable.getByRole("link", { name, exact: true })).toHaveAttribute("href", `/${locale}/leads/${leadId}`);
    await page.getByRole("link", { name: `${unassigned} (` }).click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/leads\\?agent=0$`));
    await expect(page.getByRole("combobox", { name: owner, exact: true })).toHaveValue("0");
  }
});

test("desktop and mobile layouts mirror navigation and queue without document overflow", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 768, height: 960 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    for (const [locale, title] of [["en", "Overview"], ["ar", "نظرة عامة"]]) {
      await page.goto(`/${locale}`);
      await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
      await expect(page.getByTestId("totalLeads")).toBeVisible();
      expect(await page.locator("html").getAttribute("dir")).toBe(locale === "en" ? "ltr" : "rtl");
      if (viewport.width <= 850) {
        await page.getByRole("button", { name: locale === "en" ? "Open navigation" : "فتح القائمة" }).click();
      }
      await page.getByRole("navigation").getByRole("link", { name: locale === "en" ? "Pipeline" : "مسار المبيعات" }).click();
      const queue = page.getByRole("region", { name: locale === "en" ? "Lead queue" : "قائمة العملاء" });
      const detail = page.getByRole("region", { name: locale === "en" ? "Selected lead" : "العميل المحدد" });
      const row = queue.getByRole("list").getByRole("button").first();
      await expect(row).toBeVisible();
      if (viewport.width <= 720) {
        await expect(detail).toBeHidden();
        await row.click();
        await expect(queue).toBeHidden();
      } else {
        const queueBox = (await queue.boundingBox())!;
        const detailBox = (await detail.boundingBox())!;
        expect(queueBox.x < detailBox.x).toBe(locale === "en");
      }
      const labels = locale === "en" ? ["New", "Contacted", "Qualified", "Won", "Lost"]
        : ["جديد", "تم التواصل", "مؤهَّل", "تم الفوز", "خاسر"];
      const timeline = detail.locator("ol > li");
      await expect(timeline).toHaveText(labels);
      const positions = await Promise.all(labels.map(async (_, i) => (await timeline.nth(i).boundingBox())!.x));
      expect(positions).toEqual([...positions].sort((a, b) => locale === "en" ? a - b : b - a));
      await expect(detail.getByRole("option")).toHaveText(labels);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  }
  expect(errors).toEqual([]);
});

test("coordinator can filter reports, find leads, manage an agent and update routing", async ({ page, request }) => {
  const initial = await (await request.get("/api/settings")).json();
  await page.goto("/en");
  await page.getByLabel("To", { exact: true }).fill("2000-01-01");
  await expect(page.getByTestId("winRate")).toHaveText("—");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByTestId("totalLeads")).not.toHaveText("0");
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "All leads" }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText(/^21–40 of/)).toBeVisible();
  await page.getByLabel("Search leads").fill("gcc.lead.001@example.com");
  await expect(page.getByText("1–1 of 1")).toBeVisible();
  await page.getByRole("combobox", { name: "Sort", exact: true }).selectOption("oldest");

  await page.goto("/en/agents");
  await page.getByRole("button", { name: "Add agent" }).click();
  const form = page.getByRole("dialog");
  const agentName = `QA Agent ${suffix}`;
  await form.getByLabel("Name", { exact: true }).fill(agentName);
  await form.getByLabel("Email", { exact: true }).fill(`qa.${suffix}@example.com`);
  await form.getByRole("button", { name: "Save changes" }).click();
  const row = page.getByRole("row").filter({ hasText: agentName });
  await row.getByRole("button", { name: "Deactivate", exact: true }).click();
  await expect(row.getByText("Inactive", { exact: true })).toBeVisible();

  try {
    await page.goto("/en/automation");
    const keyword = `qatest${suffix}`;
    await page.getByLabel("Sales keywords").fill(keyword);
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Changes saved" })).toBeVisible();
    const email = `routing.${suffix}@example.com`;
    const created = await request.post("/api/leads", { data: { name: "Routing check", email, inquiry: keyword } });
    expect(created.status()).toBe(201);
    expect((await findLead(request, email)).category).toBe("sales");
  } finally {
    expect((await request.put("/api/settings/rules", { data: initial.rules })).ok()).toBeTruthy();
  }
});

test("recovers a failed assignment after Mailpit restarts and delivers exactly one message", async ({ page, request }) => {
  const email = `recovery.${suffix}@example.com`;
  const name = `SMTP Recovery ${suffix}`;
  let leadId: number;
  compose("stop", "mailpit");
  try {
    const response = await request.post("/api/leads", { data: { name, email } });
    expect(response.status()).toBe(201);
    leadId = (await response.json()).lead_id;
    await expect.poll(async () => (await deliveries(request, leadId))[0]?.status, { timeout: 20000 }).toBe("failed");
  } finally {
    compose("start", "mailpit");
  }
  await expect.poll(async () => {
    try { return (await request.get(`${inbox}/readyz`)).status(); } catch { return 0; }
  }).toBe(200);
  await page.goto("/en/notifications");
  const item = page.getByRole("row").filter({ hasText: `Lead #${leadId}` });
  await item.getByRole("button", { name: "Retry" }).click();
  await expect(item.getByText("Delivered")).toBeVisible();
  const delivered = (await deliveries(request, leadId))[0];
  compose("exec", "-T", "scheduler", "python", "-c",
    `from app.db import SessionLocal; from app.models import Notification; from app.notifications import send_message; send_message(SessionLocal().get_one(Notification, ${Number(delivered.id)}))`);
  const data = await (await request.get(`${inbox}/api/v1/search?query=${encodeURIComponent(name)}`)).json();
  expect(data.messages_count).toBe(1);
  const record = await findLead(request, email);
  expect(record.id).toBe(leadId);
  expect((await deliveries(request, leadId))[0].attempts).toBe(2);
});
