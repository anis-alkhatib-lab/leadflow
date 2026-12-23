import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const config = { ...parseEnv(readFileSync('.automation.env', 'utf8')), ...process.env };
const root = config.LEADFLOW_TEST_API ?? 'http://127.0.0.1:8000';
const n8n = `http://127.0.0.1:${config.N8N_HOST_PORT ?? '5678'}`;
const mailpit = config.LEADFLOW_TEST_MAILPIT ?? 'http://127.0.0.1:8025';
const integration = '/integrations/n8n';
const authorization = { Authorization: `Bearer ${config.AUTOMATION_TOKEN}` };
const run = randomUUID().slice(0, 8);
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));
const project = config.LEADFLOW_COMPOSE_PROJECT ?? 'leadflow-automation-demo';
assert(['leadflow-automation-demo', 'leadflow-automation-qa-final', 'leadflow-automation-ci'].includes(project));
const composeArgs = ['compose', '-p', project, '-f', 'docker-compose.yml', '-f', 'n8n/compose.yml',
  ...(existsSync('.env') ? ['--env-file', '.env'] : []), '--env-file', '.automation.env', '--profile', 'automation'];
const compose = (...args) => execFileSync('docker', [...composeArgs, ...args], { stdio: 'pipe' });

function db(sql, parameters = []) {
  const code = `import json, os, sys
import psycopg
with psycopg.connect(os.environ['DATABASE_URL'].replace('+psycopg', ''), autocommit=True) as db:
    result = db.execute(sys.argv[1], json.loads(sys.argv[2]))
    print(json.dumps(result.fetchall() if result.description else [], default=str))`;
  const args = ['-c', code, sql, JSON.stringify(parameters)];
  const command = config.LEADFLOW_TEST_PYTHON ?? 'docker';
  const commandArgs = config.LEADFLOW_TEST_PYTHON ? args : [
    ...composeArgs, 'exec', '-T', 'api', 'python', ...args,
  ];
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return JSON.parse(result.stdout);
}

async function request(base, path, { method = 'GET', body, headers = {}, status = 200 } = {}) {
  const response = await fetch(base + path, { method, signal: AbortSignal.timeout(20_000),
    headers: { Connection: 'close', ...headers, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body) });
  const content = await response.text();
  assert.equal(response.status, status, `${method} ${path} ${content}`);
  return content && response.headers.get('content-type')?.includes('application/json') ? JSON.parse(content) : content;
}

const api = (path, options) => request(root, path, options);
const hook = (path, body, status = 200, control = false, token = null) => request(n8n, `/webhook/leadflow/${path}`, {
  method: 'POST', body, status,
  headers: { 'X-LeadFlow-Key': token ?? (control ? config.AUTOMATION_CONTROL_TOKEN : config.AUTOMATION_HOOK_TOKEN) },
});

async function poll(description, read, attempts = 30) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const result = await read();
    if (result) return result;
    await wait(600);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function mail(subject) {
  const inbox = await request(mailpit, '/api/v1/messages?limit=200');
  return inbox.messages.filter((message) => message.Subject === subject);
}

const payload = (label, fields = {}) => ({
  event_id: `${run}-${label}`, name: `Portfolio ${run} ${label}`, email: `${run}-${label}@example.com`,
  interest: 'Purchase', source: 'Website', ...fields,
});

const newLead = (label, fields) => hook('intake', payload(label, fields), 201);

const waitForReport = () => poll('registered authenticated report control', async () => {
  try {
    const response = await fetch(n8n + '/webhook/leadflow/control/report', {
      method: 'POST', signal: AbortSignal.timeout(2000),
      headers: { 'X-LeadFlow-Key': 'invalid-test-key', 'Content-Type': 'application/json' },
      body: '{}',
    });
    return response.status === 403;
  } catch {
    return false;
  }
}, 90);
await waitForReport();
const editorId = compose('ps', '-q', 'n8n').toString().trim();
assert(editorId, 'The fixture editor must be running before preflight');
const editorState = () => execFileSync('docker',
  ['inspect', '--format', '{{.State.Running}} {{.State.StartedAt}}', editorId], { encoding: 'utf8' }).trim();
const runningBeforePreflight = editorState();
const preflight = execFileSync(process.execPath, ['n8n/scripts/manage.mjs', 'preflight'], {
  encoding: 'utf8', env: { ...process.env, LEADFLOW_COMPOSE_PROJECT: project },
});
assert.match(preflight, /Managed workflow and credential preflight passed/);
assert.equal(compose('ps', '-q', 'n8n').toString().trim(), editorId);
assert.equal(editorState(), runningBeforePreflight, 'Online preflight must leave the same editor running');
console.log('PASS online preflight leaves the editor running');
await hook('control/follow-up', {}, 404, true);
if (db('SELECT count(*) FROM leads')[0][0] === 0) {
  const day = '2025-01-08';
  await hook('control/report', { day }, 200, true);
  const preview = await poll('actual empty workspace report', async () => (await mail(`Daily sales intelligence · ${day}`))[0]);
  assert.match((await request(mailpit, `/api/v1/message/${preview.ID}`)).HTML, /—/);
  const [[cumulative]] = db("SELECT metrics->'cumulative' FROM sales_reports WHERE local_day = %s", [day]);
  assert.deepEqual(cumulative, { total: 0, won: 0, conversion_rate: null });
  console.log('PASS empty-workspace report, null denominator and Mailpit rendering');
}
await hook('intake', {}, 403, false, 'invalid-test-key');
await hook('intake', { name: 'No contact', event_id: `${run}-no-contact` }, 422);
await hook('intake', payload('invalid', { email: 'bad-contact' }), 422);
await hook('intake', payload('invalid-phone', { email: null, phone: 'bad-phone' }), 422);

const roster = await api('/agents');
if (!roster.some(({ active }) => active)) {
  await api('/agents', { method: 'POST', body: { name: 'Portfolio agent', email: 'portfolio-agent@example.com' }, status: 201 });
}
const number = BigInt(`0x${run}`).toString().slice(-8).padStart(8, '0');
const english = payload('intake', { phone: `+97150${number}` });
const first = await hook('intake', english, 201);
assert.equal(first.assignment.status, 'assigned');
assert(first.notification.id);
const replay = await hook('intake', english);
assert.equal(replay.replayed, true);
assert.equal(replay.lead_id, first.lead_id);
const reused = await hook('intake', { ...english, email: `${run}-wrong@example.com` }, 409);
assert.equal(reused.outcome, 'event_id_conflict');
assert.equal(reused.lead_id, null);
const simultaneous = payload('concurrent');
const overlapping = await Promise.all(Array.from({ length: 5 }, () => fetch(`${n8n}/webhook/leadflow/intake`, {
  method: 'POST', headers: { 'X-LeadFlow-Key': config.AUTOMATION_HOOK_TOKEN, 'Content-Type': 'application/json' },
  body: JSON.stringify(simultaneous), signal: AbortSignal.timeout(20_000),
})));
assert.deepEqual(overlapping.map(({ status }) => status).sort(), [200, 200, 200, 200, 201]);
const overlappingResults = await Promise.all(overlapping.map((response) => response.json()));
const [concurrentId] = new Set(overlappingResults.map(({ lead_id }) => lead_id));
assert(overlappingResults.every(({ lead_id }) => lead_id === concurrentId));
assert.deepEqual(db(`SELECT (SELECT count(*) FROM leads WHERE email = %s),
  (SELECT count(*) FROM source_events WHERE external_id = %s),
  (SELECT count(*) FROM activities WHERE lead_id = %s AND kind = 'assigned'),
  (SELECT count(*) FROM notifications WHERE lead_id = %s AND kind = 'assignment')`,
[simultaneous.email, simultaneous.event_id, concurrentId, concurrentId]), [[1, 1, 1, 1]]);
const duplicate = await hook('intake', { ...english, event_id: `${run}-existing`, name: 'Different name', email: ` ${english.email.toUpperCase()} ` });
assert.equal(duplicate.outcome, 'duplicate');
const arabic = await newLead('arabic', { name: `ريم ${run}`, message: 'أرغب في شراء شقة بالقرب من المترو' });
assert.equal((await api(`/leads/${arabic.lead_id}`)).lead.locale, 'ar');
const conflict = await hook('intake', { ...payload('conflict'), email: `${run}-arabic@example.com`, phone: english.phone }, 409);
assert.equal(conflict.outcome, 'conflict');
assert.deepEqual(conflict.conflict_ids, [first.lead_id, arabic.lead_id]);
assert.deepEqual(db(`SELECT name, email, (SELECT count(*) FROM notifications WHERE lead_id = leads.id AND kind = 'assignment')
  FROM leads WHERE id = %s`, [first.lead_id]), [[english.name, english.email, 1]]);
const assignment = await poll('assignment email', async () => (await mail(`New lead assigned · ${english.name}`))[0]);
assert(assignment.ID);
if (db("SELECT count(*) FROM leads WHERE stage = 'won'")[0][0] === 0) {
  const [[day]] = db(`SELECT max(d)::date::text FROM generate_series(date '2025-02-01', date '2025-02-07', '1 day') d
    WHERE NOT EXISTS (SELECT FROM sales_reports WHERE local_day = d::date)`);
  if (day) {
    await hook('control/report', { day }, 200, true);
    const message = await poll('nonempty workspace with zero wins', async () => (await mail(`Daily sales intelligence · ${day}`))[0]);
    const [[stats]] = db("SELECT metrics->'cumulative' FROM sales_reports WHERE local_day = %s", [day]);
    assert(stats.total > 0);
    assert.equal(stats.conversion_rate, 0);
    assert.match((await request(mailpit, `/api/v1/message/${message.ID}`)).HTML, /0\.0%/);
    console.log('PASS nonempty-workspace report renders zero conversion');
  }
}
console.log(`PASS intake, replay, duplicate, validation, conflict, Arabic, PostgreSQL and SMTP (lead ${first.lead_id})`);

const contacted = await newLead('contacted');
await api(`/leads/${contacted.lead_id}/stage`, { method: 'PATCH', body: { stage: 'contacted' } });
const won = await newLead('won');
await api(`/leads/${won.lead_id}/stage`, { method: 'PATCH', body: { stage: 'won' } });
const lost = await newLead('lost');
await api(`/leads/${lost.lead_id}/stage`, { method: 'PATCH', body: { stage: 'lost' } });
let unassigned;
const active = (await api('/agents')).filter((agent) => agent.active);
try {
  for (const { id, ...agent } of active) await api(`/agents/${id}`, { method: 'PUT', body: { ...agent, active: false } });
  unassigned = await newLead('unassigned');
  assert.equal(unassigned.assignment.status, 'unassigned');
  assert.equal(unassigned.notification.status, 'not_queued');
} finally {
  for (const { id, ...agent } of active) await api(`/agents/${id}`, { method: 'PUT', body: agent });
}
const before = await api('/settings');
compose('stop', 'n8n');
try {
  await api('/settings/clock', { method: 'PUT', body: { hours: before.clock_hours + 24 } });
  assert.equal((await api(`/leads/${unassigned.lead_id}`)).lead.overdue, true);
  const subject = `24-hour lead reminder · ${english.name}`;
  await poll('core reminder email while n8n is stopped', async () => (await mail(subject))[0]);
  await wait(3400);
  assert.deepEqual(db(`SELECT lead_id, status FROM notifications WHERE kind = 'reminder' AND lead_id = ANY(%s)
    ORDER BY lead_id`, [[first.lead_id, contacted.lead_id, unassigned.lead_id, won.lead_id, lost.lead_id]]), [[first.lead_id, 'sent']]);
  assert.equal((await mail(subject)).length, 1);
} finally {
  await api('/settings/clock', { method: 'PUT', body: { hours: before.clock_hours } });
  compose('start', 'n8n');
}
await waitForReport();
console.log('PASS core reminder while n8n is stopped, with one delivery and overdue unassigned lead');

const retryLead = await newLead('retry');
const reminder = () => db("SELECT id, status, attempts FROM notifications WHERE lead_id = %s AND kind = 'reminder'", [retryLead.lead_id])[0];
compose('stop', 'mailpit');
try {
  db("UPDATE leads SET created_at = now() - interval '26 hours' WHERE id = %s", [retryLead.lead_id]);
  await poll('recorded SMTP failure', () => reminder()?.[1] === 'failed');
  assert.deepEqual(reminder().slice(1), ['failed', 1]);
} finally {
  compose('start', 'mailpit');
}
await poll('Mailpit readiness', async () => {
  try { await mail(''); return true; }
  catch { return false; }
});
const [reminderId] = reminder();
await Promise.all([1, 2].map(() => api(`/notifications/${reminderId}/retry`, { method: 'POST' })));
await poll('recovered reminder', () => reminder()?.[1] === 'sent');
assert.deepEqual(reminder(), [reminderId, 'sent', 2]);
assert.deepEqual(db('SELECT status FROM delivery_attempts WHERE notification_id = %s ORDER BY id', [reminderId]), [['failed'], ['sent']]);
assert.equal((await mail(`24-hour lead reminder · ${payload('retry').name}`)).length, 1);
console.log('PASS reminder SMTP failure and two operator retries with one delivery');

const zone = config.AUTOMATION_TIMEZONE ?? 'Asia/Damascus';
const [[day, empty, prior]] = db(`SELECT
  ((now() AT TIME ZONE %s)::date - (12 + (SELECT count(*)::int * 2 FROM sales_reports)))::text,
  ((now() AT TIME ZONE %s)::date - (13 + (SELECT count(*)::int * 2 FROM sales_reports)))::text,
  ((now() AT TIME ZONE %s)::date - 1)::text`, [zone, zone, zone]);
const period = await api(`${integration}/reports/daily`, { headers: authorization });
assert.equal(period.period.day, prior);
db(`UPDATE leads SET created_at = %s::date::timestamp AT TIME ZONE %s WHERE id = %s`, [day, zone, first.lead_id]);
db(`UPDATE leads SET created_at = ((%s::date + 1)::timestamp AT TIME ZONE %s) WHERE id = %s`, [day, zone, arabic.lead_id]);
const secondAgent = await api('/agents', { method: 'POST', status: 201,
  body: { name: 'QA reporting agent', email: `qa-report-${run}@example.com` } });
db(`INSERT INTO leads (name,email,company,city,inquiry,locale,stage,category,source,agent_id,created_at)
    SELECT 'QA source '||s, %s||s||'@example.com','','','','en','contacted','other',s,%s,
      ((%s::date + 1)::timestamp AT TIME ZONE %s) - interval '1 microsecond'
    FROM unnest(ARRAY['csv','manual']) s`, [`qa-report-${run}-`, secondAgent.id, day, zone]);
for (const stage of ['contacted', 'qualified', 'won', 'lost']) {
  await api(`/leads/${first.lead_id}/stage`, { method: 'PATCH', body: { stage } });
}
db(`UPDATE activities SET created_at = (%s::date::timestamp AT TIME ZONE %s) + interval '1 hour'
    WHERE lead_id = %s AND kind = 'stage'`, [day, zone, first.lead_id]);

const report = await api(`${integration}/reports/daily?day=${day}`, { headers: authorization });
assert(report.sources.every(({ count }) => count > 0));
assert(report.agents.filter(({ id }) => id !== null).length >= 2);
const { start, end } = report.period;
assert.deepEqual(db('SELECT %s::timestamptz = %s::date::timestamp AT TIME ZONE %s, %s::timestamptz = (%s::date + 1)::timestamp AT TIME ZONE %s',
  [start, day, zone, end, day, zone]), [[true, true]]);
for (const [stage, count] of Object.entries(report.activity)) {
  const [[expected]] = stage === 'new'
    ? db('SELECT count(*) FROM leads WHERE created_at >= %s AND created_at < %s', [start, end])
    : db("SELECT count(DISTINCT lead_id) FROM activities WHERE kind = 'stage' AND stage = %s AND created_at >= %s AND created_at < %s", [stage, start, end]);
  assert.equal(count, expected);
}
const [[open, unassignedCount, overdue]] = db(`SELECT
  count(*) FILTER (WHERE stage NOT IN ('won','lost')),
  count(*) FILTER (WHERE stage NOT IN ('won','lost') AND agent_id IS NULL),
  count(*) FILTER (WHERE stage = 'new' AND created_at <= %s::timestamptz - interval '24 hours') FROM leads`,
[report.pipeline.as_of]);
assert.deepEqual(report.pipeline, { as_of: report.pipeline.as_of, open, unassigned: unassignedCount, overdue });
const [[total, wonCount, rate]] = db(`SELECT count(*), count(*) FILTER (WHERE stage = 'won'),
  round(100.0 * count(*) FILTER (WHERE stage = 'won') / nullif(count(*), 0), 1) FROM leads`);
assert.deepEqual(report.cumulative, { total, won: wonCount, conversion_rate: rate === null ? null : Number(rate) });
for (const { key, count } of report.sources) {
  assert.deepEqual(db('SELECT count(*) FROM leads WHERE source = %s AND created_at >= %s AND created_at < %s', [key, start, end]), [[count]]);
}
assert.deepEqual(db(`SELECT l.agent_id, a.name, count(*) FROM leads l LEFT JOIN agents a ON a.id = l.agent_id
  WHERE l.created_at >= %s AND l.created_at < %s GROUP BY l.agent_id, a.name ORDER BY l.agent_id NULLS LAST`, [start, end]),
report.agents.map(({ id, name, count }) => [id, name, count]));

const reportSubject = `Daily sales intelligence · ${day}`;
const publishedReportRuns = () => JSON.parse(compose('exec', '-T', 'n8n', 'node', '-e', `
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync('/home/node/.n8n/database.sqlite', { readOnly: true });
  const result = db.prepare("SELECT id, status FROM execution_entity WHERE workflowId = ? AND mode = ? ORDER BY id")
    .all('LFDailyReportV1', 'integrated');
  console.log(JSON.stringify(result));
  db.close();
`));
const beforePreview = publishedReportRuns().at(-1)?.id ?? 0;
const previewOutboxCount = db('SELECT count(*) FROM sales_reports');
assert.deepEqual(await hook('control/report', { day, preview: true }, 200, true), { message: 'Workflow was started' });
await poll('completed published report preview', () => publishedReportRuns()
  .some(({ id, status }) => id > beforePreview && status === 'success'));
assert.deepEqual(db('SELECT count(*) FROM sales_reports'), previewOutboxCount);
assert.equal((await mail(reportSubject)).length, 0);
console.log('PASS published report preview completed without outbox or email');

await Promise.all([hook('control/report', { day }, 200, true), hook('control/report', { day }, 200, true)]);
const en = await poll('English sales report', async () => (await mail(reportSubject))[0]);
const englishReport = await request(mailpit, `/api/v1/message/${en.ID}`);
assert.match(englishReport.HTML, /lang="en" dir="ltr"/);
assert.match(englishReport.HTML, /Cumulative performance/);
const cells = [...englishReport.HTML.matchAll(/<tr><th[^>]*><bdi>(.*?)<\/bdi><\/th><td[^>]*><bdi>(.*?)<\/bdi><\/td><\/tr>/g)]
  .map(([, label, value]) => [label, value]);
const sourceNames = { manual: 'Web form', csv: 'CSV import', webhook: 'Webhook' };
const actualRows = [
  ['New', report.activity.new], ['Contacted', report.activity.contacted], ['Qualified', report.activity.qualified],
  ['Won', report.activity.won], ['Lost', report.activity.lost], ['Open', open], ['Unassigned', unassignedCount],
  ['Overdue leads', overdue], ['All leads', total], ['Won', wonCount],
  ['Conversion rate', report.cumulative.conversion_rate === null ? '—' : `${report.cumulative.conversion_rate.toFixed(1)}%`],
  ...report.agents.map(({ name, count }) => [name ?? 'Unassigned', count]),
  ...report.sources.map(({ key, count }) => [sourceNames[key], count]),
];
const htmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' };
assert.deepEqual(cells, actualRows.map(([name, value]) => [name.replace(/[&<>"']/g, (c) => htmlEntities[c]), String(value)]));
assert.deepEqual(db('SELECT metrics FROM sales_reports WHERE local_day = %s', [day]).map(([metrics]) => ({
  ...metrics, pipeline: { ...metrics.pipeline, as_of: report.pipeline.as_of },
})), [report]);
assert.equal((await mail(reportSubject)).length, 1);
// Select a genuinely empty historical date independently of the seeded dataset.
const [[emptyDay]] = db(`SELECT max(d)::date::text FROM generate_series(%s::date - interval '100 days', %s::date - interval '90 days', '1 day') d
  WHERE NOT EXISTS (SELECT FROM leads WHERE (created_at AT TIME ZONE %s)::date = d::date)
  AND NOT EXISTS (SELECT FROM activities WHERE (created_at AT TIME ZONE %s)::date = d::date)
  AND NOT EXISTS (SELECT FROM sales_reports WHERE local_day = d::date)`, [empty, empty, zone, zone]);
assert(emptyDay);
await hook('control/report', { day: emptyDay, language: 'ar' }, 200, true);
const ar = await poll('Arabic sales report', async () => (await mail(`التقرير اليومي للمبيعات · ${emptyDay}`))[0]);
const arabicReport = await request(mailpit, `/api/v1/message/${ar.ID}`);
assert.match(arabicReport.HTML, /lang="ar" dir="rtl"/);
assert.match(arabicReport.HTML, /لا يوجد عملاء محتملون/);
assert.deepEqual(db("SELECT metrics->'activity' FROM sales_reports WHERE local_day = %s", [emptyDay]),
  [[{ new: 0, contacted: 0, qualified: 0, won: 0, lost: 0 }]]);
console.log(`PASS independent sales metrics, timezone boundary, concurrent report deduplication, English and empty Arabic email (${day}, ${emptyDay})`);
