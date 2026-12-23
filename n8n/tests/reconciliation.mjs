import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';

// Run inside a disposable container using the same pinned image as Compose.
const directory = mkdtempSync(join(tmpdir(), 'leadflow-reconciliation-test-'));
const env = { ...process.env, N8N_USER_FOLDER: directory, N8N_HOST: 'localhost',
  N8N_SECURE_COOKIE: 'false', N8N_DIAGNOSTICS_ENABLED: 'false', N8N_VERSION_NOTIFICATIONS_ENABLED: 'false' };
const tokens = JSON.stringify(['api', 'hook', 'operator'].map((name) => name.padEnd(32, '0')));
const provision = fileURLToPath(new URL('../scripts/provision.mjs', import.meta.url));

function run(bin, args, input) {
  const result = spawnSync(bin, args, { env, input, encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

function succeeds(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

const n8n = (...args) => succeeds(run('n8n', args));
const provisioned = (action, command = provision) => run(process.execPath, [command, action], tokens);
const fixture = join(directory, 'fixture.json');
function workflows(...options) {
  n8n('export:workflow', '--all', ...options, `--output=${fixture}`);
  return JSON.parse(readFileSync(fixture, 'utf8'));
}

const server = spawn('n8n', ['start'], { env, stdio: 'ignore' });
const stopped = new Promise((resolve) => server.once('exit', resolve));
try {
  let ready = false;
  for (let attempt = 0; attempt < 60 && !ready; attempt++) {
    await wait(500);
    ready = await fetch('http://127.0.0.1:5678/healthz/readiness')
      .then(({ ok }) => ok, () => false);
  }
  assert(ready, 'The fixture editor did not start');
  const response = await fetch('http://127.0.0.1:5678/rest/owner/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'owner@example.com', firstName: 'Test', lastName: 'Owner', password: 'LocalTestOwner123' }),
  });
  assert(response.ok, 'The fixture owner could not be created');
} finally {
  server.kill();
  await stopped;
}

const setup = succeeds(provisioned('setup'));
assert.match(setup, /Imported 4 credentials and 4 workflows/);
assert.match(setup, /PUBLISHED=4/);
assert(setup.indexOf('Published Daily Sales Intelligence') < setup.indexOf('Published LeadFlow Operator Controls'));

const installed = workflows('--published');
assert.equal(installed.length, 4);
const byId = (id) => installed.find((workflow) => workflow.id === id);
const nodeOf = (workflow, type) => workflow.nodes.find((node) => node.type === 'n8n-nodes-base.' + type);
assert.equal(nodeOf(byId('LFIntakeV1'), 'webhook').credentials.httpHeaderAuth.id, 'LFIntakeCredV1');
assert.equal(nodeOf(byId('LFControlV1'), 'webhook').credentials.httpHeaderAuth.id, 'LFControlCredV1');
assert.equal(nodeOf(byId('LFIntakeV1'), 'httpRequest').credentials.httpHeaderAuth.id, 'LFBackendCredV1');
assert.equal(nodeOf(byId('LFErrorsV1'), 'emailSend').credentials.smtp.id, 'LFMailpitCredV1');
const report = byId('LFDailyReportV1');
const trigger = nodeOf(report, 'scheduleTrigger');
assert.equal(trigger.parameters.rule.interval[0].expression, '0 8 * * *');

const dbFile = join(directory, '.n8n', 'database.sqlite');
function readRows(sql, ...args) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try { return db.prepare(sql).all(...args); }
  finally { db.close(); }
}

function updateFixture(sql, ...args) {
  const db = new DatabaseSync(dbFile);
  try { db.prepare(sql).run(...args); }
  finally { db.close(); }
}

const credentials = () => readRows('SELECT id, data, updatedAt FROM credentials_entity ORDER BY id');
const history = () => readRows('SELECT workflowId, versionId FROM workflow_history ORDER BY versionId');
const records = () => readRows('SELECT id, versionId, activeVersionId, updatedAt FROM workflow_entity ORDER BY id');
const before = [credentials(), history(), records()];
assert.match(succeeds(provisioned('setup')), /PUBLISHED=0/);
assert.deepEqual([credentials(), history(), records()], before, 'Completed setup leaves saved state unchanged');

const altered = structuredClone(report);
nodeOf(altered, 'scheduleTrigger').parameters.rule.interval[0].expression = '0 10 * * *';
updateFixture('UPDATE workflow_entity SET nodes = ? WHERE id = ?', JSON.stringify(altered.nodes), report.id);
const draftFailure = provisioned('setup');
assert.notEqual(draftFailure.status, 0, 'Setup must reject an unknown managed draft');
assert.match(draftFailure.stderr, /structural changes in the draft/);
assert.deepEqual([credentials(), history(), records()], before);
updateFixture('UPDATE workflow_entity SET nodes = ? WHERE id = ?', JSON.stringify(report.nodes), report.id);
updateFixture('UPDATE workflow_history SET nodes = ? WHERE versionId = ?', JSON.stringify(altered.nodes), report.versionId);
const publishedFailure = provisioned('setup');
assert.notEqual(publishedFailure.status, 0, 'Setup must reject an unknown published graph despite a matching draft');
assert.match(publishedFailure.stderr, /structural changes in the publication/);
assert.deepEqual([credentials(), history(), records()], before);
updateFixture('UPDATE workflow_history SET nodes = ? WHERE versionId = ?', JSON.stringify(report.nodes), report.versionId);
const legacyNodes = [...report.nodes, nodeOf(byId('LFControlV1'), 'webhook')];
updateFixture('UPDATE workflow_entity SET nodes = ? WHERE id = ?', JSON.stringify(legacyNodes), report.id);
assert.match(provisioned('setup').stderr, /Legacy control webhooks are still installed/);
updateFixture('UPDATE workflow_entity SET nodes = ? WHERE id = ?', JSON.stringify(report.nodes), report.id);
console.log('PASS structural changes and legacy control routes rejected before mutation');

const storedControl = byId('LFControlV1');
const controlProject = readRows('SELECT projectId FROM shared_workflow WHERE workflowId = ?', storedControl.id)[0].projectId;
updateFixture('DELETE FROM shared_workflow WHERE workflowId = ?', storedControl.id);
assert.match(provisioned('setup').stderr, /owning project for LeadFlow Operator Controls/);
updateFixture("INSERT INTO shared_workflow (workflowId, projectId, role) VALUES (?, ?, 'workflow:owner')",
  storedControl.id, controlProject);
const oldIntakeName = byId('LFIntakeV1').name;
updateFixture('UPDATE workflow_entity SET name = ? WHERE id = ?', 'Unrelated inquiry workflow', 'LFIntakeV1');
assert.match(provisioned('setup').stderr, /Conflicting ID or name/);
updateFixture('UPDATE workflow_entity SET name = ? WHERE id = ?', oldIntakeName, 'LFIntakeV1');
assert.deepEqual([credentials(), history(), records()], before);
console.log('PASS managed identity and project access preflight');

const copy = join(directory, 'release');
cpSync(fileURLToPath(new URL('../scripts', import.meta.url)), join(copy, 'scripts'), { recursive: true });
cpSync(fileURLToPath(new URL('../workflows', import.meta.url)), join(copy, 'workflows'), { recursive: true });
const successor = join(copy, 'scripts', 'provision.mjs');
const reportTemplate = join(copy, 'workflows', 'report.json');
const predecessorFile = join(copy, 'scripts', 'predecessors.json');
const successorPredecessors = JSON.parse(readFileSync(predecessorFile, 'utf8'));
// The simulated successor adopts the report installed by this release.
successorPredecessors.report.push('c54c534635a0abd8c412e686746577f9f2ccef4cc5bf2ecfe565ab88ac3c383b');
writeFileSync(predecessorFile, JSON.stringify(successorPredecessors));
const desired = JSON.parse(readFileSync(reportTemplate, 'utf8'));
const note = nodeOf(desired, 'stickyNote');
note.parameters.content += '\nThe daily report uses the configured local time.';
writeFileSync(reportTemplate, JSON.stringify(desired));
const customPosition = [912, 1314];
nodeOf(report, 'stickyNote').position = customPosition;
nodeOf(report, 'stickyNote').parameters.width = 813;
writeFileSync(fixture, JSON.stringify([report, { id: 'OtherWorkflow', name: 'Unrelated workflow',
  active: false, nodes: [], connections: {}, settings: {} }]));
n8n('import:workflow', `--input=${fixture}`);
const historyBeforeUpgrade = history();
const other = records().find(({ id }) => id === 'OtherWorkflow');
const upgraded = succeeds(provisioned('import', successor));
assert.match(upgraded, /Imported 0 credentials and 1 workflows/);
assert.equal(records().find(({ id }) => id === report.id).activeVersionId, null);
const retainedVersions = new Set(history().map(({ versionId }) => versionId));
assert(historyBeforeUpgrade.every(({ versionId }) => retainedVersions.has(versionId)));

const resumed = succeeds(provisioned('setup', successor));
assert.match(resumed, /Imported 0 credentials and 0 workflows/);
assert.match(resumed, /PUBLISHED=1/);
const publication = workflows('--published').find(({ id }) => id === report.id);
assert.deepEqual(nodeOf(publication, 'stickyNote').position, customPosition);
assert.equal(nodeOf(publication, 'stickyNote').parameters.width, 813);
assert.equal(nodeOf(publication, 'stickyNote').parameters.content, note.parameters.content);
assert.equal(nodeOf(publication, 'scheduleTrigger').parameters.rule.interval[0].expression, '0 8 * * *');
assert.deepEqual(credentials(), before[0]);
assert.deepEqual(records().find(({ id }) => id === 'OtherWorkflow'), other);
console.log('PASS predecessor upgrade, preserved layout, history and credentials, publication resumed after interruption');

const predecessor = (role) => JSON.parse(readFileSync(new URL(
  `./fixtures/reminder-cutover/${role}.json`, import.meta.url), 'utf8'));
const legacyControl = predecessor('control');
const legacyReminder = predecessor('followup');
for (const workflow of [legacyControl, legacyReminder]) {
  workflow.settings.errorWorkflow = 'LFErrorsV1';
  for (const node of workflow.nodes) {
    if (node.type === 'n8n-nodes-base.webhook') {
      node.credentials = nodeOf(storedControl, 'webhook').credentials;
    } else if (node.type === 'n8n-nodes-base.httpRequest') {
      node.credentials = nodeOf(report, 'httpRequest').credentials;
    }
  }
}
nodeOf(legacyReminder, 'scheduleTrigger').parameters.rule.interval[0].expression = '*/7 * * * *';
writeFileSync(fixture, JSON.stringify([legacyControl, legacyReminder]));
n8n('import:workflow', `--input=${fixture}`, `--projectId=${controlProject}`);
n8n('publish:workflow', `--id=${legacyReminder.id}`);
n8n('publish:workflow', `--id=${legacyControl.id}`);
const reminderVersions = history().filter(({ workflowId }) => workflowId === legacyReminder.id);
assert(reminderVersions.length > 0);
const installedReminder = workflows().find(({ id }) => id === legacyReminder.id);
const installedReport = workflows('--published').find(({ id }) => id === report.id);

assert.match(succeeds(provisioned('import', successor)), /Imported 0 credentials and 1 workflows/);
assert.equal(records().find(({ id }) => id === legacyReminder.id).activeVersionId, null);
assert.equal(records().find(({ id }) => id === legacyControl.id).activeVersionId, null);
assert.match(succeeds(provisioned('setup', successor)), /PUBLISHED=1/);
const upgradedWorkflows = workflows('--published');
assert.equal(upgradedWorkflows.length, 4);
assert.deepEqual(upgradedWorkflows.find(({ id }) => id === report.id), installedReport);
const upgradedControl = upgradedWorkflows.find(({ id }) => id === legacyControl.id);
assert.deepEqual(upgradedControl.nodes.filter(({ type }) => type === 'n8n-nodes-base.webhook')
  .map(({ parameters }) => parameters.path), ['leadflow/control/report']);
assert.equal(nodeOf(upgradedControl, 'webhook').credentials.httpHeaderAuth.id, 'LFControlCredV1');
assert.deepEqual(history().filter(({ workflowId }) => workflowId === legacyReminder.id), reminderVersions);
const reminder = workflows().find(({ id }) => id === legacyReminder.id);
assert.deepEqual(reminder.nodes, installedReminder.nodes);
assert.equal(reminder.active, false);
const upgradedState = [credentials(), history(), records()];
assert.match(succeeds(provisioned('setup', successor)), /PUBLISHED=0/);
assert.deepEqual([credentials(), history(), records()], upgradedState);
console.log('PASS retired reminder history and interrupted report-only control publication');
