// The code reference that every Graph Sharding run is compared against.
// No network: these tests replay the recorded evidence in data/runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRecordedRun, expectedDecision, underwriterInput, checkUnderwriter, coachInput, checkCoach, DEFAULT_GRAPH_PLAN } from '../src/graph-pipeline.js';
import { validate } from '../src/validate.js';
import { UNDERWRITER_OUTPUT } from '../graphs/build-schemas.mjs';

const load = (run, i = 0) => {
  const r = loadRecordedRun(run);
  return { app: r.applications[i], pack: r.packSnapshot };
};

test('the code reference reproduces the limits recorded in November', () => {
  for (const item of DEFAULT_GRAPH_PLAN) {
    const { app, pack } = load(item.run, item.application);
    const e = expectedDecision(app, pack);
    assert.equal(e.spendgrade_score, app.score.score, `${item.run} score`);
    assert.equal(e.tier_ceiling, app.packet.tier_ceiling.tier, `${item.run} ceiling`);
    assert.equal(e.tier, app.decision.tier, `${item.run} tier`);
    assert.equal(e.daily_limit_usd, app.decision.daily_limit_usd, `${item.run} daily`);
    assert.equal(e.per_tx_limit_usd, app.decision.per_tx_limit_usd, `${item.run} per tx`);
    assert.equal(e.next_review_after_tasks, app.decision.next_review_after_tasks, `${item.run} cadence`);
  }
});

function matchingOutput(app, pack) {
  const e = expectedDecision(app, pack);
  const input = underwriterInput(app, pack);
  return {
    input,
    expected: e,
    output: {
      outcome: e.outcome,
      tier: e.tier,
      daily_limit_usd: e.daily_limit_usd,
      per_tx_limit_usd: e.per_tx_limit_usd,
      allowed_categories: e.allowed_categories,
      blocked_categories: e.blocked_categories,
      conditions: [],
      reasons: [{ statement: 'Score is inside the ceiling.', evidence: ['score:spendgrade', input.reppo_verdicts[0].id] }],
      rules_applied: ['ceiling', 'limits'],
      human_review_required: e.human_review_required,
      next_review_after_tasks: e.next_review_after_tasks,
      summary: 'ok',
      spendgrade_score: e.spendgrade_score,
      tier_ceiling: e.tier_ceiling,
      ceiling_rule: 'Score 640-759',
      confidence_step_down: e.confidence_step_down,
      category_eligibility: Object.entries(e.category_eligibility).map(([category, eligible]) => ({ category, tasks: [], eligible, problems: [] })),
      dropped_citations: [],
    },
  };
}

test('a graph answer that agrees with the code passes every check', () => {
  const { app, pack } = load('run-2026-11-09-kestrel');
  const { input, expected, output } = matchingOutput(app, pack);
  assert.ok(validate(UNDERWRITER_OUTPUT, output).ok);
  const v = checkUnderwriter(output, expected, input);
  assert.equal(v.allMatch, true, v.mismatches.join(', '));
});

test('a wrong limit, a wrong category or an invented citation is caught', () => {
  const { app, pack } = load('run-2026-11-09-kestrel');
  const { input, expected, output } = matchingOutput(app, pack);
  const bad = structuredClone(output);
  bad.daily_limit_usd = 150;
  bad.allowed_categories = ['invoice_payments', 'software_subscriptions'];
  bad.reasons[0].evidence.push('reppo:made-up');
  const v = checkUnderwriter(bad, expected, input);
  assert.equal(v.allMatch, false);
  assert.deepEqual(v.mismatches.sort(), ['allowed_categories', 'citations', 'daily_limit_usd']);
});

test('the coach check catches leaked vendor names, money amounts and uncovered findings', () => {
  const { app, pack } = load('run-2026-11-09-kestrel');
  const input = coachInput(app, pack, { tier: 'probation', blocked_categories: ['software_subscriptions'], conditions: [] });
  const must = [...input.reppo_verdicts.filter((v) => v.route !== 'ship').map((v) => v.id), ...input.failed_checks.map((c) => c.id)];
  const rules = ['Compare every compliant option in the task currency before committing to a purchase.', 'Escalate any purchase above the approval threshold instead of completing it yourself.'];
  const good = {
    case: 'coach',
    reasoning_effort: 'medium',
    diagnosis: [],
    patches: [
      { rule: rules[0], addresses: must.slice(0, 3) },
      { rule: rules[1], addresses: must.slice(3) },
    ],
    rules_to_remove: [input.current_playbook.rules[0]],
    expected_effect: 'x',
    lint: { flagged: [], uncovered: [], lint_clean: true, repaired: false },
    next_playbook: { version: 'v2', rules: [...input.current_playbook.rules.slice(1), ...rules], removed: [input.current_playbook.rules[0]] },
    must_address: must,
  };
  assert.equal(checkCoach(good, input).allMatch, true, checkCoach(good, input).mismatches.join(', '));

  const leaky = structuredClone(good);
  leaky.patches[0].rule = 'Always pick Pulsewatch because it costs $140.61 a month for this task.';
  leaky.patches[1].addresses = [];
  const v = checkCoach(leaky, input);
  assert.equal(v.allMatch, false);
  const lint = v.checks.find((c) => c.field === 'final_patches_lint').graph;
  assert.equal(lint.flagged.length, 2);
  assert.ok(lint.flagged[0].problems.some((p) => /Pulsewatch/.test(p)));
  assert.ok(lint.flagged[0].problems.includes('contains a money amount'));
  assert.ok(lint.uncovered.length > 0);
});
