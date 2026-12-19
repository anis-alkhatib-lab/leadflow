import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const directory = mkdtempSync(join(tmpdir(), 'leadflow-n8n-'));
const files = ['errors', 'intake', 'followup', 'report', 'control'];
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const catalog = files.map((name) => read(new URL(`../workflows/${name}.json`, import.meta.url)));
const backend = process.env.LEADFLOW_API_ORIGIN ?? 'http://api:8000';
const cron = process.env.LEADFLOW_REMINDER_CRON ?? '*/15 * * * *';

function cli(args, allowEmpty = false) {
  const cliPath = process.env.N8N_CLI_PATH;
  const output = spawnSync(cliPath ? process.execPath : 'n8n', cliPath ? [cliPath, ...args] : args,
    { encoding: 'utf8', windowsHide: true });
  if (output.status !== 0 && !(allowEmpty && /No (workflows|credentials) found/i.test(output.stdout + output.stderr))) {
    throw new Error(`n8n ${args[0]} failed\n${output.stderr || output.stdout || output.error?.message}`);
  }
  return output.stdout;
}

function list(kind) {
  const path = join(directory, `${kind}.json`);
  cli([`export:${kind}`, '--all', `--output=${path}`], true);
  return existsSync(path) ? read(path) : [];
}

function existing(records, target) {
  const record = records.find(({ id }) => id === target.id);
  if ((record && record.name !== target.name) || records.some(({ id, name }) => id !== target.id && name === target.name)) {
    throw new Error(`Conflicting ID or name for ${target.name}. Resolve its mapping in the editor before running setup.`);
  }
  return record;
}

function header(id, name, token, bearer = false) {
  return { id, name, type: 'httpHeaderAuth', data: {
    name: bearer ? 'Authorization' : 'X-LeadFlow-Key', value: bearer ? `Bearer ${token}` : token,
  } };
}

function credentials() {
  const tokens = JSON.parse(readFileSync(0, 'utf8') || 'null');
  if (!Array.isArray(tokens) || tokens.length !== 3 || tokens.some((value) => typeof value !== 'string' || value.length < 24)
    || new Set(tokens).size !== tokens.length) {
    throw new Error('Populate three distinct automation tokens with manage.mjs init before setup.');
  }
  return [
    header('LFBackendCredV1', 'LeadFlow integration API', tokens[0], true),
    header('LFIntakeCredV1', 'LeadFlow intake webhook', tokens[1]),
    header('LFControlCredV1', 'LeadFlow operator webhooks', tokens[2]),
    { id: 'LFMailpitCredV1', name: 'LeadFlow Mailpit SMTP', type: 'smtp', data: {
      host: process.env.LEADFLOW_SMTP_HOST ?? 'mailpit', port: 1025, secure: false, disableStartTls: true,
    } },
  ];
}

function importNew() {
  const templates = process.argv.includes('--bundle') ? read(new URL('../exports/leadflow.json', import.meta.url)) : catalog;
  if (!Array.isArray(templates) || templates.length !== catalog.length || catalog.some((template, index) => {
    const exported = templates[index];
    if (!Array.isArray(exported?.nodes) || exported.nodes.length !== template.nodes.length) return true;
    const nodes = template.nodes.map((node, at) => ({ ...node, position: exported.nodes[at].position }));
    return !nodes.every(({ position }) => Array.isArray(position) && position.length === 2 && position.every(Number.isFinite))
      || !isDeepStrictEqual(exported, { ...template, nodes });
  })) throw new Error('The sanitized bundle does not match the LeadFlow workflow catalog.');
  const workflows = list('workflow');
  if (workflows.some(({ id, nodes }) => ['LFFollowupV1', 'LFDailyReportV1'].includes(id)
    && nodes.some((node) => node.type === 'n8n-nodes-base.webhook' && node.parameters.path?.startsWith('leadflow/control/')))) {
    throw new Error('Legacy control webhooks are still installed. See the migration instructions in n8n/README.md.');
  }
  const storedCredentials = list('credentials');
  const [api, intake, control, mail] = credentials();
  for (const target of [api, intake, control, mail]) {
    const stored = existing(storedCredentials, target);
    if (stored && stored.type !== target.type) throw new Error(`Credential type conflict for ${target.name}`);
  }
  for (const target of catalog) existing(workflows, target);
  const missing = [api, intake, control, mail].filter((target) => !existing(storedCredentials, target));
  if (missing.length) {
    const path = join(directory, 'credential-import.json');
    writeFileSync(path, JSON.stringify(missing), { mode: 0o600 });
    cli(['import:credentials', `--input=${path}`]);
  }
  const missingWorkflows = [];
  for (const [index, template] of templates.entries()) {
    if (existing(workflows, template)) continue;
    const workflow = structuredClone(template);
    if (index > 0) workflow.settings.errorWorkflow = catalog[0].id;
    for (const node of workflow.nodes) {
      let credential;
      if (node.type === 'n8n-nodes-base.httpRequest') {
        credential = api;
        node.parameters.url = node.parameters.url.replace('http://api:8000', backend);
      }
      if (node.type === 'n8n-nodes-base.webhook') credential = index === 1 ? intake : control;
      if (node.type === 'n8n-nodes-base.emailSend') credential = mail;
      if (credential) node.credentials = { [credential.type]: { id: credential.id, name: credential.name } };
      if (index === 2 && node.type === 'n8n-nodes-base.scheduleTrigger') {
        node.parameters.rule.interval[0].expression = cron;
      }
    }
    missingWorkflows.push(workflow);
  }
  if (missingWorkflows.length) {
    const path = join(directory, 'workflow-import.json');
    writeFileSync(path, JSON.stringify(missingWorkflows));
    cli(['import:workflow', `--input=${path}`]);
    for (const workflow of missingWorkflows) console.log(`Imported ${workflow.name}`);
  }
  console.log(`Provisioned ${missing.length} new credentials. Existing workflows and credentials were preserved.`);
  return [...workflows, ...missingWorkflows];
}

function publish(workflows = list('workflow')) {
  let published = 0;
  for (const template of catalog) {
    const stored = existing(workflows, template);
    if (!stored) throw new Error(`Import ${template.name} before publishing.`);
    if (stored.active || stored.activeVersionId) continue;
    cli(['publish:workflow', `--id=${template.id}`]);
    console.log(`Published ${template.name}`);
    published++;
  }
  if (published) {
    const updated = list('workflow');
    for (const template of catalog) {
      const state = existing(updated, template);
      if (!state?.active && !state?.activeVersionId) throw new Error(`${template.name} did not publish.`);
    }
  }
  console.log(`PUBLISHED=${published}`);
}

function sanitizedExport() {
  const records = list('workflow');
  const bundle = catalog.map((template) => {
    const stored = existing(records, template);
    if (!stored) throw new Error(`Missing ${template.name}`);
    if (stored.nodes.length !== template.nodes.length || !isDeepStrictEqual(stored.connections, template.connections)) {
      throw new Error(`Review custom wiring in ${template.name} before exporting.`);
    }
    const nodes = template.nodes.map((reference) => {
      const current = stored.nodes.find(({ id }) => id === reference.id);
      if (!current || current.type !== reference.type || current.typeVersion !== reference.typeVersion || current.name !== reference.name) {
        throw new Error(`Review edited nodes in ${template.name} before exporting.`);
      }
      const parameters = structuredClone(current.parameters);
      if (reference.type === 'n8n-nodes-base.httpRequest') parameters.url = reference.parameters.url;
      if (reference.type === 'n8n-nodes-base.scheduleTrigger') parameters.rule = reference.parameters.rule;
      if (!isDeepStrictEqual(parameters, reference.parameters)) {
        throw new Error(`Review edited parameters in ${current.name} before exporting.`);
      }
      return { ...reference, position: current.position };
    });
    return { ...template, nodes };
  });
  console.log(JSON.stringify(bundle, null, 2));
}

try {
  const command = process.argv[2];
  if (command === 'setup') publish(importNew());
  if (command === 'import') importNew();
  if (command === 'publish') publish();
  if (command === 'export') sanitizedExport();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  // This directory is exclusively created by this invocation and contains a brief plaintext import.
  rmSync(directory, { recursive: true, force: true });
}
