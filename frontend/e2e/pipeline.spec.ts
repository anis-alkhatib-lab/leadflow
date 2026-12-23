import { expect, test } from "@playwright/test";

test("follow-up queue ranks matching leads across pages and counts both kinds of work", async ({ page, request }) => {
  const group = `Queue sample ${Date.now()}`;
  const create = async (label: string) => {
    const response = await request.post("/api/leads", { data: {
      name: `${group} ${label}`, email: `${label.replaceAll(" ", ".")}.${group.split(" ").at(-1)}@example.com`,
    } });
    expect(response.status()).toBe(201);
    return (await response.json()).lead_id;
  };
  const setClock = async (hours: number) => {
    expect((await request.put("/api/settings/clock", { data: { hours } })).ok()).toBeTruthy();
  };
  await create("waiting assigned");
  const old = await create("already contacted");
  expect((await request.patch(`/api/leads/${old}/stage`, { data: { stage: "contacted" } })).ok()).toBeTruthy();
  const agents = await (await request.get("/api/agents")).json() as { id: number; active: boolean }[];
  const active = agents.filter((agent) => agent.active);
  try {
    for (const agent of active) {
      expect((await request.put(`/api/agents/${agent.id}`, { data: { ...agent, active: false } })).ok()).toBeTruthy();
    }
    await create("waiting unassigned");
    const unassignedContacted = await create("contacted unassigned");
    expect((await request.patch(`/api/leads/${unassignedContacted}/stage`, { data: { stage: "contacted" } })).ok()).toBeTruthy();
  } finally {
    for (const agent of active) {
      expect((await request.put(`/api/agents/${agent.id}`, { data: agent })).ok()).toBeTruthy();
    }
  }

  try {
    await setClock(24);
    for (let index = 1; index <= 12; index += 1) await create(`recent ${index}`);
    await page.goto("/en/pipeline");
    await expect(page.getByRole("heading", { name: "Follow-up queue", exact: true })).toBeVisible();
    const search = page.getByRole("searchbox", { name: "Search leads" });
    const queue = page.getByRole("region", { name: "Lead queue", exact: true });
    const metrics = page.getByRole("group", { name: "Queue views" });
    const rows = queue.getByRole("list").getByRole("button");
    await expect(rows.first()).toBeVisible();
    await search.fill(group);
    await expect(metrics.getByRole("button", { name: "16 All leads", exact: true })).toBeVisible();
    await expect(rows.first()).toContainText("waiting unassigned");
    await expect(rows.nth(1)).toContainText("waiting assigned");
    await expect(rows).toHaveCount(12);
    await expect(rows.filter({ hasText: "already contacted" })).toHaveCount(0);
    await queue.getByRole("button", { name: "Load more" }).click();
    await expect(rows).toHaveCount(16);
    await expect(rows.filter({ hasText: "already contacted" })).toBeVisible();
    await metrics.getByRole("button", { name: "2 Overdue", exact: true }).click();
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: "waiting unassigned" })).toBeVisible();
    await metrics.getByRole("button", { name: "2 Unassigned", exact: true }).click();
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("waiting unassigned");
    await expect(rows.nth(1)).toContainText("contacted unassigned");
    await metrics.getByRole("button", { name: "16 All leads", exact: true }).click();
    await expect(rows).toHaveCount(12);
    await search.fill(`${group} already contacted`);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("already contacted");
    await expect(metrics.getByRole("button", { name: "0 Overdue", exact: true })).toBeVisible();
    await search.fill(`${group} waiting assigned`);
    await metrics.getByRole("button", { name: "1 Overdue", exact: true }).click();
    const stage = page.getByRole("region", { name: "Selected lead" }).getByRole("combobox");
    await stage.focus();
    await stage.press("ArrowDown");
    await expect(rows).toHaveCount(0);
    await expect(metrics.getByRole("button", { name: "0 Overdue", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(search).toBeFocused();

  } finally {
    await setClock(0);
  }
});

test("mobile queue keeps its search, filter and row focus in both languages", async ({ page, request }) => {
  const suffix = Date.now().toString();
  const name = `سارة Al Hassan ${suffix}`;
  const email = `sara.${suffix}@example.com`;
  const phone = `+1202${suffix.slice(-7)}`;
  const inquiry = "أرغب في زيارة الموقع في الرياض الأسبوع المقبل.";
  const response = await request.post("/api/leads", {
    data: { name, email, phone, inquiry, company: "Horizon العقارية", locale: "ar" },
  });
  expect(response.status()).toBe(201);
  const { lead_id: id } = await response.json();
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await request.put("/api/settings/clock", { data: { hours: 24 } })).ok()).toBeTruthy();
  try {
    for (const copy of [
      { locale: "en", views: "Queue views", overdue: "1 Overdue", queue: "Lead queue", detail: "Selected lead", back: "Back to queue", open: "Open lead", dir: "ltr" },
      { locale: "ar", views: "عروض قائمة المتابعة", overdue: `${new Intl.NumberFormat("ar").format(1)} متأخرون`, queue: "قائمة العملاء", detail: "العميل المحدد", back: "العودة إلى القائمة", open: "فتح العميل", dir: "rtl" },
    ]) {
      await page.goto(`/${copy.locale}/pipeline`);
      await expect(page.locator("html")).toHaveAttribute("dir", copy.dir);
      const search = page.getByRole("searchbox");
      const queue = page.getByRole("region", { name: copy.queue });
      const detail = page.getByRole("region", { name: copy.detail });
      const overdue = page.getByRole("group", { name: copy.views }).getByRole("button", { name: copy.overdue, exact: true });
      await search.fill(email);
      await overdue.click();
      const row = queue.getByRole("button", { name });
      await row.focus();
      await row.press("Enter");
      const back = detail.getByRole("button", { name: copy.back });
      await expect(back).toBeFocused();
      await expect(queue).toBeHidden();
      await expect(detail.getByRole("heading", { name, exact: true })).toBeVisible();
      await expect(detail.locator("bdi").filter({ hasText: email })).toBeVisible();
      await expect(detail.locator("bdi").filter({ hasText: phone })).toHaveAttribute("dir", "ltr");
      await expect(detail.getByText(inquiry)).toHaveAttribute("dir", "auto");
      await expect(detail.getByRole("link", { name: copy.open })).toHaveAttribute("href", `/${copy.locale}/leads/${id}`);
      await back.press("Enter");
      await expect(row).toBeFocused();
      await expect(search).toHaveValue(email);
      await expect(overdue).toHaveAttribute("aria-pressed", "true");
    }
  } finally {
    expect((await request.put("/api/settings/clock", { data: { hours: 0 } })).ok()).toBeTruthy();
  }
});

test("loading more rechecks the queue boundary when a lead arrives between clicks", async ({ page, request }) => {
  const group = `Queue boundary ${Date.now()}`;
  const create = async (label: number) => {
    const response = await request.post("/api/leads", { data: {
      name: `${group} ${label}`, email: `boundary.${group.split(" ").at(-1)}.${label}@example.com`,
    } });
    expect(response.status()).toBe(201);
    return String((await response.json()).lead_id);
  };
  const expected = [];
  for (let index = 1; index <= 25; index += 1) expected.unshift(await create(index));

  await page.goto("/en/pipeline");
  const search = page.getByRole("searchbox", { name: "Search leads" });
  await search.fill(group);
  const queue = page.getByRole("region", { name: "Lead queue", exact: true });
  const rows = queue.getByRole("list").getByRole("button");
  const more = queue.getByRole("button", { name: "Load more" });
  await expect(rows.first()).toHaveAttribute("data-lead-id", expected[0]);
  await expect(rows).toHaveCount(12);
  await expect(queue.getByText("25", { exact: true })).toBeVisible();
  await more.click();
  await expect(rows).toHaveCount(24);

  expected.unshift(await create(26));
  await more.click();
  await expect(rows).toHaveCount(26);
  await expect.poll(() => rows.evaluateAll((elements) => elements.map((row) => row.getAttribute("data-lead-id"))))
    .toEqual(expected);
  await expect(queue.getByText("26", { exact: true })).toBeVisible();
  await expect(more).toBeHidden();

  await search.fill(`${group} no match`);
  await expect(queue.getByText("0", { exact: true })).toBeVisible();
  await search.fill(group);
  await expect(rows).toHaveCount(12);

  await more.click();
  await expect(rows).toHaveCount(24);
  await page.getByText("Filters", { exact: true }).click();
  await page.getByRole("combobox", { name: "Source" }).selectOption("webhook");
  await expect(queue.getByText("0", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows).toHaveCount(12);
});

test("retrying a queue refresh after saving a stage only reads the queue", async ({ page, request }) => {
  const name = `Queue refresh ${Date.now()}`;
  const email = `refresh.${name.split(" ").at(-1)}@example.com`;
  const created = await request.post("/api/leads", { data: { name, email } });
  expect(created.status()).toBe(201);
  const { lead_id: id } = await created.json();

  let writes = 0;
  await page.route(`**/api/leads/${id}/stage`, async (route) => {
    if (route.request().method() === "PATCH") writes += 1;
    await route.continue();
  });
  let failRead = false;
  await page.route("**/api/leads?**", async (route) => {
    if (failRead) await route.fulfill({ status: 503, json: {} });
    else await route.continue();
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/en/pipeline");
  await page.getByRole("searchbox", { name: "Search leads" }).fill(email);
  const row = page.getByRole("region", { name: "Lead queue" }).getByRole("button", { name });
  await row.click();
  const stage = page.getByRole("region", { name: "Selected lead" }).getByRole("combobox");
  await expect(stage).toHaveValue("new");
  failRead = true;
  await stage.focus();
  const saved = page.waitForResponse((response) =>
    response.url().endsWith(`/api/leads/${id}/stage`) && response.request().method() === "PATCH");
  await stage.press("ArrowDown");
  expect((await saved).ok()).toBeTruthy();

  const retry = page.getByRole("alert").filter({ hasText: "The queue could not be refreshed." })
    .getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  await expect(stage).toHaveValue("new");
  await expect(stage).toBeFocused();
  failRead = false;
  await retry.click();
  await expect(stage).toHaveValue("contacted");
  await expect(stage).toBeFocused();
  await expect(retry).toBeHidden();
  expect(writes).toBe(1);
});
