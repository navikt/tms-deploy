import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const REJECTED_EVENT = 'pull_request_target';
const SECRETS = ['READER_TOKEN', 'ASTRO_KEY', 'NAIS_WORKLOAD_IDENTITY_PROVIDER'];
const JOB_PERMISSIONS = [
  'contents: read', 'id-token: write', 'packages: write',
  'pull-requests: write', 'issues: write', 'deployments: write',
];
const RETIRED_FILES = [
  '.github/workflows/staging-conflict-v1.yaml', 'staging/conflict.mjs', 'staging/conflict.test.mjs',
];

const read = path => readFileSync(`${ROOT}${path}`, 'utf8');

const filesUnder = dir =>
  readdirSync(`${ROOT}${dir}`, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => `${entry.parentPath}/${entry.name}`.slice(ROOT.length))
    .sort();

const filesNaming = (needle, files) => files.filter(file => read(file).includes(needle));

const workflow = () => read('.github/workflows/staging-v1.yaml');
const readme = () => read('docs/staging/README.md');

const stepsOf = text => text.slice(text.indexOf('\n    steps:\n')).split('\n      - name: ').slice(1);

test('no workflow, config or doc names the rejected event pull_request_target', () => {
  const files = [...filesUnder('.github'), ...filesUnder('docs/staging')];
  assert.ok(files.includes('.github/workflows/staging-v1.yaml'));
  assert.ok(files.includes('.github/actionlint.yaml'));
  assert.ok(files.includes('docs/staging/README.md'));
  assert.deepEqual(filesNaming(REJECTED_EVENT, files), []);
});

test('no staging code outside the tests names the rejected event pull_request_target', () => {
  const files = filesUnder('staging').filter(file => !file.endsWith('.test.mjs'));
  assert.ok(files.includes('staging/decide.mjs'));
  assert.ok(files.includes('staging/guard.mjs'));
  assert.deepEqual(filesNaming(REJECTED_EVENT, files), []);
});

test('the conflict workflow and its code are gone', () => {
  assert.deepEqual(RETIRED_FILES.filter(file => existsSync(`${ROOT}${file}`)), []);
  const files = [...filesUnder('.github'), ...filesUnder('docs/staging')];
  assert.deepEqual(filesNaming('staging-conflict', files), []);
});

test('staging-v1 queues every waiting run in the slot group and cancels none', () => {
  assert.ok(workflow().includes([
    '    concurrency:',
    '      group: staging-${{ github.repository }}',
    '      cancel-in-progress: false',
    '      queue: max',
    '',
  ].join('\n')));
});

test('actionlint ignores the queue key in staging-v1 only', () => {
  assert.equal(read('.github/actionlint.yaml'), [
    'paths:',
    '  .github/workflows/staging-v1.yaml:',
    '    ignore:',
    '      - \'property "workflow_(repository|sha)" is not defined in object type\'',
    '      - \'unexpected key "queue" for "concurrency" section\'',
    '',
  ].join('\n'));
});

test('staging-v1 has no permissions at the top and six on the job, without actions: write', () => {
  const text = workflow();
  assert.ok(text.includes('\npermissions: {}\n\njobs:\n'));
  assert.ok(text.includes(['    permissions:', ...JOB_PERMISSIONS.map(line => `      ${line}`), '    steps:'].join('\n')));
  assert.equal(text.split('permissions:').length - 1, 2);
  assert.ok(!text.includes('actions: write'));
});

test('staging-v1 declares exactly the three secrets under workflow_call, and requires only READER_TOKEN', () => {
  const text = workflow();
  const block = text.match(/^ {2}workflow_call:\n(?:(?: {4}.*)?\n)*? {4}secrets:\n((?: {6}.*\n)+)/m);
  assert.notEqual(block, null);
  assert.ok(block.index < text.indexOf('\njobs:\n'));
  assert.deepEqual(block[1].match(/^ {6}\S.*$/gm), SECRETS.map(name => `      ${name}:`));
  const required = { READER_TOKEN: true, ASTRO_KEY: false, NAIS_WORKLOAD_IDENTITY_PROVIDER: false };
  for (const name of SECRETS) {
    assert.match(block[1], new RegExp(`^ {6}${name}:\\n(?: {8}.*\\n)*? {8}required: ${required[name]}$`, 'm'));
  }
  assert.ok(!text.includes('secrets: inherit'));
});

test('staging-v1 has no self-dispatch left', () => {
  const text = workflow();
  for (const gone of ['caller-workflow', 'CALLER_WORKFLOW', 'outputs.dispatch', 'dispatchCaller', 'Start a new run on main']) {
    assert.ok(!text.includes(gone), gone);
  }
});

test('staging-v1 turns cache and attestation on for own builds only', () => {
  const text = workflow();
  assert.ok(!text.includes('refs/heads/main'));
  assert.ok(!text.includes('github.ref'));
  const lines = text.split('\n').filter(line => /^ {10}(cache|package-manager-cache|no_cache|salsa):/.test(line));
  assert.deepEqual(lines, [
    "          cache: ${{ steps.decide.outputs.own-build == 'true' && 'pnpm' || '' }}",
    '          package-manager-cache: false',
    "          no_cache: ${{ steps.decide.outputs.own-build != 'true' }}",
    "          salsa: ${{ steps.decide.outputs.own-build == 'true' }}",
  ]);
});

test('every staging-v1 step that reads own-build runs only when something is built', () => {
  const steps = stepsOf(workflow()).filter(step => step.includes('steps.decide.outputs.own-build'));
  assert.deepEqual(steps.map(step => step.split('\n')[0]), ['Set up Node.js', 'Build and push Docker image']);
  for (const step of steps) {
    assert.ok(step.split('\n').includes("        if: steps.decide.outputs.build == 'true'"), step.split('\n')[0]);
  }
});

test('staging-v1 runs the pull request check and the pull request checkout on the same condition', () => {
  const ifOf = name => stepsOf(workflow()).find(step => step.startsWith(`${name}\n`))
    ?.split('\n').filter(line => line.startsWith('        if: '));
  const expected = ["        if: steps.decide.outputs.build == 'true' && steps.decide.outputs.kind == 'pr'"];
  assert.deepEqual(ifOf('Check the pull request again before building it'), expected);
  assert.deepEqual(ifOf('Check out the pull request merged with main'), expected);
});

test('staging-v1 checks the pull request again before it checks out the pull request code', () => {
  const names = stepsOf(workflow()).map(step => step.split('\n')[0]);
  const guard = names.indexOf('Check the pull request again before building it');
  const checkout = names.indexOf('Check out the pull request merged with main');
  assert.ok(guard >= 0);
  assert.ok(checkout >= 0);
  assert.ok(guard < checkout);
});

test('staging-v1 checks out main by name when it builds main', () => {
  const step = stepsOf(workflow()).find(text => text.startsWith('Check out main\n'));
  assert.ok(step);
  assert.ok(step.split('\n').includes('          ref: main'));
});

test('every checkout in staging-v1 keeps no credentials in the workspace', () => {
  const checkouts = stepsOf(workflow()).filter(step => step.includes('uses: actions/checkout@'));
  assert.deepEqual(checkouts.map(step => step.split('\n')[0]), [
    'Check out the staging tooling',
    'Check out the pull request merged with main',
    'Check out main',
  ]);
  for (const step of checkouts) {
    assert.ok(step.split('\n').includes('          persist-credentials: false'), step.split('\n')[0]);
  }
});

test('staging-v1 stops a run after 30 minutes', () => {
  assert.ok(workflow().split('\n').includes('    timeout-minutes: 30'));
});

test('actionlint and the staging tests cover the files these checks read', () => {
  const validate = read('.github/workflows/validate-workflows.yaml');
  assert.ok(validate.includes(
    '          args: .github/workflows/astro-deploy-v1.yaml .github/workflows/staging-v1.yaml .github/workflows/test-staging.yaml\n',
  ));
  const paths = read('.github/workflows/test-staging.yaml').match(/^ {6}- ".*"$/gm);
  const expected = ['"staging/**"', '".github/**"', '"docs/staging/**"']
    .map(path => `      - ${path}`);
  assert.deepEqual(paths, [...expected, ...expected]);
});

test('the README caller passes named secrets, sets job permissions and has no retired part', () => {
  const text = readme();
  for (const gone of ['secrets: inherit', 'actions: write', 'caller-workflow', 'staging-konflikt']) {
    assert.ok(!text.includes(gone), gone);
  }
  assert.ok(text.includes('\npermissions: {}\n\njobs:\n'));
  assert.ok(text.includes(['    permissions:', ...JOB_PERMISSIONS.map(line => `      ${line}`), ''].join('\n')));
  assert.ok(text.includes(['    secrets:', ...SECRETS.map(name => `      ${name}: \${{ secrets.${name} }}`), ''].join('\n')));
  assert.ok(text.includes([
    'on:',
    '  pull_request:',
    '    types: [labeled, unlabeled, synchronize, reopened, closed]',
    '  push:',
    '    branches: [main]',
    '  schedule:',
    '    - cron: "7,22,37,52 5-16 * * 1-5"',
    '  workflow_dispatch:',
    '',
  ].join('\n')));
});
