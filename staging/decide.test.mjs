import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide, StagingStateError } from './decide.mjs';

const MAIN_SHA = 'main1';
const OLDER = '2026-11-20T10:00:00Z';
const YOUNGER = '2026-11-21T10:00:00Z';
const YOUNGEST = '2026-11-22T10:00:00Z';

function pr({ number, labelledAt = OLDER, headSha = `head${number}`, ...overrides }) {
  return {
    number,
    title: `Sak ${number}`,
    htmlUrl: `https://github.com/navikt/tms-test/pull/${number}`,
    authorType: 'User',
    headRepoId: 1,
    baseRepoId: 1,
    baseRef: 'main',
    headSha,
    labelledAt,
    mergeable: true,
    mergeSha: `merge${number}`,
    mergeParents: [MAIN_SHA, headSha],
    ...overrides,
  };
}

const conflicted = (fields) => pr({ ...fields, mergeable: false, mergeSha: null, mergeParents: null });
const unknown = (fields) => pr({ ...fields, mergeable: null, mergeSha: null, mergeParents: null });

const pullRequest = (action, prNumber, eventSaysLabelled = true) => ({
  name: 'pull_request',
  action,
  prNumber,
  eventSaysLabelled,
});
const sweep = (name) => ({ name, action: null, prNumber: null, eventSaysLabelled: false });
const SWEEPS = ['push', 'schedule'];
const workflowDispatch = () => ({
  name: 'workflow_dispatch',
  action: null,
  prNumber: null,
  eventSaysLabelled: false,
});

const deployedPr = (labelled, overrides = {}) => ({
  kind: 'pr',
  pr: labelled.number,
  title: labelled.title,
  headSha: labelled.headSha,
  mergeSha: labelled.mergeSha,
  mainSha: 'main0',
  deployedAt: '2026-11-20T10:05:00Z',
  ...overrides,
});
const deployedMain = () => ({ kind: 'main', mainSha: 'main0', deployedAt: '2026-11-19T08:00:00Z' });

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

const input = ({ event, labelledPrs = [], deployed = null }) =>
  deepFreeze({ event, labelledPrs, deployed, repo: 'navikt/tms-test' });

const KEEP = { kind: 'keep' };
const MAIN = { kind: 'main' };
const buildOf = (labelled) => ({
  kind: 'pr',
  pr: labelled.number,
  title: labelled.title,
  htmlUrl: labelled.htmlUrl,
  headSha: labelled.headSha,
  mergeSha: labelled.mergeSha,
  mainSha: labelled.mergeParents[0],
});
const refusal = (number, holder) => ({ pr: number, reason: 'held', holder: holder.number });
const refusedComment = (number, holder) => ({
  pr: number,
  state: 'refused',
  data: { holder: holder.number, holderLabelledAt: holder.labelledAt },
});
const nothingElse = { removeLabels: [], comments: [], released: null };

function assertRetry(fn, mentions) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof StagingStateError, `expected a StagingStateError, got ${error}`);
    assert.equal(error.name, 'StagingStateError');
    assert.match(error.message, /^prøv igjen/);
    assert.match(error.message, mentions);
    return true;
  });
}

test('bootstrap dispatch with nothing deployed gives main', () => {
  const decision = decide(input({ event: workflowDispatch() }));

  assert.deepStrictEqual(decision, { target: MAIN, ...nothingElse });
});

test('dispatch with no holder and main already deployed builds main again', () => {
  const decision = decide(input({ event: workflowDispatch(), deployed: deployedMain() }));

  assert.deepStrictEqual(decision, { target: MAIN, ...nothingElse });
});

test('free slot gives the triggering PR', () => {
  const decision = decide(
    input({
      event: pullRequest('labeled', 180),
      labelledPrs: [pr({ number: 180 })],
      deployed: deployedMain(),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: {
      kind: 'pr',
      pr: 180,
      title: 'Sak 180',
      htmlUrl: 'https://github.com/navikt/tms-test/pull/180',
      headSha: 'head180',
      mergeSha: 'merge180',
      mainSha: 'main1',
    },
    removeLabels: [],
    comments: [],
    released: null,
  });
});

test('holder push with a new head sha rebuilds', () => {
  const holder = pr({ number: 180 });
  const decision = decide(
    input({
      event: pullRequest('synchronize', 180),
      labelledPrs: [holder],
      deployed: deployedPr(holder, { headSha: 'old180', mergeSha: 'oldmerge180' }),
    }),
  );

  assert.deepStrictEqual(decision, { target: buildOf(holder), ...nothingElse });
});

test("another PR's event while the holder is current gives keep", () => {
  const holder = pr({ number: 180 });
  const decision = decide(
    input({
      event: pullRequest('unlabeled', 190, false),
      labelledPrs: [holder],
      deployed: deployedPr(holder),
    }),
  );

  assert.deepStrictEqual(decision, { target: KEEP, ...nothingElse });
});

test('dispatch rebuilds the holder', () => {
  const holder = pr({ number: 180 });
  const decision = decide(
    input({ event: workflowDispatch(), labelledPrs: [holder], deployed: deployedPr(holder) }),
  );

  assert.deepStrictEqual(decision, { target: buildOf(holder), ...nothingElse });
});

test('second label is refused while the slot is held', () => {
  const holder = pr({ number: 180, labelledAt: OLDER });
  const decision = decide(
    input({
      event: pullRequest('labeled', 190),
      labelledPrs: [holder, pr({ number: 190, labelledAt: YOUNGER })],
      deployed: deployedPr(holder),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: KEEP,
    removeLabels: [{ pr: 190, reason: 'held', holder: 180 }],
    comments: [{ pr: 190, state: 'refused', data: { holder: 180, holderLabelledAt: OLDER } }],
    released: null,
  });
});

test('deployed holder beats an older-labelled buildable PR', () => {
  const holder = pr({ number: 180, labelledAt: YOUNGER });
  const decision = decide(
    input({
      event: pullRequest('synchronize', 190),
      labelledPrs: [pr({ number: 190, labelledAt: OLDER }), holder],
      deployed: deployedPr(holder),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: KEEP,
    removeLabels: [refusal(190, holder)],
    comments: [refusedComment(190, holder)],
    released: null,
  });
});

test('two labelled and nothing deployed: the oldest buildable wins and the other is refused', () => {
  const oldest = pr({ number: 190, labelledAt: OLDER });
  const decision = decide(
    input({
      event: pullRequest('labeled', 180),
      labelledPrs: [pr({ number: 180, labelledAt: YOUNGER }), oldest],
    }),
  );

  assert.deepStrictEqual(decision, {
    target: buildOf(oldest),
    removeLabels: [refusal(180, oldest)],
    comments: [refusedComment(180, oldest)],
    released: null,
  });
});

test('oldest labelled is conflicted, the next buildable wins', () => {
  const next = pr({ number: 190, labelledAt: YOUNGER });
  const decision = decide(
    input({
      event: pullRequest('labeled', 190),
      labelledPrs: [conflicted({ number: 180, labelledAt: OLDER }), next],
      deployed: deployedMain(),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: buildOf(next),
    removeLabels: [refusal(180, next)],
    comments: [refusedComment(180, next)],
    released: null,
  });
});

test('older unknown plus younger buildable throws', () => {
  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('labeled', 190),
          labelledPrs: [
            pr({ number: 190, labelledAt: YOUNGER }),
            unknown({ number: 180, labelledAt: OLDER }),
          ],
          deployed: deployedMain(),
        }),
      ),
    /#180/,
  );
});

test('only an unknown labelled PR while a released PR is deployed throws', () => {
  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('closed', 180, false),
          labelledPrs: [unknown({ number: 190 })],
          deployed: deployedPr(pr({ number: 180 })),
        }),
      ),
    /#190/,
  );
});

test('deployed holder with unknown mergeability and the same head gives keep on a pull_request event', () => {
  const holder = unknown({ number: 180 });
  const decision = decide(
    input({
      event: pullRequest('reopened', 180),
      labelledPrs: [holder],
      deployed: deployedPr(holder, { mergeSha: 'merge180' }),
    }),
  );

  assert.deepStrictEqual(decision, { target: KEEP, ...nothingElse });
});

test('only conflicted labelled PRs and nothing deployed gives main, keeps the labels and comments on the conflicts', () => {
  for (const event of [pullRequest('unlabeled', 170, false), sweep('push'), sweep('schedule')]) {
    const decision = decide(
      input({
        event,
        labelledPrs: [
          conflicted({ number: 190, labelledAt: YOUNGER }),
          conflicted({ number: 180, labelledAt: OLDER }),
        ],
      }),
    );

    assert.deepStrictEqual(
      decision,
      {
        target: MAIN,
        removeLabels: [],
        comments: [
          { pr: 180, state: 'conflict', data: { deployed: false, headSha: 'head180' } },
          { pr: 190, state: 'conflict', data: { deployed: false, headSha: 'head190' } },
        ],
        released: null,
      },
      event.name,
    );
  }
});

test('holder that becomes conflicted gives keep and a conflict comment', () => {
  const holder = conflicted({ number: 180, headSha: 'new180' });
  const decision = decide(
    input({
      event: pullRequest('unlabeled', 170, false),
      labelledPrs: [holder],
      deployed: deployedPr(holder, { headSha: 'old180', mergeSha: 'oldmerge180' }),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: KEEP,
    removeLabels: [],
    comments: [{ pr: 180, state: 'conflict', data: { deployed: true, headSha: 'old180' } }],
    released: null,
  });
});

test('release by label removal gives main and names the released PR', () => {
  const decision = decide(
    input({
      event: pullRequest('unlabeled', 180, false),
      deployed: deployedPr(pr({ number: 180 })),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: MAIN,
    removeLabels: [],
    comments: [],
    released: { pr: 180 },
  });
});

test('release by close gives main and names the released PR', () => {
  const decision = decide(
    input({
      event: pullRequest('closed', 180, false),
      deployed: deployedPr(pr({ number: 180 })),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: MAIN,
    removeLabels: [],
    comments: [],
    released: { pr: 180 },
  });
});

for (const action of ['unlabeled', 'closed']) {
  test(`pull_request ${action} with a waiting buildable PR builds it and names the released PR`, () => {
    const waiting = pr({ number: 190 });
    const decision = decide(
      input({
        event: pullRequest(action, 180, false),
        labelledPrs: [waiting],
        deployed: deployedPr(pr({ number: 180 })),
      }),
    );

    assert.deepStrictEqual(decision, {
      target: buildOf(waiting),
      removeLabels: [],
      comments: [],
      released: { pr: 180 },
    });
  });
}

test('new PR from the branch of the released PR is built although the head sha is already deployed', () => {
  const reopenedAs = pr({ number: 190, headSha: 'head180' });
  const decision = decide(
    input({
      event: pullRequest('labeled', 190),
      labelledPrs: [reopenedAs],
      deployed: deployedPr(pr({ number: 180 })),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: buildOf(reopenedAs),
    removeLabels: [],
    comments: [],
    released: { pr: 180 },
  });
});

function assertNotEligible(overrides) {
  const decision = decide(
    input({
      event: pullRequest('labeled', 180),
      labelledPrs: [pr({ number: 180, ...overrides })],
      deployed: deployedMain(),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: KEEP,
    removeLabels: [{ pr: 180, reason: 'not-eligible' }],
    comments: [{ pr: 180, state: 'not-eligible', data: {} }],
    released: null,
  });
}

test('bot PR is not eligible', () => {
  assertNotEligible({ authorType: 'Bot' });
});

test('fork PR is not eligible', () => {
  assertNotEligible({ headRepoId: 2 });
});

test('PR with a null head repo is not eligible', () => {
  assertNotEligible({ headRepoId: null });
});

test('PR with a base other than main is not eligible', () => {
  assertNotEligible({ baseRef: 'release' });
});

test('idle staging with an unrelated unlabel gives keep', () => {
  const decision = decide(
    input({ event: pullRequest('unlabeled', 170, false), deployed: deployedMain() }),
  );

  assert.deepStrictEqual(decision, { target: KEEP, ...nothingElse });
});

test('missing triggering PR throws', () => {
  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('labeled', 190),
          labelledPrs: [pr({ number: 180 })],
          deployed: deployedPr(pr({ number: 180 })),
        }),
      ),
    /#190/,
  );
});

test('dispatch builds a waiting PR whose stored merge has an older main parent', () => {
  const waiting = pr({ number: 190, mergeParents: ['main0', 'head190'] });
  const decision = decide(
    input({ event: workflowDispatch(), labelledPrs: [waiting], deployed: deployedMain() }),
  );

  assert.deepStrictEqual(decision, {
    target: { ...buildOf(waiting), mainSha: 'main0' },
    ...nothingElse,
  });
});

test('dispatch refresh with a main parent behind main rebuilds the stored merge', () => {
  const holder = pr({ number: 180, mergeParents: ['main0', 'head180'] });
  const decision = decide(
    input({ event: workflowDispatch(), labelledPrs: [holder], deployed: deployedPr(holder) }),
  );

  assert.deepStrictEqual(decision, {
    target: { ...buildOf(holder), mainSha: 'main0' },
    ...nothingElse,
  });
});

test('a pull_request build accepts a merge whose main parent is behind main', () => {
  const holder = pr({ number: 180, mergeParents: ['main0', 'head180'] });
  const decision = decide(
    input({
      event: pullRequest('labeled', 180),
      labelledPrs: [holder],
      deployed: deployedMain(),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: { ...buildOf(holder), mainSha: 'main0' },
    ...nothingElse,
  });
});

test('mergeable PR whose merge commit was made from another head throws', () => {
  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('synchronize', 180),
          labelledPrs: [pr({ number: 180, mergeParents: [MAIN_SHA, 'old180'] })],
          deployed: deployedMain(),
        }),
      ),
    /#180/,
  );
});

test('mergeable PR without merge parents throws', () => {
  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('labeled', 180),
          labelledPrs: [pr({ number: 180, mergeParents: null })],
          deployed: deployedMain(),
        }),
      ),
    /#180/,
  );
});

test('PR that GitHub is still judging throws even when an earlier merge commit fits its head', () => {
  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('labeled', 180),
          labelledPrs: [pr({ number: 180, mergeable: null })],
          deployed: deployedMain(),
        }),
      ),
    /#180/,
  );
});

test('holder push with unknown mergeability throws', () => {
  const holder = unknown({ number: 180, headSha: 'new180' });

  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('synchronize', 180),
          labelledPrs: [holder],
          deployed: deployedPr(holder, { headSha: 'old180' }),
        }),
      ),
    /#180/,
  );
});

test('dispatch with a current holder of unknown mergeability throws', () => {
  const holder = unknown({ number: 180 });

  assertRetry(
    () =>
      decide(
        input({ event: workflowDispatch(), labelledPrs: [holder], deployed: deployedPr(holder) }),
      ),
    /#180/,
  );
});

test('dispatch with a conflicted holder gives keep and a conflict comment', () => {
  const holder = conflicted({ number: 180 });
  const decision = decide(
    input({ event: workflowDispatch(), labelledPrs: [holder], deployed: deployedPr(holder) }),
  );

  assert.deepStrictEqual(decision, {
    target: KEEP,
    removeLabels: [],
    comments: [{ pr: 180, state: 'conflict', data: { deployed: true, headSha: 'head180' } }],
    released: null,
  });
});

test('dispatch keeps a conflicted holder although an earlier merge commit still fits its head', () => {
  const holder = pr({ number: 180, mergeable: false });
  const decision = decide(
    input({ event: workflowDispatch(), labelledPrs: [holder], deployed: deployedPr(holder) }),
  );

  assert.deepStrictEqual(decision, {
    target: KEEP,
    removeLabels: [],
    comments: [{ pr: 180, state: 'conflict', data: { deployed: true, headSha: 'head180' } }],
    released: null,
  });
});

test('conflicted PR does not take a free slot although an earlier merge commit still fits its head', () => {
  const decision = decide(
    input({
      event: pullRequest('synchronize', 180),
      labelledPrs: [pr({ number: 180, mergeable: false })],
      deployed: deployedMain(),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: KEEP,
    removeLabels: [],
    comments: [{ pr: 180, state: 'conflict', data: { deployed: false, headSha: 'head180' } }],
    released: null,
  });
});

test('current holder that is conflicted gives keep without a comment outside workflow_dispatch', () => {
  const holder = conflicted({ number: 180 });

  for (const event of [pullRequest('unlabeled', 170, false), sweep('push'), sweep('schedule')]) {
    const decision = decide(
      input({ event, labelledPrs: [holder], deployed: deployedPr(holder) }),
    );

    assert.deepStrictEqual(decision, { target: KEEP, ...nothingElse }, event.name);
  }
});

test("another PR's unlabel with a holder one push behind builds the holder", () => {
  const holder = pr({ number: 180, headSha: 'new180' });
  const decision = decide(
    input({
      event: pullRequest('unlabeled', 170, false),
      labelledPrs: [holder],
      deployed: deployedPr(holder, { headSha: 'old180' }),
    }),
  );

  assert.deepStrictEqual(decision, { target: buildOf(holder), ...nothingElse });
});

test("another PR's unlabel with a holder one push behind and unknown mergeability throws", () => {
  const holder = unknown({ number: 180, headSha: 'new180' });

  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('unlabeled', 170, false),
          labelledPrs: [holder],
          deployed: deployedPr(holder, { headSha: 'old180' }),
        }),
      ),
    /#180/,
  );
});

test('only conflicted labelled PRs while main is deployed gives keep and comments on the conflicts', () => {
  const decision = decide(
    input({
      event: pullRequest('unlabeled', 170, false),
      labelledPrs: [conflicted({ number: 180 })],
      deployed: deployedMain(),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: KEEP,
    removeLabels: [],
    comments: [{ pr: 180, state: 'conflict', data: { deployed: false, headSha: 'head180' } }],
    released: null,
  });
});

test('deployed PR that is no longer eligible is released and loses the label', () => {
  const retargeted = pr({ number: 180, baseRef: 'release' });
  const decision = decide(
    input({
      event: pullRequest('synchronize', 180),
      labelledPrs: [retargeted],
      deployed: deployedPr(retargeted),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: MAIN,
    removeLabels: [{ pr: 180, reason: 'not-eligible' }],
    comments: [{ pr: 180, state: 'not-eligible', data: {} }],
    released: { pr: 180 },
  });
});

test('main deployment is told from a PR deployment by its kind', () => {
  const labelled = pr({ number: 180 });
  const decision = decide(
    input({
      event: pullRequest('labeled', 180),
      labelledPrs: [labelled],
      deployed: { ...deployedMain(), pr: 180, headSha: 'head180' },
    }),
  );

  assert.deepStrictEqual(decision, { target: buildOf(labelled), ...nothingElse });
});

function assertUnreadPr(overrides) {
  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('labeled', 180),
          labelledPrs: [pr({ number: 180, ...overrides })],
          deployed: deployedMain(),
        }),
      ),
    /#180/,
  );
}

test('PR whose repository ids are both missing throws', () => {
  assertUnreadPr({ headRepoId: null, baseRepoId: null });
});

test('PR whose repository ids are both undefined throws', () => {
  assertUnreadPr({ headRepoId: undefined, baseRepoId: undefined });
});

test('PR whose repository ids are equal but not numbers throws', () => {
  assertUnreadPr({ headRepoId: '1', baseRepoId: '1' });
});

test('PR whose repository ids are equal but not whole numbers throws', () => {
  assertUnreadPr({ headRepoId: 1.5, baseRepoId: 1.5 });
});

test('PR without a base repository id throws although its head repository is known', () => {
  assertUnreadPr({ baseRepoId: undefined });
  assertUnreadPr({ baseRepoId: null });
  assertUnreadPr({ baseRepoId: '1' });
});

test('PR without a base ref throws', () => {
  assertUnreadPr({ baseRef: undefined });
  assertUnreadPr({ baseRef: null });
  assertUnreadPr({ baseRef: '' });
  assertUnreadPr({ baseRef: 7 });
});

test('PR from a fork whose base was not read throws instead of losing the label', () => {
  assertUnreadPr({ headRepoId: 2, baseRef: undefined });
  assertUnreadPr({ headRepoId: null, baseRepoId: undefined });
});

test('PR whose head repository id is not a number is not eligible when its base was read', () => {
  assertNotEligible({ headRepoId: '1' });
  assertNotEligible({ headRepoId: undefined });
});

test('deployed holder without a base ref throws and never gives main', () => {
  const holder = pr({ number: 180 });

  for (const event of [
    pullRequest('synchronize', 180),
    pullRequest('unlabeled', 170, false),
    workflowDispatch(),
    sweep('push'),
    sweep('schedule'),
  ]) {
    assertRetry(
      () =>
        decide(
          input({
            event,
            labelledPrs: [{ ...holder, baseRef: undefined }],
            deployed: deployedPr(holder),
          }),
        ),
      /#180/,
    );
  }
});

test('base that was not read throws even when the holder is already decided', () => {
  const holder = pr({ number: 180 });

  for (const overrides of [{ baseRepoId: undefined }, { baseRef: '' }]) {
    assertRetry(
      () =>
        decide(
          input({
            event: pullRequest('labeled', 190),
            labelledPrs: [holder, pr({ number: 190, labelledAt: YOUNGER, ...overrides })],
            deployed: deployedPr(holder),
          }),
        ),
      /#190/,
    );
  }
});

test('labelled PR without a label time throws', () => {
  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('labeled', 180),
          labelledPrs: [pr({ number: 180, labelledAt: null })],
          deployed: deployedMain(),
        }),
      ),
    /#180/,
  );
});

test('label time that cannot be read throws even when the holder is already decided', () => {
  const holder = pr({ number: 180 });

  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('labeled', 190),
          labelledPrs: [holder, pr({ number: 190, labelledAt: 'i går' })],
          deployed: deployedPr(holder),
        }),
      ),
    /#190/,
  );
});

test('missing label time throws for a PR that is not eligible too', () => {
  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('labeled', 180),
          labelledPrs: [pr({ number: 180, headRepoId: 2, labelledAt: null })],
          deployed: deployedMain(),
        }),
      ),
    /#180/,
  );
});

test('PR from an organization account is not eligible', () => {
  assertNotEligible({ authorType: 'Organization' });
});

test('labelled PR without an author type throws', () => {
  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('labeled', 180),
          labelledPrs: [pr({ number: 180, authorType: undefined })],
          deployed: deployedMain(),
        }),
      ),
    /#180/,
  );
});

test('author type that is not text throws even when the holder is already decided', () => {
  const holder = pr({ number: 180 });

  assertRetry(
    () =>
      decide(
        input({
          event: pullRequest('labeled', 190),
          labelledPrs: [holder, pr({ number: 190, labelledAt: YOUNGER, authorType: null })],
          deployed: deployedPr(holder),
        }),
      ),
    /#190/,
  );
});

function assertBadLabelFlag(fn) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof StagingStateError, `expected a StagingStateError, got ${error}`);
    assert.match(error.message, /eventSaysLabelled/);
    return true;
  });
}

test('pull_request event without the label flag throws instead of releasing a slot in use', () => {
  const holder = pr({ number: 180 });

  assertBadLabelFlag(() =>
    decide(
      input({
        event: { name: 'pull_request', action: 'synchronize', prNumber: 180 },
        labelledPrs: [],
        deployed: deployedPr(holder),
      }),
    ),
  );
});

test('release event without the label flag throws', () => {
  assertBadLabelFlag(() =>
    decide(
      input({
        event: { name: 'pull_request', action: 'closed', prNumber: 180 },
        deployed: deployedPr(pr({ number: 180 })),
      }),
    ),
  );
});

test('sweep without the label flag throws', () => {
  for (const name of SWEEPS) {
    assertBadLabelFlag(() =>
      decide(
        input({
          event: { name, action: null, prNumber: null },
          deployed: deployedPr(pr({ number: 180 })),
        }),
      ),
    );
  }
});

test('label flag that is not a boolean throws', () => {
  assertBadLabelFlag(() =>
    decide(
      input({
        event: pullRequest('labeled', 180, 'true'),
        labelledPrs: [pr({ number: 180 })],
        deployed: deployedMain(),
      }),
    ),
  );
});

test('equal label times fall back to the lowest PR number', () => {
  const lowest = pr({ number: 180, labelledAt: OLDER });
  const decision = decide(
    input({
      event: pullRequest('labeled', 190),
      labelledPrs: [pr({ number: 190, labelledAt: OLDER }), lowest],
      deployed: deployedMain(),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: buildOf(lowest),
    removeLabels: [refusal(190, lowest)],
    comments: [refusedComment(190, lowest)],
    released: null,
  });
});

test('label times are compared as instants, not as text', () => {
  const oldest = pr({ number: 190, labelledAt: '2026-11-20T09:30:00+02:00' });
  const decision = decide(
    input({
      event: pullRequest('labeled', 190),
      labelledPrs: [pr({ number: 180, labelledAt: '2026-11-20T08:00:00Z' }), oldest],
      deployed: deployedMain(),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: buildOf(oldest),
    removeLabels: [refusal(180, oldest)],
    comments: [refusedComment(180, oldest)],
    released: null,
  });
});

test('label removals and comments come sorted by PR number', () => {
  const holder = pr({ number: 190, labelledAt: OLDER });
  const decision = decide(
    input({
      event: pullRequest('labeled', 185),
      labelledPrs: [
        pr({ number: 200, labelledAt: YOUNGEST, authorType: 'Bot' }),
        holder,
        pr({ number: 185, labelledAt: YOUNGER }),
        pr({ number: 180, labelledAt: YOUNGER, headRepoId: 2 }),
      ],
      deployed: deployedPr(holder),
    }),
  );

  assert.deepStrictEqual(decision, {
    target: KEEP,
    removeLabels: [
      { pr: 180, reason: 'not-eligible' },
      { pr: 185, reason: 'held', holder: 190 },
      { pr: 200, reason: 'not-eligible' },
    ],
    comments: [
      { pr: 180, state: 'not-eligible', data: {} },
      { pr: 185, state: 'refused', data: { holder: 190, holderLabelledAt: OLDER } },
      { pr: 200, state: 'not-eligible', data: {} },
    ],
    released: null,
  });
});

test('pull_request event that does not say the PR is labelled needs no entry in the list', () => {
  const holder = pr({ number: 180 });
  const decision = decide(
    input({
      event: pullRequest('synchronize', 190, false),
      labelledPrs: [holder],
      deployed: deployedPr(holder),
    }),
  );

  assert.deepStrictEqual(decision, { target: KEEP, ...nothingElse });
});

for (const [name, action] of [
  ['pull_request_target', 'labeled'],
  ['pull_request_target', 'unlabeled'],
  ['pull_request_target', 'closed'],
  ['merge_group', 'checks_requested'],
  ['issue_comment', 'created'],
]) {
  test(`unknown event ${name} ${action} throws`, () => {
    for (const eventSaysLabelled of [true, false]) {
      assert.throws(
        () =>
          decide(
            input({
              event: { name, action, prNumber: 180, eventSaysLabelled },
              labelledPrs: [pr({ number: 180 })],
              deployed: deployedMain(),
            }),
          ),
        (error) => {
          assert.ok(error instanceof StagingStateError);
          assert.match(error.message, /ukjent event/);
          assert.match(error.message, new RegExp(name));
          assert.doesNotMatch(error.message, /prøv igjen/);
          return true;
        },
      );
    }
  });
}

for (const name of SWEEPS) {
  const sweepOf = (labelledPrs, deployed) =>
    decide(input({ event: sweep(name), labelledPrs, deployed }));
  const onStaging = () => deployedPr(pr({ number: 1 }));

  test(`${name} sweep keeps a current holder`, () => {
    const decision = sweepOf([pr({ number: 1 })], onStaging());

    assert.deepStrictEqual(decision, { target: KEEP, ...nothingElse });
  });

  test(`${name} sweep keeps a holder that is one push behind`, () => {
    const decision = sweepOf([pr({ number: 1, headSha: 'new' })], onStaging());

    assert.notEqual(decision.target.kind, 'pr');
    assert.deepStrictEqual(decision, { target: KEEP, ...nothingElse });
  });

  test(`${name} sweep keeps when the merge of the holder is unknown`, () => {
    const decision = sweepOf([unknown({ number: 1, headSha: 'new' })], onStaging());

    assert.deepStrictEqual(decision, { target: KEEP, ...nothingElse });
  });

  test(`${name} sweep comments a conflicted holder that moved`, () => {
    const decision = sweepOf([conflicted({ number: 1, headSha: 'new' })], onStaging());

    assert.deepStrictEqual(decision, {
      target: KEEP,
      removeLabels: [],
      comments: [{ pr: 1, state: 'conflict', data: { deployed: true, headSha: 'head1' } }],
      released: null,
    });
  });

  test(`${name} sweep releases when the deployed PR has left`, () => {
    const decision = sweepOf([], onStaging());

    assert.deepStrictEqual(decision, {
      target: MAIN,
      removeLabels: [],
      comments: [],
      released: { pr: 1 },
    });
  });

  test(`${name} sweep releases to main although another PR waits`, () => {
    for (const waiting of [
      [pr({ number: 2 })],
      [unknown({ number: 2 })],
      [pr({ number: 2 }), pr({ number: 3, labelledAt: YOUNGER })],
    ]) {
      const decision = sweepOf(waiting, onStaging());

      assert.deepStrictEqual(decision, {
        target: MAIN,
        removeLabels: [],
        comments: [],
        released: { pr: 1 },
      });
    }
  });

  test(`${name} sweep releases a deployed PR that still has the label but is no longer eligible`, () => {
    const decision = sweepOf(
      [pr({ number: 1, baseRef: 'other' }), pr({ number: 2, labelledAt: YOUNGER })],
      onStaging(),
    );

    assert.deepStrictEqual(decision, {
      target: MAIN,
      removeLabels: [{ pr: 1, reason: 'not-eligible' }],
      comments: [{ pr: 1, state: 'not-eligible', data: {} }],
      released: { pr: 1 },
    });
  });

  test(`${name} sweep deploys main when nothing is deployed`, () => {
    for (const labelledPrs of [
      [],
      [pr({ number: 2 })],
      [unknown({ number: 2 })],
      [pr({ number: 2 }), pr({ number: 3, labelledAt: YOUNGER })],
    ]) {
      const decision = sweepOf(labelledPrs, null);

      assert.deepStrictEqual(decision, { target: MAIN, ...nothingElse });
    }
  });

  test(`${name} sweep keeps main when a labelled PR is unbuilt`, () => {
    const decision = sweepOf([pr({ number: 2 })], deployedMain());

    assert.deepStrictEqual(decision, { target: KEEP, ...nothingElse });
  });

  test(`${name} sweep keeps idle main`, () => {
    const decision = sweepOf([], deployedMain());

    assert.deepStrictEqual(decision, { target: KEEP, ...nothingElse });
  });

  test(`${name} sweep refuses against the deployed holder`, () => {
    const holder = pr({ number: 1 });
    const decision = sweepOf([holder, pr({ number: 2, labelledAt: YOUNGER })], onStaging());

    assert.deepStrictEqual(decision, {
      target: KEEP,
      removeLabels: [{ pr: 2, reason: 'held', holder: 1 }],
      comments: [refusedComment(2, holder)],
      released: null,
    });
  });

  test(`${name} sweep refuses against the deployed holder whatever GitHub says about its merge`, () => {
    const toldOfConflict = { pr: 1, state: 'conflict', data: { deployed: true, headSha: 'head1' } };
    const holders = [
      { holder: unknown({ number: 1 }), holderComments: [] },
      { holder: conflicted({ number: 1 }), holderComments: [] },
      { holder: unknown({ number: 1, headSha: 'new' }), holderComments: [] },
      { holder: conflicted({ number: 1, headSha: 'new' }), holderComments: [toldOfConflict] },
    ];

    for (const { holder, holderComments } of holders) {
      for (const second of [pr, conflicted, unknown]) {
        const decision = sweepOf([second({ number: 2, labelledAt: YOUNGER }), holder], onStaging());

        assert.deepStrictEqual(decision, {
          target: KEEP,
          removeLabels: [{ pr: 2, reason: 'held', holder: 1 }],
          comments: [...holderComments, refusedComment(2, holder)],
          released: null,
        });
      }
    }
  });

  test(`${name} sweep refuses against a deployed holder that is one push behind`, () => {
    const holder = pr({ number: 1, headSha: 'new' });
    const decision = sweepOf([pr({ number: 2, labelledAt: YOUNGER }), holder], onStaging());

    assert.deepStrictEqual(decision, {
      target: KEEP,
      removeLabels: [refusal(2, holder)],
      comments: [refusedComment(2, holder)],
      released: null,
    });
  });

  test(`${name} sweep refuses nobody for an undeployed holder`, () => {
    const decision = sweepOf(
      [unknown({ number: 1 }), pr({ number: 2, labelledAt: YOUNGER })],
      deployedMain(),
    );

    assert.deepStrictEqual(decision, { target: KEEP, ...nothingElse });
  });

  test(`${name} sweep writes the conflict comment on a free slot`, () => {
    const decision = sweepOf([conflicted({ number: 1 })], deployedMain());

    assert.deepStrictEqual(decision, {
      target: KEEP,
      removeLabels: [],
      comments: [{ pr: 1, state: 'conflict', data: { deployed: false, headSha: 'head1' } }],
      released: null,
    });
  });

  test(`${name} sweep removes a not-eligible label`, () => {
    const decision = sweepOf([pr({ number: 1, authorType: 'Bot' })], deployedMain());

    assert.deepStrictEqual(decision, {
      target: KEEP,
      removeLabels: [{ pr: 1, reason: 'not-eligible' }],
      comments: [{ pr: 1, state: 'not-eligible', data: {} }],
      released: null,
    });
  });

  test(`${name} sweep still fails on an unreadable field`, () => {
    assertRetry(() => sweepOf([pr({ number: 1, labelledAt: 'x' })], deployedMain()), /#1/);
    assertRetry(() => sweepOf([pr({ number: 1, authorType: undefined })], onStaging()), /#1/);
    assertRetry(() => sweepOf([pr({ number: 1, baseRepoId: null })], null), /#1/);
  });
}

test('no decision has a dispatch key', () => {
  const waiting = pr({ number: 190 });
  const decisions = [
    decide(input({ event: sweep('push'), labelledPrs: [waiting], deployed: deployedMain() })),
    decide(input({ event: sweep('schedule'), deployed: deployedPr(pr({ number: 180 })) })),
    decide(
      input({
        event: pullRequest('unlabeled', 180, false),
        labelledPrs: [waiting],
        deployed: deployedPr(pr({ number: 180 })),
      }),
    ),
    decide(input({ event: workflowDispatch(), labelledPrs: [waiting], deployed: deployedMain() })),
  ];

  assert.deepStrictEqual(
    decisions.map((decision) => decision.target.kind),
    ['keep', 'main', 'pr', 'pr'],
  );
  for (const decision of decisions) {
    assert.ok(!('dispatch' in decision));
    assert.deepStrictEqual(Object.keys(decision).sort(), [
      'comments',
      'released',
      'removeLabels',
      'target',
    ]);
  }
});

test('every decision deploys, fails, or keeps only a correct or conflicted state or one a sweep may leave behind', () => {
  const HOLDER = 180;
  const holderOnStaging = (overrides) => deployedPr(pr({ number: HOLDER }), overrides);
  const RETRY = 'retry';
  const showsMain = { kind: 'main' };
  const shows = (number) => ({ kind: 'pr', pr: number });
  const SWEEP_MAIN = 'main';
  const SWEEP_CURRENT = 'keepCurrent';
  const SWEEP_CONFLICTED = 'keepConflicted';
  const SWEEP_BEHIND = 'keepHolderBehind';
  const SWEEP_UNBUILT = 'keepUnbuiltOnMain';
  const SWEEP_UNJUDGED = 'keepUnjudgedOnMain';

  const states = [
    {
      name: 'nothing deployed, nothing labelled',
      deployed: null,
      labelledPrs: [],
      want: showsMain,
      sweep: SWEEP_MAIN,
    },
    {
      name: 'main deployed, nothing labelled',
      deployed: deployedMain(),
      labelledPrs: [],
      want: showsMain,
      current: true,
      sweep: SWEEP_CURRENT,
    },
    {
      name: 'holder current',
      deployed: holderOnStaging(),
      labelledPrs: [pr({ number: HOLDER })],
      trigger: HOLDER,
      want: shows(HOLDER),
      current: true,
      sweep: SWEEP_CURRENT,
    },
    {
      name: 'holder one push behind',
      deployed: holderOnStaging({ headSha: 'old180' }),
      labelledPrs: [pr({ number: HOLDER })],
      trigger: HOLDER,
      want: shows(HOLDER),
      sweep: SWEEP_BEHIND,
    },
    {
      name: 'holder one push behind and conflicted',
      deployed: holderOnStaging({ headSha: 'old180' }),
      labelledPrs: [conflicted({ number: HOLDER })],
      trigger: HOLDER,
      want: shows(HOLDER),
      holderConflicted: true,
      sweep: SWEEP_CONFLICTED,
    },
    {
      name: 'holder one push behind and unknown',
      deployed: holderOnStaging({ headSha: 'old180' }),
      labelledPrs: [unknown({ number: HOLDER })],
      trigger: HOLDER,
      want: RETRY,
      sweep: SWEEP_BEHIND,
    },
    {
      name: 'holder current but unknown',
      deployed: holderOnStaging(),
      labelledPrs: [unknown({ number: HOLDER })],
      trigger: HOLDER,
      want: shows(HOLDER),
      current: true,
      wantOnDispatch: RETRY,
      sweep: SWEEP_CURRENT,
    },
    {
      name: 'deployed PR released, nothing labelled',
      deployed: holderOnStaging(),
      labelledPrs: [],
      want: showsMain,
      sweep: SWEEP_MAIN,
    },
    {
      name: 'main deployed, a fork PR labelled first and a buildable PR waiting',
      deployed: deployedMain(),
      labelledPrs: [
        pr({ number: 150, labelledAt: OLDER, headRepoId: 2 }),
        pr({ number: 190, labelledAt: YOUNGER }),
      ],
      trigger: 190,
      want: shows(190),
      sweep: SWEEP_UNBUILT,
    },
  ];

  const make = { buildable: pr, conflicted, unknown };
  const waiting = (kinds) =>
    kinds.map((kind, index) =>
      make[kind]({ number: 190 + 10 * index, labelledAt: [YOUNGER, YOUNGEST][index] }),
    );

  const waitingLists = [
    { kinds: ['buildable'], want: shows(190), sweepOnMain: SWEEP_UNBUILT },
    { kinds: ['conflicted'], want: showsMain, sweepOnMain: SWEEP_CURRENT },
    { kinds: ['unknown'], want: RETRY, sweepOnMain: SWEEP_UNJUDGED },
    { kinds: ['buildable', 'buildable'], want: shows(190), sweepOnMain: SWEEP_UNBUILT },
    { kinds: ['buildable', 'conflicted'], want: shows(190), sweepOnMain: SWEEP_UNBUILT },
    { kinds: ['buildable', 'unknown'], want: shows(190), sweepOnMain: SWEEP_UNBUILT },
    { kinds: ['conflicted', 'buildable'], want: shows(200), sweepOnMain: SWEEP_UNBUILT },
    { kinds: ['conflicted', 'conflicted'], want: showsMain, sweepOnMain: SWEEP_CURRENT },
    { kinds: ['conflicted', 'unknown'], want: RETRY, sweepOnMain: SWEEP_UNJUDGED },
    { kinds: ['unknown', 'buildable'], want: RETRY, sweepOnMain: SWEEP_UNJUDGED },
    { kinds: ['unknown', 'conflicted'], want: RETRY, sweepOnMain: SWEEP_UNJUDGED },
    { kinds: ['unknown', 'unknown'], want: RETRY, sweepOnMain: SWEEP_UNJUDGED },
  ];
  const freeSlots = [
    { name: 'nothing deployed', deployed: null, mainIsCurrent: false, sweepBuildsMain: true },
    { name: 'main deployed', deployed: deployedMain(), mainIsCurrent: true, sweepBuildsMain: false },
    {
      name: 'deployed PR released',
      deployed: holderOnStaging(),
      mainIsCurrent: false,
      sweepBuildsMain: true,
    },
  ];
  for (const slot of freeSlots) {
    for (const { kinds, want, sweepOnMain } of waitingLists) {
      states.push({
        name: `${slot.name}, waiting: ${kinds.join(' then ')}`,
        deployed: slot.deployed,
        labelledPrs: waiting(kinds).reverse(),
        trigger: 190,
        want,
        current: want === showsMain && slot.mainIsCurrent,
        sweep: slot.sweepBuildsMain ? SWEEP_MAIN : sweepOnMain,
      });
    }
  }
  for (const { kinds } of waitingLists) {
    states.push({
      name: `holder current, waiting: ${kinds.join(' then ')}`,
      deployed: holderOnStaging(),
      labelledPrs: [...waiting(kinds), pr({ number: HOLDER, labelledAt: OLDER })],
      trigger: 190,
      want: shows(HOLDER),
      current: true,
      sweep: SWEEP_CURRENT,
    });
  }

  const eventsFor = (state) => [
    pullRequest('labeled', state.trigger ?? 190),
    pullRequest('synchronize', state.trigger ?? 190),
    pullRequest('reopened', state.trigger ?? 190),
    pullRequest('unlabeled', 170, false),
    pullRequest('closed', 170, false),
    workflowDispatch(),
    sweep('push'),
    sweep('schedule'),
  ];

  const seen = { throws: 0, pr: 0, main: 0, keepCurrent: 0, keepConflicted: 0 };
  for (const name of SWEEPS) {
    for (const outcome of [
      SWEEP_MAIN,
      SWEEP_CURRENT,
      SWEEP_CONFLICTED,
      SWEEP_BEHIND,
      SWEEP_UNBUILT,
      SWEEP_UNJUDGED,
    ]) {
      seen[`${name} ${outcome}`] = 0;
    }
  }
  let checked = 0;

  for (const state of states) {
    const deployedNumber = state.deployed?.kind === 'pr' ? state.deployed.pr : null;
    const labelledNumbers = state.labelledPrs.map((labelled) => labelled.number);
    const holderDeployed = labelledNumbers.includes(deployedNumber);
    const refusedByDeployedHolder = holderDeployed
      ? labelledNumbers.filter((number) => number !== deployedNumber).sort((a, b) => a - b)
      : [];

    for (const event of eventsFor(state)) {
      const label = `${state.name} / ${event.name}:${event.action}`;
      const isDispatch = event.name === 'workflow_dispatch';
      const isSweep = SWEEPS.includes(event.name);
      const want = isDispatch && state.wantOnDispatch ? state.wantOnDispatch : state.want;
      const triggerMissing =
        event.name === 'pull_request' &&
        event.eventSaysLabelled &&
        !state.labelledPrs.some((labelled) => labelled.number === event.prNumber);
      checked += 1;

      let decision;
      try {
        decision = decide(
          input({ event, labelledPrs: state.labelledPrs, deployed: state.deployed }),
        );
      } catch (error) {
        assert.ok(error instanceof StagingStateError, `${label}: threw ${error}`);
        assert.ok(!isSweep, `${label}: a sweep failed on a state it can read`);
        assert.ok(want === RETRY || triggerMissing, `${label}: failed although it could decide`);
        seen.throws += 1;
        continue;
      }

      const { target } = decision;
      assert.ok(!('dispatch' in decision), `${label}: asked for a new run`);

      if (isSweep) {
        assert.notEqual(target.kind, 'pr', `${label}: a sweep built PR code`);
        assert.deepStrictEqual(
          decision.removeLabels
            .filter((removal) => removal.reason === 'held')
            .map((removal) => removal.pr),
          refusedByDeployedHolder,
          `${label}: a sweep may only refuse against a holder that is deployed`,
        );
        assert.deepStrictEqual(
          decision.comments
            .filter((comment) => comment.state === 'refused')
            .map((comment) => comment.pr),
          refusedByDeployedHolder,
          `${label}: a sweep may only refuse against a holder that is deployed`,
        );

        if (target.kind === 'main') {
          assert.equal(state.sweep, SWEEP_MAIN, `${label}: a sweep put main on a slot that is not free`);
          assert.ok(!holderDeployed, `${label}: a sweep put main on a slot whose holder is deployed`);
          assert.notEqual(state.deployed?.kind, 'main', `${label}: a sweep rebuilt main`);
          assert.deepStrictEqual(
            decision.released,
            deployedNumber === null ? null : { pr: deployedNumber },
            label,
          );
        } else {
          assert.deepStrictEqual(target, KEEP, label);
          assert.notEqual(state.sweep, SWEEP_MAIN, `${label}: a sweep kept a slot nobody holds`);
          assert.equal(decision.released, null, label);
          const tellsHolder = decision.comments.some(
            (comment) =>
              comment.pr === HOLDER && comment.state === 'conflict' && comment.data.deployed === true,
          );

          if (state.sweep === SWEEP_CONFLICTED) {
            assert.ok(state.holderConflicted, label);
            assert.ok(tellsHolder, `${label}: kept a conflicted holder without telling it`);
          } else if (state.sweep === SWEEP_CURRENT) {
            assert.ok(state.current, `${label}: kept a staging that shows the wrong thing`);
            assert.ok(!tellsHolder, label);
          } else if (state.sweep === SWEEP_BEHIND) {
            const holder = state.labelledPrs.find((labelled) => labelled.number === deployedNumber);
            assert.notEqual(holder.headSha, state.deployed.headSha, label);
            assert.deepStrictEqual(decision.removeLabels, [], label);
            assert.deepStrictEqual(decision.comments, [], label);
          } else if (state.sweep === SWEEP_UNBUILT) {
            assert.equal(state.deployed.kind, 'main', label);
            assert.equal(want.kind, 'pr', `${label}: kept main although no buildable PR waits`);
          } else {
            assert.equal(state.sweep, SWEEP_UNJUDGED, label);
            assert.equal(state.deployed.kind, 'main', label);
            assert.equal(want, RETRY, label);
            assert.deepStrictEqual(decision.removeLabels, [], label);
            assert.deepStrictEqual(decision.comments, [], label);
          }
        }
        seen[`${event.name} ${state.sweep}`] += 1;
        continue;
      }

      assert.ok(want !== RETRY && !triggerMissing, `${label}: decided on a state it cannot know`);

      if (target.kind === 'pr') {
        assert.deepStrictEqual(shows(target.pr), want, `${label}: built the wrong PR`);
        const built = state.labelledPrs.find((labelled) => labelled.number === target.pr);
        assert.equal(built.headRepoId, built.baseRepoId, `${label}: built a fork`);
        assert.equal(built.mergeable, true, label);
        assert.equal(built.mergeParents[1], built.headSha, label);
        assert.equal(target.headSha, built.headSha, label);
        assert.equal(target.mergeSha, built.mergeSha, label);
        seen.pr += 1;
      } else if (target.kind === 'main') {
        assert.deepStrictEqual(want, showsMain, `${label}: put main on a slot that is taken`);
        seen.main += 1;
      } else if (state.holderConflicted) {
        assert.deepStrictEqual(target, KEEP, label);
        assert.ok(
          decision.comments.some(
            (comment) => comment.pr === HOLDER && comment.state === 'conflict',
          ),
          `${label}: kept a conflicted holder without telling it`,
        );
        seen.keepConflicted += 1;
      } else {
        assert.deepStrictEqual(target, KEEP, label);
        assert.ok(state.current, `${label}: kept a staging that shows the wrong thing`);
        assert.ok(!isDispatch, `${label}: a dispatch must always build`);
        seen.keepCurrent += 1;
      }
    }
  }

  assert.equal(checked, states.length * 8);
  assert.equal(states.length, 9 + 3 * 12 + 12);
  for (const [outcome, count] of Object.entries(seen)) {
    assert.ok(count > 0, `no combination ended in ${outcome}`);
  }
});
