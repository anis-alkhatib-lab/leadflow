import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';

// Run in a disposable pinned n8n container alongside a disposable Mailpit.
const directory = mkdtempSync(join(tmpdir(), 'leadflow-intake-test-'));
const env = { ...process.env, N8N_USER_FOLDER: directory, N8N_HOST: 'localhost',
  N8N_SECURE_COOKIE: 'false', N8N_DIAGNOSTICS_ENABLED: 'false', N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
  LEADFLOW_API_ORIGIN: 'http://127.0.0.1:8000' };
const tokens = ['api', 'hook', 'operator'].map((name) => name.padEnd(32, '0'));
const n8n = 'http://127.0.0.1:5678';
const intakeUrl = n8n + '/webhook/leadflow/intake';
const mailpit = 'http://mailpit:8025';
const privateEmail = 'synthetic-private@example.com';
const privateDetail = 'synthetic upstream diagnostic';
const requests = [];
let replies = [];

// The stub controls HTTP failures and records retry attempts at the LeadFlow API boundary.
const api = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/integrations/n8n/intake') {
    res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"detail":"Unexpected test request"}');
    return;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  requests.push({ path: req.url, authorization: req.headers.authorization, payload: JSON.parse(raw) });
  const [status, body] = replies.shift() ?? [500, { detail: 'Unexpected test request' }];
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
});

async function poll(description, read) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const result = await read().catch(() => undefined);
    if (result) return result;
    await wait(500);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

async function withEditor(check) {
  const server = spawn('n8n', ['start'], { env, stdio: 'ignore' });
  const stopped = new Promise((resolve) => server.once('exit', resolve));
  try {
    await poll('editor readiness', async () => (await fetch(n8n + '/healthz/readiness')).ok);
    return await check();
  } finally {
    server.kill();
    await stopped;
  }
}

function command(bin, args, input) {
  const result = spawnSync(bin, args, { env, input, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

const release = fileURLToPath(new URL('../', import.meta.url));
const setup = (root) => command(process.execPath, [join(root, 'scripts', 'provision.mjs'), 'setup'], JSON.stringify(tokens));
const fixture = join(directory, 'published.json');
function published() {
  command('n8n', ['export:workflow', '--id=LFIntakeV1', '--published', `--output=${fixture}`]);
  return JSON.parse(readFileSync(fixture, 'utf8'))[0];
}

const payload = { event_id: ' inbox-1 ', name: ' ريم ', email: ` ${privateEmail} `, city: ' دمشق ',
  message: ' شقة ', interest: 'Purchase ', budget: 1200, currency: ' usd ', source: ' Website ' };
const normalized = { event_id: 'inbox-1', name: 'ريم', email: privateEmail, city: 'دمشق',
  company: '', phone: null, inquiry: 'شقة\nPurchase\nBudget: 1200 USD\nAcquisition: Website', locale: 'ar' };

async function hit(body, status, expectedBody, upstream = [], key = tokens[1]) {
  const start = requests.length;
  replies = [...upstream];
  const response = await fetch(intakeUrl, {
    method: 'POST', headers: { 'X-LeadFlow-Key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
  });
  const actual = await response.json();
  assert.equal(response.status, status, JSON.stringify(actual));
  if (expectedBody) assert.deepEqual(actual, expectedBody);
  assert.deepEqual(requests.slice(start), upstream.map(() => ({
    path: '/integrations/n8n/intake', authorization: `Bearer ${tokens[0]}`, payload: normalized,
  })));
}

await withEditor(async () => {
  const response = await fetch(n8n + '/rest/owner/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'owner@example.com', firstName: 'Test', lastName: 'Owner', password: 'LocalTestOwner123' }),
  });
  assert(response.ok, 'The fixture owner could not be created');
});

if (process.argv[2]) {
  const predecessor = join(directory, 'predecessor');
  for (const part of ['scripts', 'workflows']) cpSync(join(release, part), join(predecessor, part), { recursive: true });
  cpSync(process.argv[2], join(predecessor, 'workflows', 'intake.json'));
  setup(predecessor);
  const previous = published();
  assert.match(setup(release), /Imported 0 credentials and 1 workflows/);
  assert.notEqual(published().versionId, previous.versionId);
} else {
  setup(release);
}

assert.equal(published().nodes.filter(({ type }) => type === 'n8n-nodes-base.respondToWebhook').length, 4,
  'Published intake needs one responder each for missing fields, contact validation, pass-through and technical failures');
console.log('PASS published intake has a single pass-through responder');

await new Promise((resolve) => api.listen(8000, '127.0.0.1', resolve));
try {
  await withEditor(async () => {
    // Editor readiness can precede registration of production webhooks.
    const rejected = await poll('production webhook registration', async () => {
      const response = await fetch(intakeUrl, {
        method: 'POST', headers: { 'X-LeadFlow-Key': tokens[2], 'Content-Type': 'application/json' },
        body: '{}', signal: AbortSignal.timeout(1500),
      });
      await response.text();
      return response.status !== 404 && response;
    });
    assert.equal(rejected.status, 403);
    assert.equal(requests.length, 0);
    await hit({}, 422, { outcome: 'invalid', detail: 'event_id, name and email or phone are required' });
    const validation = [{ field: 'body.email', code: 'invalid_email', message: 'Invalid email address' }];
    await hit(payload, 422, { outcome: 'invalid', detail: validation }, [[422, { detail: validation }]]);

    const assigned = { outcome: 'created', lead_id: 17, replayed: false, conflict_ids: [],
      assignment: { status: 'assigned', agent_id: 2 }, notification: { status: 'pending', id: 8 } };
    const unassigned = { ...assigned, lead_id: 18, assignment: { status: 'unassigned', agent_id: null },
      notification: { status: 'not_queued', id: null } };
    for (const [status, body] of [[201, assigned], [201, unassigned], [200, { ...assigned, replayed: true }],
      [200, { ...assigned, outcome: 'duplicate' }], [409, { ...unassigned, lead_id: null, outcome: 'conflict',
        conflict_ids: [17, 18], assignment: { status: 'not_applicable', agent_id: null } }]]) {
      await hit(payload, status, body, [[status, body]]);
    }

    const unavailable = [503, { detail: privateDetail }];
    await hit(payload, 201, assigned, [unavailable, [201, assigned]]);
    await hit(payload, 503, { outcome: 'unavailable', retryable: true, detail: 'Retry using the same event_id' },
      [unavailable, unavailable]);
    await hit(payload, 502, { outcome: 'integration_error', retryable: false, detail: 'Contact the integration operator' },
      [[401, { detail: privateDetail }]]);

    const alerts = await poll('two technical failure alerts', async () => {
      const { messages } = await (await fetch(mailpit + '/api/v1/messages')).json();
      const matching = messages.filter(({ Subject }) => Subject === 'LeadFlow automation failure · Lead Intake and CRM Automation');
      return matching.length >= 2 && matching;
    });
    assert.equal(alerts.length, 2);
    for (const { ID } of alerts) {
      const message = await (await fetch(`${mailpit}/api/v1/message/${ID}`)).json();
      assert.match(message.Text, /Execution ID: \d+/);
      for (const value of [...tokens, privateEmail, privateDetail, normalized.name]) {
        assert(!JSON.stringify(message).includes(value), 'Technical alert exposed private data');
      }
    }
  });
} finally {
  api.close();
}

const database = new DatabaseSync(join(directory, '.n8n', 'database.sqlite'), { readOnly: true });
try {
  // The pinned n8n version marks unsaved executions deleted before its pruning job runs.
  const visible = database.prepare(
    "SELECT count(*) AS total FROM execution_entity WHERE workflowId IN ('LFIntakeV1', 'LFErrorsV1') AND deletedAt IS NULL",
  ).get();
  assert.equal(visible.total, 0, 'Intake and technical alerts must stay out of completed execution history');
} finally {
  database.close();
}
console.log('PASS published intake contract, bounded retry, sanitized alerts and execution privacy');
