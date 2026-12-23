import { chromium, expect } from "@playwright/test";
import { mkdtemp, mkdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const app = process.env.LEADFLOW_E2E_URL ?? "http://127.0.0.1:3000";
const inbox = process.env.LEADFLOW_E2E_MAILPIT_URL ?? "http://127.0.0.1:8025";
const docs = fileURLToPath(new URL("../../docs/", import.meta.url));
const screenshotDir = resolve(docs, "screenshots");
const viewport = { width: 1440, height: 1000 };
const email = "amal.harbi@example.com";
const name = "أمل الحربي";

async function open(page, path) {
  const response = await page.goto(app + path);
  if (!response?.ok()) throw new Error(`Could not open ${path}`);
}

async function captureScreens(browser) {
  await mkdir(screenshotDir, { recursive: true });
  for (const screen of [
    { path: "/en", file: "overview-en", size: viewport, locale: "en-US" },
    { path: "/ar/pipeline", file: "pipeline-ar", size: viewport, locale: "ar-SA" },
    { path: "/ar", file: "mobile-ar", size: { width: 390, height: 844 }, locale: "ar-SA" },
    { path: "/en", file: "mobile-en", size: { width: 390, height: 844 }, locale: "en-US" },
  ]) {
    const page = await browser.newPage({ viewport: screen.size, locale: screen.locale });
    await open(page, screen.path);
    if (screen.path.endsWith("pipeline")) {
      await page.getByRole("region", { name: "قائمة العملاء" }).getByRole("list").getByRole("button").first().waitFor();
    } else {
      await page.getByTestId("totalLeads").waitFor();
    }
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: resolve(screenshotDir, `${screen.file}.png`) });
    await page.close();
  }
}

async function caption(page, text) {
  await page.evaluate((content) => {
    const note = document.getElementById("portfolio-caption") ?? document.createElement("aside");
    note.id = "portfolio-caption";
    note.dir = "ltr";
    note.textContent = content;
    Object.assign(note.style, {
      position: "fixed", bottom: "18px", left: "50%", transform: "translateX(-50%)",
      zIndex: "9999", borderRadius: "8px", padding: "11px 20px", background: "#183632",
      color: "white", font: "500 15px/1.45 system-ui", width: "max-content",
      maxWidth: "92vw", textAlign: "center", pointerEvents: "none",
    });
    const layer = document.querySelector("dialog[open]") ?? document.body;
    layer.append(note);
  }, text);
}

async function showInbox(page, count) {
  await page.goto(inbox);
  const search = page.getByRole("textbox", { name: "Search" });
  await search.fill(email);
  await search.press("Enter");
  const messages = page.locator('a[href^="/view/"]:visible');
  await expect(messages).toHaveCount(count, { timeout: 15000 });
}

async function record(browser) {
  const search = await fetch(`${app}/api/leads?q=${encodeURIComponent(email)}`).then((res) => res.json());
  if (search.total !== 0) throw new Error("Reset the demo workspace before recording.");
  const dir = await mkdtemp(resolve(tmpdir(), "leadflow-portfolio-"));
  const context = await browser.newContext({ viewport, recordVideo: { dir, size: viewport } });
  const page = await context.newPage();
  const video = page.video();
  const started = Date.now();
  const until = (seconds) => setTimeout(Math.max(0, seconds * 1000 - (Date.now() - started)));
  try {
    await open(page, "/en");
    await page.getByTestId("totalLeads").waitFor();
    await caption(page, "LeadFlow tracks inquiries, follow-ups and conversion across one sales workspace.");
    await until(8);

    await page.getByRole("link", { name: "Switch to Arabic" }).click();
    await page.getByRole("button", { name: "عميل جديد", exact: true }).click();
    const form = page.getByRole("dialog");
    await caption(page, "Create an Arabic property inquiry. The sales keyword assigns its category.");
    await form.getByLabel("الاسم", { exact: true }).pressSequentially(name, { delay: 75 });
    await form.getByLabel("البريد الإلكتروني").pressSequentially(email, { delay: 45 });
    await form.getByLabel("الشركة").fill("دار أفق العقارية");
    await form.getByLabel("المدينة").fill("الرياض");
    await form.getByLabel("الاستفسار", { exact: true }).fill("أرغب في شراء شقة بالقرب من مركز الملك عبدالله المالي.");
    await until(22);
    await form.getByRole("button", { name: "إنشاء عميل", exact: true }).click();
    await expect(form).toBeHidden();
    await until(26);

    await page.getByRole("navigation").getByRole("link", { name: "استقبال الاستفسارات" }).click();
    await page.getByLabel("اختيار ملف CSV").setInputFiles(fileURLToPath(new URL("../public/demo-duplicate.csv", import.meta.url)));
    await page.getByRole("button", { name: "استيراد CSV", exact: true }).click();
    await expect(page.getByTestId("import-duplicate")).toBeVisible();
    await caption(page, "The CSV uses the same email in uppercase. LeadFlow links the duplicate to the existing lead.");
    await until(34);
    await page.getByRole("link", { name: "فتح العميل", exact: true }).click();
    await page.getByRole("heading", { name, exact: true }).waitFor();
    await caption(page, "The original owner and inquiry are still attached to the lead.");
    await until(41);

    await showInbox(page, 1);
    await caption(page, "The owner received one assignment email in the simulated inbox.");
    await until(51);

    await open(page, "/ar/automation");
    await page.getByRole("button", { name: "تقديم ٢٤ ساعة" }).click();
    await expect(page.getByRole("status").filter({ hasText: "تم تحديث ساعة العرض" })).toBeVisible();
    await caption(page, "Advance the demo clock by 24 hours while the lead is still New.");
    await until(58);
    await showInbox(page, 2);
    await caption(page, "The scheduler sent one reminder to the same owner.");
    await until(68);

    await open(page, "/ar/pipeline");
    await page.getByRole("searchbox", { name: "البحث عن عميل" }).fill(email);
    const queue = page.getByRole("region", { name: "قائمة العملاء" });
    await queue.getByRole("button", { name }).click();
    const detail = page.getByRole("region", { name: "العميل المحدد" });
    const stage = detail.getByRole("combobox");
    await stage.selectOption("contacted");
    await expect(stage).toHaveValue("contacted");
    await caption(page, "Read the original inquiry and move the lead to Contacted from the Arabic follow-up queue.");
    await until(77);
    await detail.getByRole("link", { name: "فتح العميل" }).click();
    await page.getByRole("heading", { name, exact: true }).waitFor();
    await caption(page, "The activity history records the previous stage, the new stage and the time of the move.");
    await until(88);
    await context.close();
    await video.saveAs(resolve(docs, "leadflow-demo.webm"));
  } finally {
    await context.close();
    await unlink(await video.path()).catch(() => undefined);
  }
}

const browser = await chromium.launch();
try {
  await captureScreens(browser);
  if (process.argv.includes("--record")) await record(browser);
} finally {
  await browser.close();
}
