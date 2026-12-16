import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";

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
  const response = await request.get("/api/notifications");
  expect(response.ok()).toBeTruthy();
  return (await response.json()).items.filter((item: { lead_id: number }) => item.lead_id === id);
}

test("Arabic mobile edits preserve exact follow-up times and fit long names", async ({ browser, baseURL, request }) => {
  const name = "س".repeat(120);
  const email = `mobile.${suffix}@example.com`;
  const schedule = new Date(Date.now() + 7 * 86400000);
  schedule.setUTCSeconds(39, 0);
  const created = await request.post("/api/leads", { data: {
    name, email, locale: "ar", inquiry: "شقة للبيع", follow_up_at: schedule.toISOString(),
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
    const dateTime = page.getByRole("textbox", { name: "تاريخ ووقت المتابعة", exact: true });
    await expect(dateTime).toHaveAttribute("placeholder", "٢٠٢٦-١٢-٣١ ١٤:٣٠");
    const originalDateTime = await dateTime.inputValue();
    await dateTime.fill("٢٠٢٦-٠٢-٣٠ ١٤:٣٠");
    await page.getByRole("button", { name: "حفظ التغييرات", exact: true }).click();
    await expect(dateTime).toHaveAttribute("aria-invalid", "true");
    await dateTime.fill(originalDateTime.replace(/[0-9]/g, (digit) => "٠١٢٣٤٥٦٧٨٩"[Number(digit)]));
    await page.getByLabel("المدينة", { exact: true }).fill("الرياض");
    await page.getByRole("button", { name: "حفظ التغييرات", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    const updated = await findLead(request, email);
    expect(new Date(updated.follow_up_at).toISOString()).toBe(schedule.toISOString());
    expect(updated.city).toBe("الرياض");

    await page.goto("/ar/pipeline");
    const beforeMove = page.locator(`[data-stage="new"] [data-lead-id="${id}"] select`);
    await beforeMove.focus();
    await beforeMove.press("ArrowDown");
    const afterMove = page.locator(`[data-stage="contacted"] [data-lead-id="${id}"] select`);
    await expect(afterMove).toBeFocused();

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

test("webhook replay, pipeline persistence and one win out of four", async ({ page, request }) => {
  const email = `drag.${suffix}@example.com`;
  const name = `Board Drag ${suffix}`;
  const data = { event_id: `drag-${suffix}`, name, email, inquiry: "Looking to rent in Dubai" };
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

    await page.goto("/en/pipeline");
    const card = page.locator(`[data-lead-id="${original.lead_id}"]`);
    const handle = card.locator(".drag-handle");
    const target = page.locator('[data-stage="won"] .column-header');
    await expect(handle).toBeVisible();
    await target.scrollIntoViewIfNeeded();
    const sourceBox = (await handle.boundingBox())!;
    const targetBox = (await target.boundingBox())!;
    await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, { steps: 14 });
    await page.mouse.up();
    const wonLink = page.locator('[data-stage="won"]').getByRole("link", { name, exact: true });
    await expect(wonLink).toBeVisible();
    await page.reload();
    await expect(wonLink).toBeVisible();
    await wonLink.click();
    await expect(page.getByText("New → Won")).toBeVisible();
    const lead = await findLead(request, email);
    expect(lead.stage).toBe("won");
    await page.goto("/en");
    await page.getByRole("combobox", { name: "Source", exact: true }).selectOption("webhook");
    await page.getByLabel("From", { exact: true }).fill(date);
    await page.getByLabel("To", { exact: true }).fill(date);
    await expect(page.getByTestId("totalLeads")).toHaveText("4");
    await expect(page.getByTestId("winRate")).toHaveText("25%");
  } finally {
    expect((await request.put("/api/settings/clock", { data: { hours: 0 } })).ok()).toBeTruthy();
  }
});

test("desktop and mobile layouts mirror navigation and columns without document overflow", async ({ page }) => {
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
      const newColumn = page.locator('[data-stage="new"]');
      const wonColumn = page.locator('[data-stage="won"]');
      await expect(newColumn).toBeVisible();
      expect((await newColumn.boundingBox())!.x > (await wonColumn.boundingBox())!.x).toBe(locale === "ar");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  }
  expect(errors).toEqual([]);
});

test("coordinator can filter reports, find leads, manage an agent and update routing", async ({ context, page, request }) => {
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
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/en/webhooks");
  await page.bringToFront();
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("POST http://127.0.0.1:8000/webhooks/leads");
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
