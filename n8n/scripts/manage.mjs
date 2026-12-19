import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

process.chdir(fileURLToPath(new URL('../../', import.meta.url)));
const local = '.automation.env';
const [action, ...args] = process.argv.slice(2);
const project = process.env.LEADFLOW_COMPOSE_PROJECT;
const isolatedProject = ['leadflow-automation-demo', 'leadflow-automation-qa-final', 'leadflow-automation-ci'].includes(project);
const prefix = ['compose', ...(project ? ['-p', project] : []), '-f', 'docker-compose.yml'];
const automation = [...prefix, '-f', 'n8n/compose.yml', '--profile', 'automation',
  ...(existsSync('.env') ? ['--env-file', '.env'] : []), '--env-file', local];
const readSettings = () => ({ ...parseEnv(readFileSync(local, 'utf8')), ...process.env });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const editor = (settings) => `http://localhost:${settings.N8N_HOST_PORT ?? '5678'}`;

function run(command, parameters, capture = false, input) {
  const result = spawnSync(command, parameters, { encoding: 'utf8', windowsHide: true,
    stdio: capture ? [input ? 'pipe' : 'ignore', 'pipe', 'inherit'] : 'inherit', input });
  if (result.status !== 0) throw new Error(result.error?.message ?? `${command} exited with code ${result.status}`);
  return result.stdout;
}

async function post(settings, path, body, key, timeout = 20_000) {
  return fetch(`${editor(settings)}/webhook/leadflow/${path}`, {
    method: 'POST', headers: { 'X-LeadFlow-Key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
  });
}

async function waitForEditor(settings) {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch(`${editor(settings)}/healthz/readiness`, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return;
    } catch { /* The editor may still be starting. */ }
    await sleep(1000);
  }
  throw new Error('n8n did not become ready. Check the automation-profile container logs.');
}

async function verifyWebhook(settings) {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await post(settings, 'intake', {
        event_id: 'leadflow-setup-validation', name: 'LeadFlow setup check', email: 'invalid-email',
      }, settings.AUTOMATION_HOOK_TOKEN, 5000);
      if (response.status === 422) {
        const result = await response.json();
        if (result.outcome === 'invalid' && result.detail?.some?.(({ code }) => code === 'invalid_email')) {
          console.log('The published intake webhook authenticated to LeadFlow and reached contact validation.');
          return;
        }
      }
      if ([403, 502].includes(response.status)) break;
    } catch { /* Wait for the process to finish starting. */ }
    await sleep(1000);
  }
  throw new Error('The production webhook did not reach LeadFlow validation. Check publication, both intake credentials, and API connectivity.');
}

async function main() {
  if (action === 'init') {
    if (existsSync(local)) return console.log(`${local} already exists. Its encryption key was preserved.`);
    const example = readFileSync('.env.example', 'utf8');
    const settings = example.slice(example.indexOf('N8N_ENCRYPTION_KEY='));
    const populated = settings.replace(/^(N8N_ENCRYPTION_KEY|AUTOMATION_(?:TOKEN|HOOK_TOKEN|CONTROL_TOKEN))=$/gm,
      (_, name) => `${name}=${randomBytes(32).toString('hex')}`);
    writeFileSync(local, populated, { flag: 'wx', mode: 0o600 });
    return console.log(`Created ${local} with generated local credentials.`);
  }
  if (action === 'normal') {
    run('docker', [...prefix, '--profile', 'automation', 'stop', 'n8n']);
    run('docker', [...prefix, 'up', '--build', '-d']);
    return;
  }
  if (!existsSync(local)) throw new Error(`Run node n8n/scripts/manage.mjs init to generate ${local}.`);
  const settings = readSettings();
  if (action === 'start') {
    if (!settings.N8N_ENCRYPTION_KEY || !settings.AUTOMATION_TOKEN) throw new Error('Configure local automation credentials first.');
    run('docker', [...automation, 'config', '--quiet']);
    run('docker', [...automation, 'up', '--build', '-d']);
    await waitForEditor(settings);
    console.log(`n8n is ready at ${editor(settings)}.`);
    return;
  }
  if (['setup', 'import', 'publish', 'export'].includes(action)) {
    const tokens = ['setup', 'import'].includes(action) ? JSON.stringify([
      settings.AUTOMATION_TOKEN, settings.AUTOMATION_HOOK_TOKEN, settings.AUTOMATION_CONTROL_TOKEN,
    ]) : undefined;
    const script = ['/opt/leadflow-n8n/scripts/provision.mjs', action, ...(args.includes('--bundle') ? ['--bundle'] : [])];
    if (action === 'export') {
      const output = run('docker', [...automation, 'exec', '-T', 'n8n', 'node', ...script], true);
      mkdirSync('n8n/exports', { recursive: true });
      writeFileSync('n8n/exports/leadflow.json', `${JSON.stringify(JSON.parse(output), null, 2)}\n`);
      return console.log('Wrote n8n/exports/leadflow.json');
    }
    run('docker', [...automation, 'stop', 'n8n']);
    try {
      const output = run('docker', [...automation, 'run', '--rm', '--no-deps', '-T', '--entrypoint', 'node', 'n8n', ...script], true, tokens);
      process.stdout.write(output);
    } finally {
      run('docker', [...automation, 'up', '--no-deps', '-d', 'n8n']);
    }
    await waitForEditor(settings);
    if (action !== 'import') await verifyWebhook(settings);
    return;
  }
  if (action === 'test') {
    if (!isolatedProject) throw new Error('Run live tests against an isolated LeadFlow automation demonstration project.');
    run(process.execPath, ['n8n/tests/live.mjs']);
    if (args.includes('--infrastructure')) run(process.execPath, ['n8n/tests/infrastructure.mjs']);
    return;
  }
  if (action === 'reset-demo') {
    if (!isolatedProject) throw new Error('Reset is available only in an isolated LeadFlow automation demonstration project.');
    run('docker', [...automation, 'stop', 'n8n', 'scheduler']);
    try {
      run('docker', [...automation, 'exec', '-T', 'api', 'python', '-m', 'app.demo', 'reset', '--clear-mail']);
    } finally {
      run('docker', [...automation, 'start', 'scheduler', 'n8n']);
    }
    await waitForEditor(settings);
    return;
  }
  if (action === 'sample') {
    if (args[0] && !['ar', 'en'].includes(args[0])) throw new Error('Use en or ar.');
    const body = JSON.parse(readFileSync(`n8n/examples/intake-${args[0] ?? 'en'}.json`, 'utf8'));
    if (args.includes('--new')) {
      const id = randomUUID();
      body.event_id = `demo-${id}`;
      body.email = `${id}@example.com`;
      delete body.phone;
    }
    const response = await post(settings, 'intake', body, settings.AUTOMATION_HOOK_TOKEN);
    console.log(response.status, await response.text());
    process.exitCode = Number(!response.ok);
    return;
  }
  if (action === 'follow-up' || action === 'report') {
    const body = action === 'report' ? {
      day: args.find((argument) => /^\d{4}-\d{2}-\d{2}$/.test(argument)),
      language: args.find((argument) => ['en', 'ar'].includes(argument)), preview: args.includes('--preview'),
    } : {};
    const response = await post(settings, `control/${action}`, body, settings.AUTOMATION_CONTROL_TOKEN);
    console.log(response.status, await response.text());
    process.exitCode = Number(!response.ok);
    return;
  }
  throw new Error('Use init, start, normal, setup, import, publish, export, sample, follow-up, report, test or reset-demo.');
}

try { await main(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
