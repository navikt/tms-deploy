import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from './decide.mjs';
import { createFakeGithub } from './fake-github.mjs';
import { applyDecision, eventFromContext, readState } from './reconcile.mjs';
import { decisionOutputs } from './steps.mjs';

const OWNER = 'navikt';
const REPO = 'tms-dokumentarkiv-frontend';
const LABEL = 'staging';
const MAIN_SHA = '0c53bc4927497543ecfbcec8d837b0a2cad7987a';
const HEAD_SHA = 'b54cb8ebf4c4dea8cec8daafffaa557fc39d9d73';
const MERGE_SHA = '2145f645ec9a8f2e20a80faeb56dd24cd984a935';
const PR = 180;

const prPayload = {
  deployedAt: '2026-11-27T10:36:25.060Z',
  headSha: HEAD_SHA,
  kind: 'pr',
  mainSha: MAIN_SHA,
  mergeSha: MERGE_SHA,
  pr: PR,
  title: 'Vis vergemål i nedtrekkslisten for representasjon',
};

const mainPayload = {
  deployedAt: '2026-12-01T12:29:46.909Z',
  kind: 'main',
  mainSha: MAIN_SHA,
};

const WRITES = [
  'issues.createComment',
  'issues.updateComment',
  'issues.removeLabel',
  'repos.createDeployment',
  'repos.createDeploymentStatus',
];

function newFake() {
  const fake = createFakeGithub();
  fake.store.commits.set(MERGE_SHA, {
    sha: MERGE_SHA,
    parents: [{ sha: MAIN_SHA }, { sha: HEAD_SHA }],
  });
  return fake;
}

function addPrDeployment(fake) {
  fake.store.deployments.push({
    id: 8107621563,
    created_at: '2026-11-27T10:36:25Z',
    environment: 'staging',
    ref: HEAD_SHA,
    payload: prPayload,
  });
  fake.store.statuses.set(8107621563, [
    { id: 23299524844, state: 'success', created_at: '2026-11-27T10:37:24Z' },
    { id: 23299463349, state: 'in_progress', created_at: '2026-11-27T10:36:25Z' },
  ]);
}

function addLabelledPr(fake) {
  fake.store.issues.push({ number: PR, state: 'open', labels: [{ name: LABEL }], pull_request: {} });
  fake.store.pulls.set(PR, {
    number: PR,
    title: prPayload.title,
    html_url: `https://github.com/${OWNER}/${REPO}/pull/${PR}`,
    state: 'open',
    labels: [{ name: LABEL }],
    user: { type: 'User' },
    head: { sha: HEAD_SHA, repo: { id: 4242 } },
    base: { ref: 'main', repo: { id: 4242 } },
    mergeable: true,
    merge_commit_sha: MERGE_SHA,
  });
  fake.store.events.set(PR, [
    { event: 'labeled', created_at: '2026-11-27T10:30:00Z', label: { name: LABEL } },
  ]);
}

function addMainHistory(fake) {
  fake.store.deployments.push({
    id: 8195553141,
    created_at: '2026-12-01T12:29:47Z',
    environment: 'staging',
    ref: MAIN_SHA,
    payload: mainPayload,
  });
  fake.store.statuses.set(8195553141, [{ id: 23600874000, state: 'success', created_at: '2026-12-01T12:30:40Z' }]);
  fake.store.deployments.push({
    id: 8107621563,
    created_at: '2026-11-27T10:36:25Z',
    environment: 'staging',
    ref: HEAD_SHA,
    payload: prPayload,
  });
  fake.store.statuses.set(8107621563, [
    { id: 23600874324, state: 'inactive', created_at: '2026-12-01T12:30:43Z' },
    { id: 23299524844, state: 'success', created_at: '2026-11-27T10:37:24Z' },
    { id: 23299463349, state: 'in_progress', created_at: '2026-11-27T10:36:25Z' },
  ]);
}

async function sweep(fake, eventName) {
  const event = eventFromContext({ eventName, payload: {} }, LABEL);
  const state = await readState({ github: fake.github, owner: OWNER, repo: REPO, label: LABEL, event });
  const decision = decide(state);
  const outputs = decisionOutputs(decision, state.event);
  await applyDecision({ github: fake.github, owner: OWNER, repo: REPO, label: LABEL, decision, stagingApp: 'tms-dokumentarkiv-frontend' });
  return { state, decision, outputs };
}

function assertQuietKeep({ decision, outputs }, fake) {
  assert.deepEqual(decision.target, { kind: 'keep' });
  assert.deepEqual(decision.removeLabels, []);
  assert.deepEqual(decision.comments, []);
  assert.equal(decision.released, null);
  assert.equal(outputs.build, 'false');
  assert.equal(outputs.kind, 'keep');
  assert.equal(outputs['own-build'], 'false');
  for (const name of WRITES) assert.deepEqual(fake.callsTo(name), [], name);
}

for (const eventName of ['push', 'schedule']) {
  test(`${eventName} holder PR 180 current on staging: keep, no write`, async () => {
    const fake = newFake();
    addLabelledPr(fake);
    addPrDeployment(fake);
    const result = await sweep(fake, eventName);
    assert.equal(result.state.deployed.pr, PR);
    assert.equal(result.state.labelledPrs.length, 1);
    assertQuietKeep(result, fake);
  });

  test(`${eventName} main deployed and no labelled PR: keep, no write`, async () => {
    const fake = newFake();
    addMainHistory(fake);
    const result = await sweep(fake, eventName);
    assert.equal(result.state.deployed.kind, 'main');
    assert.deepEqual(result.state.labelledPrs, []);
    assertQuietKeep(result, fake);
  });
}
