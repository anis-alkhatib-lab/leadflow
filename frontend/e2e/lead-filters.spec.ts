import { expect, test } from "@playwright/test";

test("All Leads opens with all owners when the shortcut URL has an invalid owner", async ({ page }) => {
  await page.goto("/en/leads?agent=invalid");

  await expect(page.getByRole("region", { name: "All leads", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Owner", exact: true })).toHaveValue("");
  await expect(page).toHaveURL(/\/en\/leads\?agent=invalid$/);
});

test("Arabic filters select the same Leads in Overview, Pipeline and All Leads", async ({ page, request }) => {
  const fixture = await request.get("/api/leads?q=gcc.lead.002%40example.com");
  expect(fixture.ok()).toBeTruthy();
  const { items: [lead] } = await fixture.json();
  expect(lead).toMatchObject({ source: "webhook", agent: null, stage: "new" });
  const date = lead.created_at.slice(0, 10);
  const arabicDate = date.replace(/[0-9]/g, (digit: string) => "٠١٢٣٤٥٦٧٨٩"[Number(digit)]);
  const matches = await request.get(`/api/leads?source=webhook&agent=0&date_from=${date}&date_to=${date}`);
  expect(matches.ok()).toBeTruthy();
  const { items, total } = await matches.json() as { items: { id: number; name: string }[]; total: number };
  expect(total).toBeGreaterThan(0);

  const views = [
    { heading: "نظرة عامة", label: "أحدث العملاء" },
    { heading: "جميع العملاء", label: "جميع العملاء" },
    { heading: "قائمة المتابعة", label: "قائمة العملاء" },
  ];
  await page.goto("/ar");
  for (const { heading, label } of views) {
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    const pipeline = heading === "قائمة المتابعة";
    if (pipeline) await page.getByText("عوامل التصفية", { exact: true }).click();
    const owner = page.getByRole("combobox", { name: "المسؤول", exact: true });
    const source = page.getByRole("combobox", { name: "المصدر", exact: true });
    const from = page.getByRole("textbox", { name: "من", exact: true });
    const to = page.getByRole("textbox", { name: "إلى", exact: true });
    await expect(source).toHaveValue("");
    await expect(from).toHaveValue("");
    await expect(owner).toHaveValue(heading === "جميع العملاء" ? "0" : "");
    await source.selectOption("webhook");
    await owner.selectOption("0");
    await from.fill(arabicDate);
    await to.fill(arabicDate);
    const results = page.getByRole("region", { name: label, exact: true });
    const leadLinks = pipeline ? results.getByRole("list").getByRole("button") : results.locator('a[href^="/ar/leads/"]');
    await expect(leadLinks).toHaveCount(total);
    for (const { id, name } of items) {
      if (pipeline) {
        await leadLinks.filter({ hasText: name }).click();
        await expect(page.getByRole("link", { name: "فتح العميل", exact: true })).toHaveAttribute("href", `/ar/leads/${id}`);
      } else {
        await expect(results.locator(`a[href="/ar/leads/${id}"]`)).toHaveCount(1);
      }
    }

    if (heading === "نظرة عامة") {
      await expect(page.getByTestId("totalLeads")).toHaveText(new Intl.NumberFormat("ar").format(total));
      await page.getByRole("link", { name: "غير معيّن (" }).click();
      await expect(page).toHaveURL(/\/ar\/leads\?agent=0$/);
      await expect(owner).toHaveValue("0");
    } else {
      await to.fill("٢٠٠٠-٠٢-٣٠");
      await to.press("Tab");
      await expect(to).toHaveAttribute("aria-invalid", "true");
      await expect(leadLinks).toHaveCount(total);
      await page.getByRole("button", { name: "مسح عوامل التصفية" }).click();
      await expect(to).toHaveValue("");
      await expect(to).toHaveAttribute("aria-invalid", "false");
      await expect(from).toHaveValue("");
      await expect(source).toHaveValue("");
      await expect(owner).toHaveValue("");
      await expect(leadLinks.first()).toBeVisible();
      await expect(leadLinks).not.toHaveCount(total);
      if (heading === "جميع العملاء") {
        await expect(page).toHaveURL(/\/ar\/leads\?agent=0$/);
        await page.getByRole("navigation").getByRole("link", { name: "مسار المبيعات", exact: true }).click();
      } else {
        await expect(page).toHaveURL(/\/ar\/pipeline$/);
      }
    }
  }
});

test("All Leads resets pagination on criteria changes and sorts each matching Lead", async ({ page, request }) => {
  const group = `Filter sample ${Date.now()}`;
  const oldest = `${group} Z`;
  const newest = `${group} A`;
  for (const [index, name] of [oldest, newest].entries()) {
    const created = await request.post("/api/leads", { data: { name, email: `filter.${Date.now()}.${index}@example.com` } });
    expect(created.status()).toBe(201);
  }
  await page.goto("/en/leads");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText(/^21–40 of/)).toBeVisible();
  await page.getByRole("combobox", { name: "Source", exact: true }).selectOption("webhook");
  await expect(page.getByText(/^1–20 of/)).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText(/^21–40 of/)).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByText(/^1–20 of/)).toBeVisible();

  await page.getByRole("searchbox", { name: "Search leads" }).fill(group);
  const links = page.getByRole("region", { name: "All leads", exact: true }).getByRole("link");
  await expect(links).toHaveText([newest, oldest]);
  const sort = page.getByRole("combobox", { name: "Sort", exact: true });
  await sort.selectOption("oldest");
  await expect(links).toHaveText([oldest, newest]);
  await sort.selectOption("name");
  await expect(links).toHaveText([newest, oldest]);
  await expect(page).toHaveURL(/\/en\/leads$/);
});
