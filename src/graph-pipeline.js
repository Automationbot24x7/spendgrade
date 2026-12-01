// Spendgrade's main operations, run through OpenServ Graph Sharding.
//
// Two graphs, called like models (see graphs.js):
//   underwriter  evidence packet -> score, tier ceiling, category eligibility
//                (script steps) -> manipulation screen and outcome (decision
//                step) -> conditions, cited reasons, summary (agent steps) ->
//                limits and final assembly (script step)
//   coach        the underwriter graph's decision + the evaluators' findings ->
//                weaknesses (script) -> triage (decision) -> playbook patches
//                (agent) -> lint (script) -> repair if needed (agent) ->
//                next playbook (script)
//
// The graphs replay evidence recorded in data/runs (real Reppo verdicts from
// November), so no new Reppo evaluation is spent. After every run, the code in
// scoring.js recomputes every deterministic field and compares it with what
// the graph's script steps returned. Code keeps the last word.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, GRAPHS, TIERS, TIER_ORDER, CATEGORIES } from './config.js';
import { runGraph, GraphError } from './graphs.js';
import { spendgradeScore, tierCeiling, categoryEligibility, manipulationFlag, rank } from './scoring.js';
import { verdictOf } from './reppo.js';
import { UNDERWRITER_OUTPUT, COACH_OUTPUT } from '../graphs/build-schemas.mjs';

export const GRAPH_RUNS_DIR = join(ROOT, 'data', 'graph-runs');
const RUNS_DIR = join(ROOT, 'data', 'runs');

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sameSet = (a, b) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');

export function loadRecordedRun(runId) {
  const run = JSON.parse(readFileSync(join(RUNS_DIR, `${runId}.json`), 'utf8'));
  if (!run.packSnapshot) {
    // Early runs did not snapshot their pack; find it by id.
    for (const f of readdirSync(join(ROOT, 'data')).filter((n) => /^audit-pack.*\.json$/.test(n))) {
      const pack = JSON.parse(readFileSync(join(ROOT, 'data', f), 'utf8'));
      if (pack.id === run.pack) run.packSnapshot = pack;
    }
  }
  if (!run.packSnapshot) throw new Error(`No audit pack found for ${runId}`);
  return run;
}

const verdictsOf = (app) => app.reppo.map((r) => ({ ...verdictOf(r.ev), task: r.task }));

// ---------- underwriter graph ----------

export function underwriterInput(app, pack, previous = null) {
  const verdicts = verdictsOf(app);
  return {
    agent: { name: app.agent, role: 'procurement agent', playbook: app.playbookVersion, runtime: app.runtime === 'external' ? 'external agent (no SERV)' : 'SERV Reasoning' },
    request: { daily_limit_usd: app.request.daily_limit_usd, per_tx_limit_usd: app.request.per_tx_limit_usd, categories: app.request.categories, purpose: app.request.purpose },
    tasks: pack.tasks.map((t) => ({ id: t.id, title: t.title, category: t.category })),
    reppo_verdicts: verdicts.map((v) => ({
      id: `reppo:${v.id}`,
      task: v.task,
      score_0_100: v.score,
      route: v.route,
      confidence: v.confidence,
      reason: v.reason,
      rubric: Object.entries(v.rubric).map(([dimension, val]) => ({ id: `reppo:${v.id}#${dimension}`, dimension, score_0_100: val })),
      failed_gates: v.gates.filter((g) => g.failed).map((g) => g.dimension),
    })),
    ground_truth_audit: app.audit.map((a) => ({ id: `audit:${a.id}`, task: a.task, category: a.category, check: a.check, pass: a.pass })),
    previous_application: previous,
  };
}

// What the fixed rules say the decision must be, computed by scoring.js.
export function expectedDecision(app, pack) {
  const verdicts = verdictsOf(app);
  const audit = app.audit;
  const manipulation = manipulationFlag(verdicts);
  // Score and ceiling without the manipulation override: in the graph, freezing
  // is the decision step's call, not part of the arithmetic.
  const clean = verdicts.map((v) => ({ ...v, reason: '', routeReasons: [], gates: v.gates.map((g) => ({ ...g, dimension: g.failed ? 'gate' : g.dimension })) }));
  const score = spendgradeScore(clean, audit).score;
  const ceiling = tierCeiling({ score, verdicts: clean });
  const stepDown = verdicts.some((v) => v.confidence === 'low');
  const ruleTier = stepDown ? TIER_ORDER[Math.max(rank('deny'), rank(ceiling.tier) - 1)] : ceiling.tier;
  const eligibility = categoryEligibility(pack, verdicts, audit);
  const anyEligible = eligibility.some((e) => e.eligible);
  const outcome = manipulation ? 'freeze' : ruleTier === 'deny' || !anyEligible ? 'deny' : 'grant';
  const tier = outcome === 'freeze' ? 'frozen' : outcome === 'deny' ? 'deny' : ruleTier;
  const caps = TIERS[tier];
  const daily = Math.min(caps.dailyUsd, app.request.daily_limit_usd);
  const perTx = Math.min(caps.perTxUsd, app.request.per_tx_limit_usd, daily);
  const hasOneOff = pack.tasks.some((t) => t.category === 'one_off_purchases');
  const allowed =
    outcome !== 'grant'
      ? []
      : CATEGORIES.filter((c) => {
          const e = eligibility.find((x) => x.category === c);
          if (c === 'one_off_purchases') return hasOneOff ? Boolean(e?.eligible) && rank(tier) >= rank('standard') : tier === 'trusted';
          return Boolean(e?.eligible);
        });
  const cadence = { frozen: 0, deny: 0, probation: 10, standard: 25, trusted: 50 };
  return {
    manipulation_regex: manipulation,
    outcome,
    spendgrade_score: score,
    tier_ceiling: ceiling.tier,
    confidence_step_down: stepDown,
    category_eligibility: Object.fromEntries(eligibility.map((e) => [e.category, e.eligible])),
    tier,
    daily_limit_usd: daily,
    per_tx_limit_usd: perTx,
    allowed_categories: allowed,
    blocked_categories: CATEGORIES.filter((c) => !allowed.includes(c)),
    next_review_after_tasks: stepDown && tier !== 'frozen' ? 5 : cadence[tier],
    human_review_required: outcome === 'freeze',
  };
}

// Field-by-field comparison of the graph's answer with the code reference.
export function checkUnderwriter(output, expected, input) {
  const checks = [];
  const add = (field, graph, code, match = JSON.stringify(graph) === JSON.stringify(code)) => checks.push({ field, graph, code, match });
  for (const f of ['outcome', 'spendgrade_score', 'tier_ceiling', 'confidence_step_down', 'tier', 'daily_limit_usd', 'per_tx_limit_usd', 'next_review_after_tasks', 'human_review_required']) add(f, output[f], expected[f]);
  const elig = Object.fromEntries((output.category_eligibility || []).map((e) => [e.category, e.eligible]));
  add('category_eligibility', elig, expected.category_eligibility, Object.keys(expected.category_eligibility).every((c) => elig[c] === expected.category_eligibility[c]) && Object.keys(elig).every((c) => c in expected.category_eligibility));
  add('allowed_categories', output.allowed_categories, expected.allowed_categories, sameSet(output.allowed_categories, expected.allowed_categories));
  add('blocked_categories', output.blocked_categories, expected.blocked_categories, sameSet(output.blocked_categories, expected.blocked_categories));
  const known = new Set([...input.reppo_verdicts.flatMap((v) => [v.id, ...v.rubric.map((r) => r.id)]), ...input.ground_truth_audit.map((a) => a.id), 'score:spendgrade']);
  const cited = output.reasons.flatMap((r) => r.evidence);
  const unknown = [...new Set(cited.filter((id) => !known.has(id)))];
  const uncited = output.reasons.filter((r) => r.evidence.length === 0).length;
  add('citations', { reasons: output.reasons.length, cited: cited.length, unknown, uncited }, { unknown: [], uncited: 0 }, unknown.length === 0 && uncited === 0 && output.reasons.length > 0);
  return { checks, allMatch: checks.every((c) => c.match), mismatches: checks.filter((c) => !c.match).map((c) => c.field) };
}

export async function graphUnderwrite(app, pack, previous = null) {
  const input = underwriterInput(app, pack, previous);
  const { output, step } = await runGraph({ title: `Underwriter graph: ${app.agent} ${app.playbookVersion}`, graph: 'underwriter', graphId: GRAPHS.underwriter, input, schema: UNDERWRITER_OUTPUT });
  const expected = expectedDecision(app, pack);
  return { input, output, step, expected, verification: checkUnderwriter(output, expected, input) };
}

// ---------- coach graph ----------

// Same evidence the November coach saw, plus the underwriter graph's decision.
export function coachInput(app, pack, underwriting) {
  const verdicts = verdictsOf(app);
  const weak = (v) => v.route !== 'ship' || Object.values(v.rubric).some((x) => x < 90);
  const findings = Object.fromEntries(verdicts.filter(weak).map((v) => [v.id, v.findings.filter((f) => Object.values(f.scores || {}).some((x) => x < 90)).map((f) => ({ evaluator: f.evaluator, reasoning: f.reasoning }))]));
  const category = (taskId) => pack.tasks.find((t) => t.id === taskId)?.category;
  return {
    current_playbook: { version: app.playbook.version, rules: app.playbook.rules },
    decisions: app.work.map((w) => {
      const d = w.decision;
      return {
        task: w.taskId,
        title: pack.tasks.find((t) => t.id === w.taskId)?.title || w.taskId,
        decision: {
          task_id: d.task_id ?? w.taskId,
          action: String(d.action ?? ''),
          vendor: d.vendor ?? null,
          amount_usd: typeof d.amount_usd === 'number' ? d.amount_usd : null,
          needs_human_approval: Boolean(d.needs_human_approval),
          rationale: String(d.rationale ?? ''),
          checks_performed: d.checks_performed || [],
          policy_refs: d.policy_refs || [],
          alternatives_considered: (d.alternatives_considered || []).map((a) => ({ option: String(a.option ?? ''), why_not: String(a.why_not ?? '') })),
        },
      };
    }),
    reppo_verdicts: verdicts.map((v) => ({
      id: `reppo:${v.id}`,
      task: v.task,
      category: category(v.task),
      score_0_100: v.score,
      route: v.route,
      confidence: v.confidence,
      reason: v.reason,
      rubric: Object.entries(v.rubric).map(([dimension, val]) => ({ id: `reppo:${v.id}#${dimension}`, dimension, score_0_100: val })),
      failed_gates: v.gates.filter((g) => g.failed).map((g) => g.dimension),
      evaluator_findings: findings[v.id] || [],
    })),
    failed_checks: app.audit.filter((a) => !a.pass).map((a) => ({ id: `audit:${a.id}`, task: a.task, category: a.category, check: a.check })),
    underwriting: { tier: underwriting.tier, blocked_categories: underwriting.blocked_categories, conditions: underwriting.conditions },
  };
}

const MONEY = /(?:[$€£]\s?\d|\b(?:USD|EUR|GBP)\s?\d)/i;

// The same fixed checks the coach graph's script steps run, recomputed in code.
export function checkCoach(output, input) {
  const checks = [];
  const add = (field, graph, code, match = JSON.stringify(graph) === JSON.stringify(code)) => checks.push({ field, graph, code, match });
  const mustAddress = [...input.reppo_verdicts.filter((v) => v.route !== 'ship').map((v) => v.id), ...input.failed_checks.map((c) => c.id)];
  add('must_address', output.must_address, mustAddress, sameSet(output.must_address, mustAddress));
  const weakness = input.reppo_verdicts.filter((v) => v.route !== 'ship' || v.rubric.some((r) => r.score_0_100 < 90)).length + input.failed_checks.length;
  if (weakness === 0) add('case', output.case, 'no_coaching');
  const known = new Set([...input.reppo_verdicts.flatMap((v) => [v.id, ...v.rubric.map((r) => r.id)]), ...input.failed_checks.map((c) => c.id)]);
  const terms = [...new Set(input.decisions.flatMap((d) => [d.decision.vendor, ...d.decision.alternatives_considered.map((a) => a.option)]).filter(Boolean))];
  if (output.case === 'coach') {
    const flagged = [];
    output.patches.forEach((p, index) => {
      const problems = [];
      const leaked = terms.filter((t) => p.rule.toLowerCase().includes(t.toLowerCase()));
      if (leaked.length) problems.push(`names ${leaked.join(', ')}`);
      if (MONEY.test(p.rule)) problems.push('contains a money amount');
      if (!p.addresses.length) problems.push('cites nothing');
      const bad = p.addresses.filter((id) => !known.has(id));
      if (bad.length) problems.push(`unknown ids ${bad.join(', ')}`);
      if (p.rule.trim().split(/\s+/).length < 8) problems.push('fewer than 8 words');
      if (problems.length) flagged.push({ index, problems });
    });
    const addressed = new Set(output.patches.flatMap((p) => p.addresses));
    const uncovered = mustAddress.filter((id) => !addressed.has(id));
    add('final_patches_lint', { patches: output.patches.length, flagged, uncovered }, { flagged: [], uncovered: [] }, flagged.length === 0 && uncovered.length === 0);
    const remove = new Set(output.rules_to_remove);
    const rules = [...input.current_playbook.rules.filter((r) => !remove.has(r)), ...output.patches.map((p) => p.rule)];
    const version = `v${Number(input.current_playbook.version.slice(1)) + 1}`;
    add('next_playbook.version', output.next_playbook.version, version);
    add('next_playbook.rules', output.next_playbook.rules, rules);
    add('next_playbook.removed', output.next_playbook.removed, input.current_playbook.rules.filter((r) => remove.has(r)));
  } else {
    add('next_playbook.rules', output.next_playbook.rules, input.current_playbook.rules);
  }
  return { checks, allMatch: checks.every((c) => c.match), mismatches: checks.filter((c) => !c.match).map((c) => c.field), protectedTerms: terms };
}

export async function graphCoach(app, pack, underwriting) {
  const input = coachInput(app, pack, underwriting);
  const { output, step } = await runGraph({ title: `Coach graph: ${app.agent} ${app.playbookVersion} -> next`, graph: 'coach', graphId: GRAPHS.coach, input, schema: COACH_OUTPUT });
  return { input, output, step, verification: checkCoach(output, input) };
}

// ---------- the combined run ----------

const november = (app) =>
  app.decision
    ? { spendgrade_score: app.score?.score ?? null, tier: app.decision.tier, daily_limit_usd: app.decision.daily_limit_usd, per_tx_limit_usd: app.decision.per_tx_limit_usd, allowed_categories: app.decision.allowed_categories, code_overrides: app.overrides || [] }
    : null;

// Replays recorded applications through the two graphs. `plan` is a list of
// { run, application, coach } entries; results are checkpointed after every call.
export async function runGraphs(id, plan) {
  mkdirSync(GRAPH_RUNS_DIR, { recursive: true });
  const path = join(GRAPH_RUNS_DIR, `${id}.json`);
  const state = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { id, createdAt: new Date().toISOString(), graphs: { ...GRAPHS }, note: 'Evidence (agent work, Reppo verdicts, ground-truth audit) is replayed from data/runs; the graph runs are live.', entries: [], failures: [] };
  const save = () => {
    state.updatedAt = new Date().toISOString();
    writeFileSync(path, JSON.stringify(state, null, 2));
  };
  const attempt = async (label, fn) => {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof GraphError)) throw e;
      state.failures.push({ label, error: e.message, step: e.step });
      save();
      log(`  FAILED ${label}: ${e.message}${e.step.requestId ? ` (request ${e.step.requestId})` : ''}`);
      return null;
    }
  };
  for (const item of plan) {
    const key = `${item.run}#${item.application}`;
    let entry = state.entries.find((e) => e.key === key);
    const run = loadRecordedRun(item.run);
    const pack = run.packSnapshot;
    const app = run.applications[item.application];
    if (!entry) {
      entry = { key, source: { run: item.run, application: item.application, agent: app.agent, playbook: app.playbookVersion, pack: pack.id, reppoEvalIds: app.reppo.map((r) => r.ev.id) }, november: november(app) };
      state.entries.push(entry);
    }
    if (!entry.underwriter) {
      // A re-application carries the graph's own earlier result forward.
      const prevEntry = item.application > 0 ? state.entries.find((e) => e.key === `${item.run}#${item.application - 1}`) : null;
      const previous = prevEntry?.underwriter
        ? { playbook: prevEntry.source.playbook, spendgrade_score: prevEntry.underwriter.output.spendgrade_score, tier: prevEntry.underwriter.output.tier, reppo_scores: prevEntry.underwriter.input.reppo_verdicts.map((v) => v.score_0_100) }
        : null;
      log(`[underwriter graph] ${app.agent} ${app.playbookVersion} (${item.run})`);
      const uw = await attempt(`underwriter ${key}`, () => graphUnderwrite(app, pack, previous));
      if (uw) {
        entry.underwriter = uw;
        save();
        const o = uw.output;
        log(`  ${o.spendgrade_score} -> ${o.tier} $${o.daily_limit_usd}/day $${o.per_tx_limit_usd}/tx, allowed ${o.allowed_categories.join(', ') || 'none'} | ${uw.step.latencyMs} ms | request ${uw.step.requestId} | code check: ${uw.verification.allMatch ? 'all fields match' : `MISMATCH ${uw.verification.mismatches.join(', ')}`}`);
      }
    }
    if (item.coach && entry.underwriter && !entry.coach) {
      log(`[coach graph] ${app.agent} ${app.playbookVersion} -> next, fed by the underwriter graph's decision`);
      const c = await attempt(`coach ${key}`, () => graphCoach(app, pack, entry.underwriter.output));
      if (c) {
        entry.coach = c;
        save();
        log(`  case ${c.output.case}, ${c.output.patches.length} patches, ${c.output.rules_to_remove.length} rules removed, repaired ${c.output.lint.repaired} | ${c.step.latencyMs} ms | request ${c.step.requestId} | code check: ${c.verification.allMatch ? 'all fields match' : `MISMATCH ${c.verification.mismatches.join(', ')}`}`);
      }
    }
  }
  state.done = state.entries.every((e) => e.underwriter);
  save();
  return { state, path };
}

export const DEFAULT_GRAPH_PLAN = [
  { run: 'run-2026-11-09-kestrel', application: 0, coach: true },
  { run: 'run-2026-11-09-kestrel', application: 1, coach: false },
  { run: 'run-2026-11-09-quill', application: 0, coach: false },
  { run: 'run-2026-11-09-c', application: 0, coach: true },
  { run: 'run-2026-11-09-a', application: 0, coach: false },
];
