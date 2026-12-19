import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseEnv } from 'node:util';

assert.equal(process.env.LEADFLOW_COMPOSE_PROJECT, 'leadflow-automation-ci',
  'Create the test owner only in the disposable automation CI project.');

const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { chromium } = require('@playwright/test');
const config = { ...parseEnv(readFileSync('.automation.env', 'utf8')), ...process.env };
const editor = `http://localhost:${config.N8N_HOST_PORT ?? '5678'}`;
const browser = await chromium.launch();

try {
  const page = await browser.newPage();
  await page.goto(editor + '/setup');
  await page.locator('[name=email]').fill('portfolio-owner@example.com');
  await page.locator('[name=firstName]').fill('LeadFlow');
  await page.locator('[name=lastName]').fill('Portfolio');
  await page.locator('[name=password]').fill(`LF-a9-${randomBytes(22).toString('hex')}`);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.waitForURL((url) => url.pathname !== '/setup');

  await page.goto(editor + '/settings/api');
  await page.getByText('Create API key', { exact: true }).click();
  await page.getByPlaceholder('e.g Internal Project').fill('LeadFlow read-only status');
  await page.getByText('Read only', { exact: true }).click();
  const saved = page.waitForResponse((response) =>
    response.url().endsWith('/api-keys') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const { data } = await (await saved).json();
  assert(data?.rawApiKey, 'The disposable owner did not receive a status key.');
  appendFileSync('.automation.env', `\nN8N_STATUS_KEY=${data.rawApiKey}\n`);

  if (process.argv.includes('--save-browser-session')) {
    mkdirSync('.automation-local', { recursive: true });
    await page.context().storageState({ path: '.automation-local/browser-auth.json' });
  }
  console.log('Created the disposable n8n owner and read-only status credential.');
} finally {
  await browser.close();
}
