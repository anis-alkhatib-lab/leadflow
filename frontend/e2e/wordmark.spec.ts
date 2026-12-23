import { expect, test } from "@playwright/test";

test("the English workspace has a live text Overview wordmark and no favicon", async ({ page }) => {
  await page.goto("/en/agents");
  const wordmark = page.getByRole("link", { name: "LEADFLOW", exact: true });
  await expect(wordmark).toHaveText("LEADFLOW", { timeout: 5000 });
  await expect(wordmark).toHaveCSS("font-family", /, serif$/);
  await expect(wordmark).toHaveCSS("direction", "ltr");
  await expect(wordmark.locator("svg, img")).toHaveCount(0);
  await expect(page.locator('link[rel~="icon"]')).toHaveCount(0);

  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(wordmark).toBeFocused();
  await wordmark.press("Enter");
  await expect(page).toHaveURL(/\/en$/);
});

for (const { locale, collapse, expand } of [
  { locale: "en", collapse: "Collapse sidebar", expand: "Expand sidebar" },
  { locale: "ar", collapse: "طي القائمة", expand: "توسيع القائمة" },
]) {
  test(`the ${locale} wordmark fits inside collapsed navigation`, async ({ page }) => {
    await page.goto(`/${locale}/agents`);
    const wordmark = page.getByRole("link", { name: "LEADFLOW", exact: true });
    const sidebar = page.getByRole("complementary");
    await expect(wordmark).toBeVisible();
    await expect(wordmark).toHaveCSS("direction", "ltr");
    await expect(wordmark).toHaveCSS("font-family", /, serif$/);
    const expanded = (await sidebar.boundingBox())!;
    await page.getByRole("button", { name: collapse }).click();
    await expect(page.getByRole("button", { name: expand })).toBeVisible();
    const compact = (await sidebar.boundingBox())!;
    const link = (await wordmark.boundingBox())!;
    expect(compact.width).toBeLessThan(expanded.width);
    expect(link.x).toBeGreaterThan(compact.x);
    expect(link.x + link.width).toBeLessThan(compact.x + compact.width);

    await wordmark.focus();
    await wordmark.press("Enter");
    await expect(page).toHaveURL(`/${locale}`);
  });
}

for (const { locale, nav, close } of [
  { locale: "en", nav: "Open navigation", close: "Close" },
  { locale: "ar", nav: "فتح القائمة", close: "إغلاق" },
]) {
  test(`the ${locale} mobile menu wordmark is a keyboard link to Overview`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 780 });
    await page.goto(`/${locale}/agents`);
    const wordmark = page.getByRole("link", { name: "LEADFLOW", exact: true });
    const trigger = page.getByRole("button", { name: nav, exact: true });
    await expect(wordmark).toBeHidden();
    await trigger.press("Enter");
    const closeButton = page.getByRole("complementary").getByRole("button", { name: close, exact: true });
    await expect(closeButton).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(wordmark).toBeFocused();
    await expect(wordmark).toHaveCSS("direction", "ltr");
    await expect(wordmark).toHaveCSS("font-family", /, serif$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    await wordmark.press("Enter");
    await expect(page).toHaveURL(`/${locale}`);
    await expect(wordmark).toBeHidden();
    await expect(trigger).toBeFocused();
  });
}

test("the workspace profile has no secondary LeadFlow mark", async ({ page }) => {
  await page.goto("/en/agents");
  const sidebar = page.getByRole("complementary");
  await expect(sidebar.getByText("Sales workspace", { exact: true })).toBeVisible();
  await expect(sidebar.getByText("LF", { exact: true })).toHaveCount(0, { timeout: 5000 });
});
