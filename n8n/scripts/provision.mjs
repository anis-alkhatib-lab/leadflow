import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';

const directory = mkdtempSync(join(tmpdir(), 'leadflow-n8n-'));
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const catalog = read(new URL('./catalog.json', import.meta.url));
const predecessors = read(new URL('./predecessors.json', import.meta.url));
const backend = process.env.LEADFLOW_API_ORIGIN ?? 'http://api:8000';
const retiredReminder = { role: 'followup', id: 'LFFollowupV1', name: 'Automated Lead Follow-up and Escalation' };
const base = 'n8n-nodes-base.';
const bindings = {
  api: { id: 'LFBackendCredV1', name: 'LeadFlow integration API', type: 'httpHeaderAuth' },
  intake: { id: 'LFIntakeCredV1', name: 'LeadFlow intake webhook', type: 'httpHeaderAuth' },
  operator: { id: 'LFControlCredV1', name: 'LeadFlow operator webhooks', type: 'httpHeaderAuth' },
  mail: { id: 'LFMailpitCredV1', name: 'LeadFlow Mailpit SMTP', type: 'smtp' },
};

function cli(args) {
  const cliPath = process.env.N8N_CLI_PATH;
  const output = spawnSync(cliPath ? process.execPath : 'n8n', cliPath ? [cliPath, ...args] : args,
    { encoding: 'utf8', windowsHide: true });
  if (output.status !== 0) {
    throw new Error(`n8n ${args[0]} failed\n${output.stderr || output.stdout || output.error?.message}`);
  }
}

function importInto(kind, project, records) {
  const path = join(directory, `${kind}-import.json`);
  writeFileSync(path, JSON.stringify(records), { mode: 0o600 });
  cli([`import:${kind}`, `--input=${path}`, `--projectId=${project}`]);
}

function existing(records, target) {
  const record = records.find(({ id }) => id === target.id);
  if ((record && record.name !== target.name) || records.some(({ id, name }) => id !== target.id && name === target.name)) {
    throw new Error(`Conflicting ID or name for ${target.name}. Resolve its mapping in the editor before running setup.`);
  }
  return record;
}

function credentials() {
  const tokens = JSON.parse(readFileSync(0, 'utf8') || 'null');
  if (!Array.isArray(tokens) || tokens.length !== 3 || tokens.some((value) => typeof value !== 'string' || value.length < 24)
    || new Set(tokens).size !== tokens.length) {
    throw new Error('Populate three distinct automation tokens with manage.mjs init before setup.');
  }
  return {
    api: { name: 'Authorization', value: `Bearer ${tokens[0]}` },
    intake: { name: 'X-LeadFlow-Key', value: tokens[1] },
    operator: { name: 'X-LeadFlow-Key', value: tokens[2] },
    mail: { host: process.env.LEADFLOW_SMTP_HOST ?? 'mailpit', port: 1025, secure: false, disableStartTls: true },
  };
}

function loadTemplates() {
  const templates = Object.entries(catalog).map(([role, entry]) => {
    const template = read(new URL(`../workflows/${role}.json`, import.meta.url));
    if (template.id !== entry.id) throw new Error(`Invalid stable workflow ID for role ${role}.`);
    return { role, ...entry, template };
  });
  const ordered = [];
  const remaining = new Set(templates);
  while (remaining.size) {
    const ready = [...remaining].find(({ after }) => after.every((role) => ordered.some((entry) => entry.role === role)));
    if (!ready) throw new Error('Invalid managed workflow publication dependencies.');
    ordered.push(ready);
    remaining.delete(ready);
  }
  if (process.argv.includes('--bundle')) {
    const bundle = read(new URL('../exports/leadflow.json', import.meta.url));
    if (!Array.isArray(bundle) || bundle.length !== ordered.length) {
      throw new Error('The sanitized bundle does not match the LeadFlow workflow catalog.');
    }
    for (const entry of ordered) {
      const bundled = existing(bundle, entry.template);
      if (!bundled || !sameGraph(bundled, entry.template)) {
        throw new Error('The sanitized bundle does not match the LeadFlow workflow catalog.');
      }
      entry.template = withLayout(entry.template, bundled);
    }
  }
  return ordered;
}

function credentialRole(entry, node) {
  if (node.type === base + 'httpRequest') return 'api';
  if (node.type === base + 'webhook') return entry.webhookCredential;
  if (node.type === base + 'emailSend') return 'mail';
}

function bind(entry) {
  const target = structuredClone(entry.template);
  if (entry.after.includes('errors')) target.settings.errorWorkflow = catalog.errors.id;
  for (const node of target.nodes) {
    const role = credentialRole(entry, node);
    if (role) {
      const { id, name, type } = bindings[role];
      node.credentials = { [type]: { id, name } };
    }
    if (node.type === base + 'httpRequest') node.parameters.url = node.parameters.url.replace('http://api:8000', backend);
  }
  return target;
}

// Read only graph and access metadata from the SQLite volume used by the pinned Compose image.
// The CLI remains responsible for all writes, sharing, history and publication.
function inspect() {
  if (process.env.DB_TYPE && process.env.DB_TYPE !== 'sqlite') {
    throw new Error('Workflow reconciliation requires the companion Compose SQLite store.');
  }
  const folder = join(process.env.N8N_USER_FOLDER ?? homedir(), '.n8n');
  const db = new DatabaseSync(resolve(folder, process.env.DB_SQLITE_DATABASE ?? 'database.sqlite'), { readOnly: true });
  try {
    // Read graph and access metadata from one snapshot while the editor is running.
    db.prepare('BEGIN').run();
    const rows = (sql) => db.prepare(sql).all();
    const workflows = rows(`SELECT id, name, active, activeVersionId, isArchived, versionId,
      nodes, connections, settings, nodeGroups FROM workflow_entity`).map(parseGraph);
    const published = rows(`SELECT h.workflowId AS id, h.versionId, h.nodes, h.connections, h.nodeGroups, h.settings
      FROM workflow_entity w JOIN workflow_history h ON h.workflowId = w.id AND h.versionId = w.activeVersionId`)
      .map(parseGraph);
    return {
      workflows, published,
      credentials: rows('SELECT id, name, type, usageScope FROM credentials_entity'),
      workflowAccess: rows('SELECT workflowId, projectId, role FROM shared_workflow'),
      credentialAccess: rows('SELECT credentialsId, projectId, role FROM shared_credentials'),
      defaultProject: rows(`SELECT r.projectId FROM project_relation r JOIN user u ON u.id = r.userId
        WHERE u.roleSlug = 'global:owner' AND r.role = 'project:personalOwner'`)[0]?.projectId,
    };
  } finally {
    db.close();
  }
}

function parseGraph(row) {
  return { ...row, nodes: JSON.parse(row.nodes), connections: JSON.parse(row.connections),
    settings: JSON.parse(row.settings), nodeGroups: JSON.parse(row.nodeGroups) };
}

function validPosition(position) {
  return Array.isArray(position) && position.length === 2 && position.every(Number.isFinite);
}

const layoutFields = ['width', 'height', 'color'];
const compare = (left, right) => left < right ? -1 : Number(left > right);

function graph(workflow) {
  const nodes = workflow.nodes.map(({ position, ...node }) => {
    if (!validPosition(position)) throw new Error('Invalid workflow node position.');
    if (node.type !== base + 'stickyNote') return node;
    const parameters = { ...node.parameters };
    for (const field of layoutFields) delete parameters[field];
    return { ...node, parameters };
  });
  nodes.sort((left, right) => compare(left.id, right.id));
  return { nodes, connections: workflow.connections, settings: workflow.settings,
    nodeGroups: workflow.nodeGroups?.length ? workflow.nodeGroups : [] };
}

const sameGraph = (left, right) => isDeepStrictEqual(graph(left), graph(right));

function sortedObject(_, value) {
  if (!value || Array.isArray(value) || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => compare(left, right)));
}

function fingerprint(entry, workflow) {
  const normalized = structuredClone(workflow);
  for (const node of normalized.nodes) {
    if (node.type === base + 'httpRequest') {
      node.parameters.url = node.parameters.url?.replace(`'${backend}/integrations/n8n`, "'http://api:8000/integrations/n8n");
    }
    if (entry.role === 'followup' && node.type === base + 'scheduleTrigger') {
      const interval = node.parameters.rule?.interval?.[0];
      if (typeof interval?.expression === 'string') interval.expression = '*/15 * * * *';
    }
  }
  return createHash('sha256').update(JSON.stringify(graph(normalized), sortedObject)).digest('hex');
}

function withLayout(target, draft) {
  return { ...target, nodes: target.nodes.map((node) => {
    const current = draft?.nodes.find(({ id }) => id === node.id);
    if (!current) return node;
    const positioned = { ...node, position: current.position };
    if (node.type === base + 'stickyNote' && current.type === node.type) {
      const parameters = { ...node.parameters };
      for (const field of layoutFields) {
        if (Number.isFinite(current.parameters[field])) parameters[field] = current.parameters[field];
      }
      positioned.parameters = parameters;
    }
    return positioned;
  }) };
}

function activeGraph(draft, state) {
  if (!draft.activeVersionId && !draft.active) return undefined;
  const active = state.published.find(({ id }) => id === draft.id);
  if (!active || active.versionId !== draft.activeVersionId) {
    throw new Error(`Cannot find the published graph for ${draft.name}.`);
  }
  const { engineType, ...settings } = active.settings ?? {};
  if (engineType && engineType !== 'v1') throw new Error(`Unrecognized execution engine for ${draft.name}.`);
  return { ...active, settings: { ...draft.settings, ...settings } };
}

function assertKnownGraph(entry, workflow, version) {
  if (['followup', 'report'].includes(entry.role) && workflow.nodes.some((node) => node.type === base + 'webhook'
    && node.parameters.path?.startsWith('leadflow/control/'))) {
    throw new Error('Legacy control webhooks are still installed. See the migration instructions in n8n/README.md.');
  }
  if ((!entry.target.nodes || !sameGraph(workflow, entry.target)) && !predecessors[entry.role]?.includes(fingerprint(entry, workflow))) {
    throw new Error(`Unrecognized structural changes in the ${version} of ${entry.target.name}.`);
  }
}

function preflight(entries, state) {
  const retiredDraft = existing(state.workflows, retiredReminder);
  const retiredActive = retiredDraft && activeGraph(retiredDraft, state);
  if (retiredActive) {
    const retired = { ...retiredReminder, target: retiredReminder };
    assertKnownGraph(retired, retiredDraft, 'draft');
    assertKnownGraph(retired, retiredActive, 'publication');
  }
  const planned = entries.map((entry) => {
    const draft = existing(state.workflows, entry.template);
    const target = bind(entry);
    const row = { ...entry, draft, target };
    if (draft) {
      if (draft.isArchived) throw new Error(`Managed workflow ${draft.name} is archived.`);
      assertKnownGraph(row, draft, 'draft');
      row.active = activeGraph(draft, state);
      if (row.active) assertKnownGraph(row, row.active, 'publication');
      const owners = state.workflowAccess.filter(({ workflowId, role }) => workflowId === draft.id && role === 'workflow:owner');
      if (owners.length !== 1) throw new Error(`Expected one owning project for ${draft.name}.`);
      row.project = owners[0].projectId;
    }
    return row;
  });

  // Same-owner sub-workflow access is required by the managed control workflow.
  for (const row of planned.filter(({ calls }) => calls?.length)) {
    const group = [row, ...row.calls.map((role) => planned.find((entry) => entry.role === role))];
    const owners = new Set(group.map(({ project }) => project).filter(Boolean));
    if (owners.size > 1) throw new Error(`Project access mismatch for ${row.target.name} and its called workflows.`);
    const project = owners.values().next().value ?? state.defaultProject;
    for (const entry of group) entry.project = project;
  }

  const managedRoutes = new Map();
  const routes = ({ nodes }) => nodes.filter(({ type }) => type === base + 'webhook')
    .map(({ parameters }) => `${parameters.httpMethod ?? 'GET'} ${parameters.path}`);
  for (const row of planned) {
    row.project ??= state.defaultProject;
    if (!row.project) throw new Error('Create the n8n owner in the editor before running setup.');
    for (const route of routes(row.target)) {
      if (managedRoutes.has(route)) throw new Error(`Conflicting managed webhook route ${route}.`);
      managedRoutes.set(route, row.id);
    }
  }
  for (const version of state.published) {
    for (const route of routes(version)) {
      if (managedRoutes.has(route) && managedRoutes.get(route) !== version.id) {
        throw new Error(`Conflicting published webhook route ${route}.`);
      }
    }
  }

  const missing = [];
  for (const [role, binding] of Object.entries(bindings)) {
    const stored = existing(state.credentials, binding);
    const projects = new Set(planned.filter((entry) => entry.target.nodes.some((node) => credentialRole(entry, node) === role))
      .map(({ project }) => project));
    if (stored) {
      if (stored.type !== binding.type) throw new Error(`Credential type conflict for ${binding.name}.`);
      for (const project of projects) {
        if (stored.usageScope !== 'project' || !state.credentialAccess.some(({ credentialsId, projectId, role }) =>
          credentialsId === binding.id && projectId === project && ['credential:owner', 'credential:user'].includes(role))) {
          throw new Error(`Project access missing for ${binding.name}.`);
        }
      }
    } else if (projects.size) {
      if (projects.size !== 1) throw new Error(`Cannot provision ${binding.name} across multiple projects.`);
      missing.push({ role, binding, project: projects.values().next().value });
    }
  }
  return { planned, missing, retiredActive };
}

function verifyDrafts(entries) {
  const { planned, missing, retiredActive } = preflight(entries, inspect());
  if (retiredActive || missing.length || planned.some(({ draft, target }) => !draft || !sameGraph(draft, target))) {
    throw new Error('Managed drafts or credentials are incomplete. Run setup to reconcile them.');
  }
  return planned;
}

function reconcile(entries, command) {
  if (command !== 'publish') {
    const { planned, missing, retiredActive } = preflight(entries, inspect());
    const data = credentials();
    if (retiredActive) {
      cli(['unpublish:workflow', `--id=${retiredReminder.id}`]);
      const state = inspect();
      if (activeGraph(existing(state.workflows, retiredReminder), state)) {
        throw new Error(`${retiredReminder.name} is still published.`);
      }
      console.log(`Unpublished ${retiredReminder.name} and retained its history`);
    }
    for (const project of new Set(missing.map((entry) => entry.project))) {
      importInto('credentials', project, missing.filter((entry) => entry.project === project)
        .map(({ role, binding }) => ({ ...binding, data: data[role] })));
    }
    const updates = planned.filter(({ draft, target }) => !draft || !sameGraph(draft, target));
    for (const project of new Set(updates.map((entry) => entry.project))) {
      const records = updates.filter((entry) => entry.project === project)
        .map(({ target, draft }) => withLayout(target, draft));
      importInto('workflow', project, records);
      for (const { name } of records) console.log(`Imported ${name}`);
    }
    console.log(`Imported ${missing.length} credentials and ${updates.length} workflows.`);
  }
  let planned = verifyDrafts(entries);
  if (command === 'import') return;
  let published = 0;
  for (const { id } of entries) {
    const { target, active } = planned.find((entry) => entry.id === id);
    if (active && sameGraph(active, target)) continue;
    cli(['publish:workflow', `--id=${id}`]);
    planned = verifyDrafts(entries);
    const publication = planned.find((entry) => entry.id === id).active;
    if (!publication || !sameGraph(publication, target)) throw new Error(`${target.name} did not publish the expected graph.`);
    console.log(`Published ${target.name}`);
    published++;
  }
  console.log(`PUBLISHED=${published}`);
}

try {
  const command = process.argv[2];
  const entries = loadTemplates();
  if (['setup', 'import', 'publish'].includes(command)) reconcile(entries, command);
  else if (command === 'preflight') {
    preflight(entries, inspect());
    console.log('Managed workflow and credential preflight passed.');
  } else if (command === 'export') {
    const planned = verifyDrafts(entries);
    console.log(JSON.stringify(planned.map(({ template, draft }) => withLayout(template, draft)), null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  // This directory is exclusively created by this invocation and contains a brief plaintext import.
  rmSync(directory, { recursive: true, force: true });
}
