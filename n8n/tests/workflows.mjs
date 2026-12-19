import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const directory = new URL('../workflows/', import.meta.url);
const expected = new Map([
  ['control.json', 'LFControlV1'],
  ['errors.json', 'LFErrorsV1'],
  ['followup.json', 'LFFollowupV1'],
  ['intake.json', 'LFIntakeV1'],
  ['report.json', 'LFDailyReportV1'],
]);

assert.deepEqual(readdirSync(directory).sort(), [...expected.keys()]);
for (const [file, id] of expected) {
  const workflow = JSON.parse(readFileSync(new URL(file, directory)));
  assert.equal(workflow.id, id, file);
  assert.equal(workflow.active, false, file);
  assert.deepEqual(Object.keys(workflow).sort(), ['active', 'connections', 'id', 'name', 'nodes', 'settings'], file);
  const names = new Set(workflow.nodes.map(({ name }) => name));
  assert.equal(names.size, workflow.nodes.length, file);
  for (const [name, outputs] of Object.entries(workflow.connections)) {
    assert(names.has(name), file);
    for (const target of outputs.main.flat()) assert(names.has(target.node), file);
  }
  for (const node of workflow.nodes) {
    assert(!Object.hasOwn(node, 'credentials'), `${file}: ${node.name}`);
    const { headerParameters, url, workflowId } = node.parameters;
    assert(!headerParameters, `${file}: embedded HTTP headers`);
    if (url) assert(url.includes('http://api:8000/integrations/n8n'), `${file}: unexpected API origin`);
    if (workflowId) assert([...expected.values()].includes(workflowId.value), `${file}: unknown sub-workflow`);
  }
}
console.log('Verified five inactive workflow templates, connections and credential-free configuration.');
