import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const base = 'n8n-nodes-base.';
const expression = (source) => `={{ ${source} }}`;
const temporaryFailure = '($json.statusCode ?? 503) >= 500 || [408, 429].includes($json.statusCode)';
const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));
const ids = Object.fromEntries(Object.entries(catalog).map(([role, { id }]) => [role, id]));

class Workflow {
  constructor(id, name, privateInput = false) {
    this.data = { id, name, active: false, nodes: [], connections: {}, settings: {
      executionOrder: 'v1', executionTimeout: 300,
      saveDataErrorExecution: privateInput ? 'none' : 'all',
      saveDataSuccessExecution: privateInput ? 'none' : 'all', saveManualExecutions: !privateInput,
      saveExecutionProgress: false,
    } };
  }

  node(name, type, typeVersion, x, y, parameters = {}, extra = {}) {
    const hash = createHash('sha256').update(`${this.data.id}/${name}`).digest('hex');
    const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    this.data.nodes.push({ parameters, type: base + type, typeVersion, position: [x, y], id, name, ...extra });
    return name;
  }

  edge(from, to, output = 0) {
    const entry = this.data.connections[from] ??= { main: [] };
    while (entry.main.length <= output) entry.main.push([]);
    entry.main[output].push({ node: to, type: 'main', index: 0 });
  }

  note(name, content, x, y, width, height, color) {
    this.node(name, 'stickyNote', 1, x, y, { content, width, height, color });
  }

  when(name, value, x, y) {
    return this.node(name, 'if', 2.2, x, y, { conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
      conditions: [{ id: 'a', leftValue: expression(value), rightValue: '',
        operator: { type: 'boolean', operation: 'true', singleValue: true } }],
      combinator: 'and',
    }, options: {} });
  }

  webhook(name, path, x, y, responseMode = 'responseNode') {
    const node = this.node(name, 'webhook', 2.1, x, y, {
      httpMethod: 'POST', path, authentication: 'headerAuth', responseMode, options: {},
    });
    const definition = this.data.nodes.at(-1);
    definition.webhookId = definition.id;
    return node;
  }

  respond(name, body, status, x, y) {
    return this.node(name, 'respondToWebhook', 1.4, x, y, {
      respondWith: 'json', responseBody: expression(body), options: { responseCode: status },
    });
  }

  stop(name, x, y) {
    return this.node(name, 'stopAndError', 1, x, y, { errorMessage: name });
  }

  map(name, jsCode, x, y) {
    return this.node(name, 'code', 2, x, y, { mode: 'runOnceForEachItem', jsCode });
  }

  request(name, config, x, y) {
    const { method = 'GET', path, body } = config;
    return this.node(name, 'httpRequest', 4.2, x, y, {
      method, url: expression(`'http://api:8000/integrations/n8n' + (${path})`),
      authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
      ...(body && { sendBody: true, specifyBody: 'json', jsonBody: expression(body) }),
      options: { timeout: 3500, response: { response: {
        fullResponse: true, neverError: true, responseFormat: 'json',
      } } },
    }, { onError: 'continueRegularOutput' });
  }

  requestWithRetry(input, name, config, x, y) {
    const request = this.request(name, config, x, y);
    const transient = this.when(`Retry ${config.operation}?`, temporaryFailure, x + 224, y);
    const wait = this.node(`Pause before ${config.operation} retry`, 'wait', 1.1, x + 448, y - 160,
      { amount: 2, unit: 'seconds' });
    const retry = this.request(`Retry ${config.operation} once`, config, x + 672, y - 160);
    this.edge(input, request);
    this.edge(request, transient);
    this.edge(transient, wait, 0);
    this.edge(wait, retry);
    return (destination) => {
      this.edge(transient, destination, 1);
      this.edge(retry, destination);
    };
  }
}

const intake = new Workflow(ids.intake, 'Lead Intake and CRM Automation', true);
intake.note('Intake instructions', '## 1 · Accept and normalize\nAuthenticate the source before reading the inquiry. Map partner fields to the LeadFlow contract.', -40, -210, 680, 390, 4);
intake.note('CRM instructions', '## 2 · Integrate with LeadFlow\nThe event ID is the retry key. LeadFlow validates contacts, checks duplicates, assigns owners and queues email.', 650, -290, 1090, 470, 5);
intake.note('Response instructions', '## 3 · Deliver the result\nAn assignment email can be pending at response time. Duplicate events create no extra notifications.', 1750, -315, 1150, 585, 6);
const inquiry = intake.webhook('Receive authenticated inquiry', 'leadflow/intake', 0, 0);
const normalize = intake.map('Normalize partner fields', `const input = $json.body ?? {};
const text = (value) => typeof value === 'string' ? value.trim() : '';
const name = text(input.name);
const budget = typeof input.budget === 'number' && Number.isFinite(input.budget)
  ? ('Budget: ' + input.budget + ' ' + text(input.currency).toUpperCase()).trim() : '';
const payload = {
  name, event_id: text(input.event_id), email: typeof input.email === 'string' ? text(input.email) : input.email ?? null,
  phone: typeof input.phone === 'string' ? text(input.phone) : input.phone ?? null,
  city: text(input.city), company: text(input.company),
  inquiry: [text(input.message ?? input.inquiry), text(input.interest), budget,
    text(input.source) && ('Acquisition: ' + text(input.source))].filter(Boolean).join('\\n'),
  locale: input.locale ?? (/\\p{Script=Arabic}/u.test(name + text(input.message ?? input.inquiry)) ? 'ar' : 'en'),
};
return { json: { payload, hasRequiredFields: Boolean(payload.event_id && name && (payload.email || payload.phone)) } };`, 224, 0);
const required = intake.when('Required fields present?', '$json.hasRequiredFields', 448, 0);
const missing = intake.respond('Reject incomplete inquiry', "({ outcome: 'invalid', detail: 'event_id, name and email or phone are required' })", 422, 672, 248);
intake.edge(inquiry, normalize);
intake.edge(normalize, required);
const crm = intake.requestWithRetry(required, 'Submit inquiry to LeadFlow', {
  operation: 'intake', method: 'POST', path: "'/intake'", body: "$('Normalize partner fields').first().json.payload",
}, 672, 0);
intake.edge(required, missing, 1);
const answered = intake.when('LeadFlow returned a business result?', '[200, 201, 409, 422].includes($json.statusCode)', 1584, 0);
crm(answered);
const validation = intake.when('Contact validation failed?', '$json.statusCode === 422', 1808, 0);
const invalid = intake.respond('Reject invalid contact', "({ outcome: 'invalid', detail: $json.body.detail })", 422, 2032, -176);
const result = intake.respond('Return LeadFlow result', '$json.body', expression('$json.statusCode'), 2032, 0);
const unavailable = intake.respond('Return integration failure', `(${temporaryFailure})
  ? ({ outcome: 'unavailable', retryable: true, detail: 'Retry using the same event_id' })
  : ({ outcome: 'integration_error', retryable: false, detail: 'Contact the integration operator' })`,
  expression(`(${temporaryFailure}) ? 503 : 502`), 1808, 336);
intake.edge(answered, validation);
intake.edge(answered, unavailable, 1);
intake.edge(unavailable, intake.stop('LeadFlow intake request failed', 2032, 336));
intake.edge(validation, invalid);
intake.edge(validation, result, 1);

const report = new Workflow(ids.report, 'Daily Sales Intelligence and Reporting');
report.data.settings.callerPolicy = 'workflowsFromSameOwner';
report.note('Reporting triggers', '## 1 · Set reporting period\nThe schedule runs at 8 AM local time. LeadFlow determines the previous local calendar day.', -45, -230, 640, 500, 4);
report.note('Report data', '## 2 · Resolve the day or load a preview\nDelivery requests the local day from LeadFlow. Preview loads the report metrics.', 605, -290, 1170, 500, 5);
report.note('Reporting delivery', '## 3 · Queue management email\nDelivery sends the same resolved day on every attempt. LeadFlow stores one report per period and recipient.', 1785, -290, 1520, 550, 6);
const morning = report.node('Daily at 8 AM', 'scheduleTrigger', 1.2, 0, -88, {
  rule: { interval: [{ field: 'cronExpression', expression: '0 8 * * *' }] },
});
const runReport = report.node('Run report in editor', 'manualTrigger', 1, 0, 72);
const demoReport = report.node('Run from operator request', 'executeWorkflowTrigger', 1.3, 0, 220, { inputSource: 'passthrough' });
const options = report.map('Read reporting options', `const { day, language, preview } = $json;
return { json: { day: day ?? null, language: language ?? null, preview: preview === true } };`, 224, 64);
for (const trigger of [morning, runReport, demoReport]) report.edge(trigger, options);
const data = report.requestWithRetry(options, 'Load report data', {
  operation: 'report data request',
  path: `(() => {
    const { day, preview } = $('Read reporting options').first().json;
    return (preview ? '/reports/daily' : '/reports/daily/period') + (day ? '?day=' + encodeURIComponent(day) : '');
  })()`,
}, 672, 64);
const dataOk = report.when('Report data available?', '$json.statusCode === 200', 1584, 64);
data(dataOk);
report.edge(dataOk, report.stop('LeadFlow report data request failed', 1808, 352), 1);
const deliver = report.when('Deliver to management?', "!$('Read reporting options').first().json.preview", 1808, 64);
report.edge(dataOk, deliver);
report.edge(deliver, report.node('Finish with metrics preview', 'noOp', 1, 2032, 224), 1);
const queue = report.requestWithRetry(deliver, 'Queue localized management report', {
  operation: 'report claim', method: 'POST', path: "'/reports/daily'",
  body: "({ day: $('Report data available?').first().json.body.day, language: $('Read reporting options').first().json.language })",
}, 2032, 64);
const queueOk = report.when('Report queue decision saved?', '[200, 202].includes($json.statusCode)', 2944, 64);
queue(queueOk);
report.edge(queueOk, report.node('Record report delivery state', 'noOp', 1, 3168, 64));
report.edge(queueOk, report.stop('LeadFlow sales report request failed', 3168, 352), 1);

const errors = new Workflow(ids.errors, 'LeadFlow Technical Failure Alerts', true);
errors.note('Technical alert instructions', '## Technical failure alerts\nEmail an execution reference and workflow name to Mailpit. Customer fields and error payloads stay out of the message.', -40, -177, 670, 332, 3);
const failure = errors.node('Catch workflow failure', 'errorTrigger', 1, 0, 0);
const notify = errors.node('Send technical alert to Mailpit', 'emailSend', 2.1, 256, 0, {
  fromEmail: 'automation@example.com', toEmail: 'operations@example.com',
  subject: expression("'LeadFlow automation failure · ' + ($json.workflow?.name ?? 'Unknown workflow')"),
  emailFormat: 'text', text: expression("'Workflow: ' + ($json.workflow?.name ?? 'unknown') + '\\nExecution ID: ' + ($json.execution?.id ?? 'unavailable') + '\\nOpen the n8n editor for recovery.'"),
  options: { appendAttribution: false },
});
errors.edge(failure, notify);

const control = new Workflow(ids.control, 'LeadFlow Operator Controls', true);
control.note('Operator control instructions', '## Authenticated operator requests\nThe control passes only the requested report options. Report execution history stays on the reporting workflow.', -48, -220, 780, 495, 4);
const reportHook = control.webhook('Accept report request', 'leadflow/control/report', 0, 140, 'onReceived');
const reportInput = control.map('Allow only report options', `const { day, language, preview } = $json.body ?? {};
return { json: {
  day: day == null ? null : typeof day === 'string' && /^\\d{4}-\\d{2}-\\d{2}$/.test(day) ? day : 'invalid',
  language: language == null ? null : ['en', 'ar'].includes(language) ? language : 'invalid',
  preview: preview === true,
} };`, 224, 140);
const executeReport = control.node('Start reporting workflow', 'executeWorkflow', 1.3, 448, 140, {
  source: 'database', workflowId: { __rl: true, mode: 'id', value: ids.report },
  options: { waitForSubWorkflow: false },
});
control.edge(reportHook, reportInput);
control.edge(reportInput, executeReport);

const destination = fileURLToPath(new URL('../workflows/', import.meta.url));
mkdirSync(destination, { recursive: true });
for (const [filename, workflow] of Object.entries({ intake, report, errors, control })) {
  writeFileSync(`${destination}/${filename}.json`, `${JSON.stringify(workflow.data, null, 2)}\n`);
}
