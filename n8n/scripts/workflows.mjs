import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const base = 'n8n-nodes-base.';
const expression = (source) => `={{ ${source} }}`;
const temporaryFailure = '($json.statusCode ?? 503) >= 500 || [408, 429].includes($json.statusCode)';
const ids = {
  intake: 'LFIntakeV1', followup: 'LFFollowupV1', report: 'LFDailyReportV1', errors: 'LFErrorsV1', control: 'LFControlV1',
};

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
    const { method = 'GET', path, body, pagination } = config;
    return this.node(name, 'httpRequest', 4.2, x, y, {
      method, url: expression(`'http://api:8000/integrations/n8n' + (${path})`),
      authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
      ...(body && { sendBody: true, specifyBody: 'json', jsonBody: expression(body) }),
      options: { timeout: 3500, response: { response: {
        fullResponse: true, neverError: true, responseFormat: 'json',
      } }, ...(pagination && { pagination: { pagination } }) },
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
const created = intake.when('New lead created?', '$json.statusCode === 201', 2032, 0);
const matched = intake.respond('Return replay, match or conflict', '$json.body', expression('$json.statusCode'), 2256, 148);
const assigned = intake.when('Owner assigned?', "$json.body.assignment.status === 'assigned'", 2256, 0);
const queued = intake.respond('Return assigned lead and email status', '$json.body', 201, 2480, -160);
const unassigned = intake.respond('Return lead in assignment queue', '$json.body', 201, 2480, 0);
const unavailable = intake.respond('Return integration failure', `(${temporaryFailure})
  ? ({ outcome: 'unavailable', retryable: true, detail: 'Retry using the same event_id' })
  : ({ outcome: 'integration_error', retryable: false, detail: 'Contact the integration operator' })`,
  expression(`(${temporaryFailure}) ? 503 : 502`), 1808, 336);
intake.edge(answered, validation);
intake.edge(answered, unavailable, 1);
intake.edge(unavailable, intake.stop('LeadFlow intake request failed', 2032, 336));
intake.edge(validation, invalid);
intake.edge(validation, created, 1);
intake.edge(created, assigned);
intake.edge(created, matched, 1);
intake.edge(assigned, queued);
intake.edge(assigned, unassigned, 1);

const follow = new Workflow(ids.followup, 'Automated Lead Follow-up and Escalation');
follow.data.settings.callerPolicy = 'workflowsFromSameOwner';
follow.note('Follow-up triggers', '## 1 · Start a reminder run\nUse the 15-minute schedule, the editor, or an authenticated request through Operator Controls.', -45, -228, 700, 535, 4);
follow.note('Follow-up candidates', '## 2 · Review the due queue\nLeadFlow returns eligible New leads by cursor. Explicitly scheduled follow-ups stay in LeadFlow.', 670, -290, 1180, 480, 5);
follow.note('Follow-up dispatch', '## 3 · Route owner reminders\nUnassigned leads stay visible for triage. LeadFlow rechecks and claims each reminder under its workspace lock.', 1865, -290, 1620, 620, 6);
const tick = follow.node('Every 15 minutes', 'scheduleTrigger', 1.2, 0, -88, {
  rule: { interval: [{ field: 'cronExpression', expression: '*/15 * * * *' }] },
});
const runFollow = follow.node('Run follow-up in editor', 'manualTrigger', 1, 0, 72);
const demoFollow = follow.node('Run from operator request', 'executeWorkflowTrigger', 1.3, 0, 220, { inputSource: 'passthrough' });
const context = follow.node('Start at first candidate page', 'set', 3.4, 224, 64, { assignments: { assignments: [
  { id: 'start', name: 'after', value: 0, type: 'number' },
] }, options: {} });
for (const trigger of [tick, runFollow, demoFollow]) follow.edge(trigger, context);
const scan = follow.requestWithRetry(context, 'Fetch eligible reminder pages', { operation: 'candidate scan', path: "'/reminders?limit=50'", pagination: {
  paginationMode: 'updateAParameterInEachRequest',
  parameters: { parameters: [{ type: 'qs', name: 'after', value: expression('$response.body?.next_after ?? 0') }] },
  paginationCompleteWhen: 'other', completeExpression: expression('$response.statusCode >= 400 || !$response.body.next_after'),
  requestInterval: 100,
} }, 704, 64);
const pageOk = follow.when('Candidate page available?', '$json.statusCode === 200', 1616, 64);
scan(pageOk);
follow.edge(pageOk, follow.stop('LeadFlow reminder scan failed', 1840, 360), 1);
const hasLeads = follow.when('Page contains due leads?', 'Boolean($json.body.items.length)', 1840, 64);
follow.edge(pageOk, hasLeads);
const split = follow.node('Process each due lead', 'splitOut', 1, 2064, 64, { fieldToSplitOut: 'body.items', options: {} });
const noLeads = follow.node('No follow-up due', 'noOp', 1, 2064, 240);
follow.edge(hasLeads, split);
follow.edge(hasLeads, noLeads, 1);
const hasAgent = follow.when('Lead has an owner?', "Boolean(($json['body.items'] ?? $json).assigned)", 2288, 64);
follow.edge(split, hasAgent);
const triage = follow.node('Leave unassigned lead in triage queue', 'noOp', 1, 2512, 240);
const dispatch = follow.requestWithRetry(hasAgent, 'Queue reminder in LeadFlow', {
  operation: 'reminder claim', method: 'POST',
  path: "'/reminders/' + ( $('Lead has an owner?').item.json['body.items'] ?? $('Lead has an owner?').item.json).id",
}, 2512, 64);
follow.edge(hasAgent, triage, 1);
const dispatchOk = follow.when('Reminder decision saved?', '$json.statusCode === 200', 3424, 64);
dispatch(dispatchOk);
follow.edge(dispatchOk, follow.node('Record reminder decisions', 'noOp', 1, 3648, 64));
follow.edge(dispatchOk, follow.stop('LeadFlow reminder queue request failed', 3648, 240), 1);

const report = new Workflow(ids.report, 'Daily Sales Intelligence and Reporting');
report.data.settings.callerPolicy = 'workflowsFromSameOwner';
report.note('Reporting triggers', '## 1 · Set reporting period\nThe schedule runs at 8 AM local time. LeadFlow determines the previous local calendar day.', -45, -230, 640, 500, 4);
report.note('Reporting metrics', '## 2 · Retrieve actual sales activity\nRead daily transitions, live pipeline state and cumulative conversion from LeadFlow.', 605, -290, 1170, 500, 5);
report.note('Reporting delivery', '## 3 · Queue management email\nPreview runs stop after loading KPIs. Delivery runs claim one HTML report per period and recipient.', 1785, -290, 1520, 550, 6);
const morning = report.node('Daily at 8 AM', 'scheduleTrigger', 1.2, 0, -88, {
  rule: { interval: [{ field: 'cronExpression', expression: '0 8 * * *' }] },
});
const runReport = report.node('Run report in editor', 'manualTrigger', 1, 0, 72);
const demoReport = report.node('Run from operator request', 'executeWorkflowTrigger', 1.3, 0, 220, { inputSource: 'passthrough' });
const options = report.map('Read reporting options', `const { day, language, preview } = $json;
return { json: { day: day ?? null, language: language ?? null, preview: preview === true } };`, 224, 64);
for (const trigger of [morning, runReport, demoReport]) report.edge(trigger, options);
const metrics = report.requestWithRetry(options, 'Load sales metrics', {
  operation: 'metrics request',
  path: "'/reports/daily' + ($('Read reporting options').first().json.day ? '?day=' + encodeURIComponent($('Read reporting options').first().json.day) : '')",
}, 672, 64);
const metricsOk = report.when('Sales metrics available?', '$json.statusCode === 200', 1584, 64);
metrics(metricsOk);
report.edge(metricsOk, report.stop('LeadFlow sales metrics request failed', 1808, 352), 1);
const deliver = report.when('Deliver to management?', "!$('Read reporting options').first().json.preview", 1808, 64);
report.edge(metricsOk, deliver);
report.edge(deliver, report.node('Finish with metrics preview', 'noOp', 1, 2032, 224), 1);
const queue = report.requestWithRetry(deliver, 'Queue localized management report', {
  operation: 'report claim', method: 'POST', path: "'/reports/daily'",
  body: "({ day: $('Sales metrics available?').first().json.body.period.day, language: $('Read reporting options').first().json.language })",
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
control.note('Operator control instructions', '## Authenticated operator requests\nThe controls discard request headers and pass only the fields needed by each workflow. Business execution history stays on the called workflow.', -48, -220, 780, 495, 4);
const followHook = control.webhook('Accept follow-up request', 'leadflow/control/follow-up', 0, -40, 'onReceived');
const reportHook = control.webhook('Accept report request', 'leadflow/control/report', 0, 140, 'onReceived');
const followInput = control.map('Discard follow-up request data', 'return { json: {} };', 224, -40);
const reportInput = control.map('Allow only report options', `const { day, language, preview } = $json.body ?? {};
return { json: {
  day: day == null ? null : typeof day === 'string' && /^\\d{4}-\\d{2}-\\d{2}$/.test(day) ? day : 'invalid',
  language: language == null ? null : ['en', 'ar'].includes(language) ? language : 'invalid',
  preview: preview === true,
} };`, 224, 140);
for (const [trigger, input, name, id, y] of [
  [followHook, followInput, 'Start follow-up workflow', ids.followup, -40],
  [reportHook, reportInput, 'Start reporting workflow', ids.report, 140],
]) {
  const execute = control.node(name, 'executeWorkflow', 1.3, 448, y, {
    source: 'database', workflowId: { __rl: true, mode: 'id', value: id },
    options: { waitForSubWorkflow: false },
  });
  control.edge(trigger, input);
  control.edge(input, execute);
}

const destination = fileURLToPath(new URL('../workflows/', import.meta.url));
mkdirSync(destination, { recursive: true });
for (const [filename, workflow] of Object.entries({ intake, followup: follow, report, errors, control })) {
  writeFileSync(`${destination}/${filename}.json`, `${JSON.stringify(workflow.data, null, 2)}\n`);
}
