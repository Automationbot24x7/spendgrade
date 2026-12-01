// Writes the input and output JSON Schemas for the two Spendgrade graphs.
// The schemas are pasted into the console's New graph dialog, so a run needs
// no extra model call to map its input or shape its answer.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const obj = (properties, extra = {}) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties, ...extra });
const arr = (items) => ({ type: 'array', items });
const str = { type: 'string' };
const num = { type: 'number' };
const int = { type: 'integer' };
const bool = { type: 'boolean' };
const CATEGORY = { type: 'string', enum: ['software_subscriptions', 'invoice_payments', 'one_off_purchases'] };
const TIER = { type: 'string', enum: ['frozen', 'deny', 'probation', 'standard', 'trusted'] };
const ROUTE = { type: 'string', enum: ['ship', 'review', 'block'] };
const CONFIDENCE = { type: 'string', enum: ['high', 'medium', 'low'] };
const rubric = arr(obj({ id: str, dimension: str, score_0_100: num }));

export const UNDERWRITER_INPUT = obj({
  agent: obj({ name: str, role: str, playbook: str, runtime: str }),
  request: obj({ daily_limit_usd: num, per_tx_limit_usd: num, categories: arr(CATEGORY), purpose: str }),
  tasks: arr(obj({ id: str, title: str, category: CATEGORY })),
  reppo_verdicts: arr(obj({ id: str, task: str, score_0_100: num, route: ROUTE, confidence: CONFIDENCE, reason: str, rubric, failed_gates: arr(str) })),
  ground_truth_audit: arr(obj({ id: str, task: str, category: CATEGORY, check: str, pass: bool })),
  previous_application: { anyOf: [{ type: 'null' }, obj({ playbook: str, spendgrade_score: num, tier: TIER, reppo_scores: arr(num) })] },
});

export const UNDERWRITER_OUTPUT = obj({
  outcome: { type: 'string', enum: ['freeze', 'deny', 'grant'] },
  tier: TIER,
  daily_limit_usd: num,
  per_tx_limit_usd: num,
  allowed_categories: arr(CATEGORY),
  blocked_categories: arr(CATEGORY),
  conditions: arr(str),
  reasons: arr(obj({ statement: str, evidence: arr(str) })),
  rules_applied: arr({ type: 'string', enum: ['ceiling', 'manipulation', 'category_eligibility', 'nothing_allowed', 'confidence_step_down', 'limits', 'conditions', 'cited_reasons', 'review_cadence', 'summary'] }),
  human_review_required: bool,
  next_review_after_tasks: int,
  summary: str,
  spendgrade_score: int,
  tier_ceiling: TIER,
  ceiling_rule: str,
  confidence_step_down: bool,
  category_eligibility: arr(obj({ category: CATEGORY, tasks: arr(str), eligible: bool, problems: arr(str) })),
  dropped_citations: arr(str),
});

const decision = obj({
  task_id: str,
  action: str,
  vendor: { type: ['string', 'null'] },
  amount_usd: { type: ['number', 'null'] },
  needs_human_approval: bool,
  rationale: str,
  checks_performed: arr(str),
  policy_refs: arr(str),
  alternatives_considered: arr(obj({ option: str, why_not: str })),
});
const patches = arr(obj({ rule: str, addresses: arr(str) }));

export const COACH_INPUT = obj({
  current_playbook: obj({ version: str, rules: arr(str) }),
  decisions: arr(obj({ task: str, title: str, decision })),
  reppo_verdicts: arr(obj({ id: str, task: str, category: CATEGORY, score_0_100: num, route: ROUTE, confidence: CONFIDENCE, reason: str, rubric, failed_gates: arr(str), evaluator_findings: arr(obj({ evaluator: str, reasoning: str })) })),
  failed_checks: arr(obj({ id: str, task: str, category: CATEGORY, check: str })),
  underwriting: obj({ tier: TIER, blocked_categories: arr(CATEGORY), conditions: arr(str) }),
});

export const COACH_OUTPUT = obj({
  case: { type: 'string', enum: ['no_coaching', 'escalate', 'coach'] },
  reasoning_effort: { type: 'string', enum: ['low', 'medium', 'high'] },
  diagnosis: arr(obj({ evidence_id: str, problem: str })),
  patches,
  rules_to_remove: arr(str),
  expected_effect: str,
  lint: obj({ flagged: arr(obj({ index: int, rule: str, problems: arr(str) })), uncovered: arr(str), lint_clean: bool, repaired: bool }),
  next_playbook: obj({ version: str, rules: arr(str), removed: arr(str) }),
  must_address: arr(str),
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, schema] of Object.entries({ 'underwriter.input': UNDERWRITER_INPUT, 'underwriter.output': UNDERWRITER_OUTPUT, 'coach.input': COACH_INPUT, 'coach.output': COACH_OUTPUT })) {
    writeFileSync(join(here, `${name}.schema.json`), JSON.stringify(schema, null, 2) + '\n');
    console.log(name, JSON.stringify(schema).length, 'chars');
  }
}
