import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const project = process.env.LEADFLOW_COMPOSE_PROJECT;
assert(['leadflow-automation-demo', 'leadflow-automation-qa-final', 'leadflow-automation-ci'].includes(project));
const config = { ...parseEnv(readFileSync('.automation.env', 'utf8')), ...process.env };
const composeArgs = ['compose', '-p', project, '-f', 'docker-compose.yml',
  '-f', 'n8n/compose.yml', '--profile', 'automation',
  ...(existsSync('.env') ? ['--env-file', '.env'] : []), '--env-file', '.automation.env'];
const compose = (...args) => execFileSync('docker', [...composeArgs, ...args], { stdio: 'inherit' });
const manage = (action) => execFileSync(process.execPath, ['n8n/scripts/manage.mjs', action], { stdio: 'inherit' });
const api = 'http://127.0.0.1:8000';
const n8n = `http://127.0.0.1:${config.N8N_HOST_PORT ?? '5678'}`;
const inbox = 'http://127.0.0.1:8025/api/v1/messages?limit=100';
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));

async function poll(description, read) {
  for (let attempt = 0; attempt < 50; attempt++) {
    try { if (await read()) return; } catch { /* Wait for the service to recover. */ }
    await wait(600);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

const hit = (body) => fetch(`${n8n}/webhook/leadflow/intake`, {
  method: 'POST', signal: AbortSignal.timeout(15_000),
  headers: { 'X-LeadFlow-Key': config.AUTOMATION_HOOK_TOKEN, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const smoke = () => poll('registered intake webhook', async () => (await hit({})).status === 422);
const alertIds = async () => (await (await fetch(inbox)).json()).messages
  .filter(({ Subject }) => Subject === 'LeadFlow automation failure · Lead Intake and CRM Automation')
  .map(({ ID }) => ID);

manage('setup');
const installed = JSON.parse(execFileSync('docker', ['inspect', `${project}-n8n-1`], { encoding: 'utf8' }))[0];
assert(Object.values(installed.NetworkSettings.Ports).flat().filter(Boolean).every(({ HostIp }) => HostIp === '127.0.0.1'));
assert(!installed.Config.Env.some((entry) => /^LEADFLOW_(AUTOMATION_TOKEN|HOOK_TOKEN|CONTROL_TOKEN)=/.test(entry)));
assert(installed.Config.Env.includes(`GENERIC_TIMEZONE=${config.AUTOMATION_TIMEZONE ?? 'Asia/Damascus'}`));
const dns = execFileSync('docker', [...composeArgs, 'exec', '-T', 'n8n', 'node', '-e',
  "const {lookup}=require('node:dns/promises');(async()=>{await lookup('api');try{await lookup('db');}catch(e){if(e.code==='ENOTFOUND'||e.code==='EAI_AGAIN')return;throw e;}throw new Error('database resolves from n8n');})().catch(()=>process.exit(1));"], { encoding: 'utf8' });
assert.equal(dns.trim(), '');
if (config.N8N_STATUS_KEY) {
  const headers = { 'X-N8N-API-KEY': config.N8N_STATUS_KEY };
  const { data: workflows } = await (await fetch(`${n8n}/api/v1/workflows`, { headers })).json();
  assert.equal(workflows.filter(({ id }) => /^LF(?:Intake|Followup|DailyReport|Errors|Control)V1$/.test(id)).length, 5);
  assert(workflows.filter(({ id }) => /^LF(?:Intake|Followup|DailyReport|Errors|Control)V1$/.test(id)).every(({ active }) => active));
  for (const workflow of ['LFFollowupV1', 'LFDailyReportV1', 'LFControlV1']) {
    const listed = await fetch(`${n8n}/api/v1/executions?workflowId=${workflow}&limit=3`, { headers });
    assert(listed.ok);
    const { data } = await listed.json();
    if (workflow === 'LFControlV1') assert.equal(data.length, 0);
    else assert(data.length > 0);
    for (const { id } of data) {
      const details = await fetch(`${n8n}/api/v1/executions/${id}?includeData=true`, { headers });
      assert(details.ok);
      const raw = await details.text();
      assert(![config.AUTOMATION_CONTROL_TOKEN, config.AUTOMATION_TOKEN, config.AUTOMATION_HOOK_TOKEN].some((key) => raw.includes(key)),
        'An execution exposes an authentication credential');
    }
  }
  console.log('PASS published workflow inventory, credential-free execution history and network isolation');
}
for (const services of [['n8n'], ['api'], []]) {
  compose('restart', ...services);
  await poll('LeadFlow health', async () => (await fetch(`${api}/health`)).ok);
  await smoke();
}
console.log('PASS repeat setup and credential persistence after n8n, API and Compose restart');

const before = await alertIds();
const id = randomUUID();
const body = { event_id: `recovery-${id}`, name: 'Portfolio recovery inquiry', email: `${id}@example.com` };
compose('stop', 'api');
try {
  const started = Date.now();
  const blocked = await hit(body);
  assert.equal(blocked.status, 503);
  assert(Date.now() - started >= 1800, 'Expected one delayed retry');
  assert.equal((await blocked.json()).retryable, true);
  await poll('technical failure alert', async () => (await alertIds()).some((id) => !before.includes(id)));
} finally {
  compose('start', 'api');
}
await poll('LeadFlow API recovery', async () => (await fetch(`${api}/health`)).ok);
assert.equal((await hit(body)).status, 201);
const replay = await hit(body);
assert.equal(replay.status, 200);
assert.equal((await replay.json()).replayed, true);
console.log('PASS bounded retry, technical alert and idempotent recovery');

const psql = (...args) => execFileSync('docker', [...composeArgs, 'exec', '-T', 'db', 'psql', '-U', 'leadflow', '-Atc', ...args], { encoding: 'utf8' }).trim();
const lock = spawn('docker', [...composeArgs, 'exec', '-T', 'db', 'psql', '-U', 'leadflow', '-Atc',
  'BEGIN; SELECT pg_advisory_xact_lock(415021); SELECT pg_sleep(5); COMMIT;'], { stdio: 'ignore' });
const unlock = new Promise((resolve, reject) => {
  lock.once('error', reject);
  lock.once('exit', (code) => code === 0 ? resolve() : reject(new Error('Timeout fixture failed')));
});
await poll('timeout fixture owns the workspace lock', () => psql("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE wait_event='PgSleep' AND query LIKE '%415021%')") === 't');
const timedId = randomUUID();
const timedBody = { event_id: timedId, name: 'Portfolio delayed response', email: `${timedId}@example.com` };
const startedAt = Date.now();
const timed = await hit(timedBody);
await unlock;
assert.equal(timed.status, 200);
assert.equal((await timed.json()).replayed, true);
assert(Date.now() - startedAt >= 5000 && Date.now() - startedAt < 12_000);
assert.equal(psql(`SELECT count(*) FROM source_events s JOIN notifications n ON n.lead_id=s.lead_id
  WHERE s.external_id='${timedId}' AND n.kind='assignment'`), '1');
console.log('PASS actual HTTP timeout after a committed inquiry, recovery on bounded retry, one assignment');

try {
  manage('normal');
  await poll('standard LeadFlow readiness', async () => {
    const status = await (await fetch(`${api}/settings/n8n`)).json();
    return status.reminder_owner === 'leadflow' && !status.available;
  });
  assert((await fetch(`${api}/dashboard`)).ok);
  try { await fetch(`${n8n}/healthz`, { signal: AbortSignal.timeout(2000) }); assert.fail('n8n still reachable'); }
  catch (error) { assert.notEqual(error.code, 'ERR_ASSERTION'); }
  console.log('PASS standard LeadFlow with n8n stopped');
} finally {
  manage('start');
  await smoke();
}
