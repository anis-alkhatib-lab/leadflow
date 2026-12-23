import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';

// The pinned n8n container runs this fixture without external network access.
const directory = mkdtempSync(join(tmpdir(), 'leadflow-report-test-'));
const env = { ...process.env, N8N_USER_FOLDER: directory, N8N_HOST: 'localhost',
  N8N_SECURE_COOKIE: 'false', N8N_DIAGNOSTICS_ENABLED: 'false', N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
  LEADFLOW_API_ORIGIN: 'http://127.0.0.1:8000', GENERIC_TIMEZONE: 'Asia/Damascus' };
const editor = 'http://127.0.0.1:5678';
const tokens = ['api', 'hook', 'operator'].map((name) => name.padEnd(32, '0'));
const daily = '/integrations/n8n/reports/daily';
const periodPath = daily + '/period';
const pinned = '2026-12-15';
const requests = [];
let localDay = pinned;
let claimCount = 0;
const { promise: previewAcknowledged, resolve: releasePreview } = Promise.withResolvers();

// The LeadFlow boundary rolls over to the next day on the first failed claim.
const api = createServer(async (req, res) => {
  const request = { method: req.method, path: req.url, authorization: req.headers.authorization };
  if (req.method === 'POST') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    request.body = JSON.parse(raw);
  }
  requests.push(request);
  let status = 200;
  let response = { detail: 'Unexpected report request' };
  const path = new URL(req.url, 'http://localhost');
  if (request.authorization !== `Bearer ${tokens[0]}`) {
    status = 401;
  } else if (req.method === 'GET' && path.pathname === periodPath) {
    response = { day: path.searchParams.get('day') ?? localDay, timezone: 'Asia/Damascus' };
  } else if (req.method === 'GET' && path.pathname === daily) {
    await previewAcknowledged;
    response = { period: { day: path.searchParams.get('day') ?? localDay }, activity: { new: 2 } };
  } else if (req.method === 'POST' && req.url === daily) {
    claimCount += 1;
    if (claimCount === 1) {
      localDay = '2026-12-16';
      status = 503;
      response = { detail: 'Temporary claim failure' };
    } else {
      status = 202;
      response = { outcome: 'queued', id: 1, status: 'pending', attempts: 0 };
    }
  } else {
    status = 404;
  }
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(response));
});

async function poll(description, read) {
  for (let attempt = 0; attempt < 90; attempt++) {
    const result = await read();
    if (result) return result;
    await wait(400);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

async function withEditor(check) {
  const server = spawn('n8n', ['start'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (data) => { output += data; });
  const stopped = new Promise((resolve) => server.once('exit', resolve));
  try {
    await poll('editor readiness', async () => fetch(editor + '/healthz/readiness').then(({ ok }) => ok, () => false));
    await check();
  } catch (error) {
    console.error(output);
    throw error;
  } finally {
    server.kill();
    await stopped;
  }
}

function reportRuns() {
  const database = new DatabaseSync(join(directory, '.n8n', 'database.sqlite'), { readOnly: true });
  try {
    return database.prepare(`SELECT mode, status FROM execution_entity
      WHERE workflowId = 'LFDailyReportV1' ORDER BY id`).all();
  } finally {
    database.close();
  }
}

const release = join(directory, 'release');
for (const part of ['scripts', 'workflows']) {
  cpSync(new URL(`../${part}/`, import.meta.url), join(release, part), { recursive: true });
}
const file = join(release, 'workflows', 'report.json');
const report = JSON.parse(readFileSync(file, 'utf8'));
const schedule = report.nodes.find(({ type }) => type === 'n8n-nodes-base.scheduleTrigger');
assert.equal(report.settings.timezone, undefined, 'Production uses the configured instance timezone');
assert.deepEqual(schedule.parameters.rule.interval, [{ field: 'cronExpression', expression: '0 8 * * *' }]);
schedule.parameters.rule.interval[0].expression = '*/15 * * * * *';
writeFileSync(file, JSON.stringify(report));

await withEditor(async () => {
  const response = await fetch(editor + '/rest/owner/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'owner@example.com', firstName: 'Test', lastName: 'Owner', password: 'LocalTestOwner123' }),
  });
  assert(response.ok, 'The fixture owner could not be created');
});
const setup = spawnSync(process.execPath, [join(release, 'scripts', 'provision.mjs'), 'setup'],
  { env, input: JSON.stringify(tokens), encoding: 'utf8' });
assert.equal(setup.status, 0, setup.stderr || setup.stdout);
assert.match(setup.stdout, /Published Daily Sales Intelligence/);
assert.match(setup.stdout, /Published LeadFlow Operator Controls/);
assert(setup.stdout.indexOf('Published Daily Sales Intelligence') < setup.stdout.indexOf('Published LeadFlow Operator Controls'));

await new Promise((resolve) => api.listen(8000, '127.0.0.1', resolve));
try {
  await withEditor(async () => {
    await poll('completed schedule execution', () => reportRuns().some(({ mode, status }) => mode === 'trigger' && status === 'success'));
    const [period, first, retry] = requests;
    const authorization = `Bearer ${tokens[0]}`;
    assert.deepEqual(period, { method: 'GET', path: periodPath, authorization });
    for (const claim of [first, retry]) {
      assert.deepEqual(claim, { method: 'POST', path: daily, authorization, body: { day: pinned, language: null } });
    }
    const previewDay = '2025-03-09';
    const control = (key) => fetch(editor + '/webhook/leadflow/control/report', {
      method: 'POST', signal: AbortSignal.timeout(3000), headers: { 'X-LeadFlow-Key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ day: previewDay, language: 'ar', preview: true }),
    });
    const rejected = await control(tokens[1]);
    assert.equal(rejected.status, 403);
    await rejected.text();
    try {
      const acknowledged = await control(tokens[2]);
      assert.equal(acknowledged.status, 200);
      assert.deepEqual(await acknowledged.json(), { message: 'Workflow was started' });
    } finally {
      releasePreview();
    }
    await poll('completed preview child execution', () => reportRuns().some(({ mode, status }) => mode === 'integrated' && status === 'success'));
    assert.deepEqual(requests.filter(({ path, body }) => path.includes(previewDay) || body?.day === previewDay),
      [{ method: 'GET', path: daily + '?day=' + previewDay, authorization }]);
  });
} finally {
  api.close();
}
console.log('PASS production schedule definition, real schedule tick, midnight retry and authenticated preview child');
