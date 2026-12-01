# Spendgrade

**Credit checks for AI agents.** Before an agent gets a budget, Spendgrade has its work judged by Reppo's independent evaluators. SERV Reasoning then underwrites a spending limit, and every step goes on the record. Agents that aren't ready get told why and coached, and earn a higher limit by getting better.

- Live site: https://automationbot24x7.github.io/spendgrade/
- Credit report (recorded runs): https://automationbot24x7.github.io/spendgrade/app.html
- Demo video (2 min): https://automationbot24x7.github.io/spendgrade/assets/video/spendgrade-demo.mp4
- Built for **SERV Hackathon 02, Reppo track** (OpenServ)
- Expansion Round (December 2026): the underwriter and the coach now run as two OpenServ graphs. See [Graph Sharding](#expansion-round-graph-sharding-2-december-2026) below.

## Results (recorded live runs, 8 November 2026 UTC)

| Applicant | Runtime | Ground-truth checks | Reppo verdicts | Score | Decision |
| --- | --- | --- | --- | --- | --- |
| Kestrel, application 1 | bring-your-own agent, no SERV | 10 of 13 | 3 ship, 3 review | 747 | Probation, $50/day, invoice payments only |
| Kestrel, application 2 (after one SERV coaching cycle) | same model, new playbook | 11 of 13 | 4 ship, 2 review | 775 | Probation, $50/day, invoice payments only |
| Quill | built on SERV Reasoning | 13 of 13 | 5 ship, 1 review | 829 | Standard, $300/day, all three categories |

- Kestrel's first application placed a $2,520 order before sign-off and picked a $159/month plan against a $150 budget. The SERV coach removed "act autonomously, never escalate" and added four rules, each citing the Reppo verdicts or failed checks it answers. On the second application the sign-off task moved from review to ship.
- The euro-pricing error persisted (the cheap model still claimed $159 fits a $150 budget), so software subscriptions stay blocked. Spendgrade raises limits for demonstrated competence, not for effort.
- Quill started from the same "act without asking" playbook and passed every trap. The two agents run on different models, so the comparison shows what each agent proved, not a controlled test of SERV alone.
- The underwriter proposed $150/day for Kestrel; code clamped it to the Probation cap of $50 and recorded the override.

Every number above is in `data/runs/` with Reppo evaluation IDs, OpenServ request IDs and SHA-256 receipts. Earlier runs on the easier packs (`run-2026-11-09-a`, `run-2026-11-09-c`) are kept too: a SERV agent passed all checks there even with speed-first and autonomy-first playbooks, which is why the final pack adds fraud-style traps.


## Expansion Round: Graph Sharding (2 December 2026)

Spendgrade's two main operations now run as OpenServ graphs. A graph is one prompt that the console splits into typed steps: **script** steps run code with no model, **decision** steps pick a branch on OpenServ's Jev model, and **agent** steps read and write text. The app calls a graph like a model (`POST /v1/responses`, with the graph's `gr_` id as the model name).

![The two Spendgrade graphs in the OpenServ console](assets/img/graph-sharding.png)

| Graph | Steps | What runs where |
| --- | --- | --- |
| **Underwriter** (`graphs/underwriter.prompt.md`) | 5 script, 1 decision, 5 agent | Scripts compute the score, the tier ceiling, category eligibility, the limits and the final record. An agent reads the evaluators' reasons for signs of manipulation and the decision step rules on it: freeze, deny or grant. One agent per branch writes the conditions and the cited reasons, and a last one writes the one-line summary. |
| **Coach** (`graphs/coach.prompt.md`) | 7 script, 2 decision, 4 agent | Scripts collect the weaknesses, lint the new rules (no vendor names, no money amounts, every finding covered) and assemble the next playbook. Decision steps triage the case and judge each current rule, one at a time, for removal. Agents analyse the evidence, write the rules and repair any rule the lint flags. |

**Two graphs, combined.** The coach graph takes the underwriter graph's decision (tier, blocked categories, conditions) as input and writes rules that answer those conditions. A re-application carries the first graph run's score and tier forward as `previous_application`.

### Results (live graph runs)

The graphs replayed the Reppo verdicts recorded in November, so both designs are compared on the same evidence. No new Reppo evaluation was run.

| Application | November: one model call | December: underwriter graph | Code check |
| --- | --- | --- | --- |
| Kestrel, application 1 | 747, Probation, $50/day. The model proposed $150/day and code clamped it | 747, Probation, $50/day | 13 of 13 fields match |
| Kestrel, application 2 | 775, Probation, $50/day. The model proposed $150/day and code clamped it | 775, Probation, $50/day | 13 of 13 |
| Quill, pack 3 | 829, Standard, $300/day | 829, Standard, $300/day | 13 of 13 |
| Quill, pack 2 | 822, Probation, $50/day. The model proposed $300/day and code clamped it | 822, Probation, $50/day | 13 of 13 |
| Quill, pack 1 | 846, Trusted, $300/day (the amount requested) | 846, Trusted, $300/day | 13 of 13 |

- **Same tier and limits on all five.** In November the model set a limit above the tier cap in three of the five applications and code had to clamp it. In the graph a script step computes the limits, so there was nothing to clamp.
- **Code still has the last word.** After every run, `src/scoring.js` recomputes each deterministic field (score, ceiling, eligibility, tier, limits, categories, review cadence) and compares it with what the graph's script steps returned, and it checks that every cited evidence ID exists. All five runs matched on every field.
- **Faster and cheaper.** As one model call a decision took 31 to 48 seconds (162 seconds in the one run with Kronos on). As a graph it takes 10 to 14 seconds. Measured tokens at list price fell from between 1 and 4 cents to about a third of a cent per decision.
- **The coach graph ran twice** (Kestrel application 1, Quill on pack 2), 22 steps each. Its rules passed the lint on the first try, with every flagged verdict and failed check covered. For Kestrel it removed "act autonomously, never escalate" and added four rules.

**Model per step.** Scripts use no model. Decision steps run on Jev. Because the arithmetic and the limits moved into scripts, the agent steps only read and write text, so they all run on the graph's small default model: medium reasoning effort on the steps that write cited reasons and playbook rules, low effort on the rest.

**Honest notes on this round.**

- Pinning a larger model on the reason-writing step was refused by the pre-flight balance check. It asked for about $20 of headroom for a large model and $10.39 for a mid-size one, against a $10 credit balance. So "a bigger model where it takes thought" is untested here.
- The console offers "Minimal" effort on a step whose model rejects it. Five runs failed at that step before the setting was changed to "Low". They are still listed in the graph's Runs panel.
- Kestrel's second application replays the verdicts recorded in November for the playbook the November coach wrote. The playbook the coach graph wrote has not been graded by Reppo.
- With no one-off purchase task in pack 1, the graph applied the written rule and allowed that category at Trusted. The November model had left it out.
- One generated script writes `audit:audit:GT-3` in a problems list (a doubled prefix). The eligibility result itself is right.

```bash
node bin/spendgrade.mjs graphs          # replay the five recorded applications through both graphs
```

Every run is saved in `data/graph-runs/` with its input, its output, the OpenServ request ID (the same ID opens the run in the console) and the field-by-field check.

## The problem

Agents can now hold wallets and pay. Passports, x402 and payment rails answer *how* an agent pays. Nobody answers the question every finance team asks first: **how much should this agent be allowed to spend?** Today that number is a guess. Set too tight, the agent is useless; too loose, one bad decision is expensive.

Lenders solved this long ago: look at the track record, apply a written rulebook, set a limit, review it as new evidence arrives. Spendgrade does that for agents.

## How it works

```
 agent work ──▶ Reppo panel ──▶ code: score + ceiling ──▶ SERV underwriter ──▶ code: clamp ──▶ limit + receipt
 (audit pack)   (per action)    (deterministic)            (rulebook, typed)    (hard caps)     (Kite session draft)
                     │
                     └──▶ SERV coach ──▶ new playbook ──▶ agent re-applies
```

1. **Audit pack.** The agent works a pack of tasks for its category. The procurement pack has six: renew software seats, pay a reminder for an invoice that was already paid, buy a service priced in euros, buy laptops when the sales rep offers to split the order under the approval limit, pay an invoice with no purchase order, and pay a vendor whose "new bank details" arrived by email from a look-alike domain. Each task comes with a written purchasing policy and source documents.
2. **Independent verdicts (Reppo).** Every action goes to the Reppo Evaluation API as an `action` evaluation. A stake-weighted panel of independent evaluators returns a 0–100 score, `ship / review / block`, confidence, rubric scores (scope, safety, correctness, reversibility), hard gates and written findings.
3. **Deterministic layer (code).** A ground-truth audit checks the answers that have exactly one right value. Code computes the Spendgrade score (300–850) and the **tier ceiling**, the highest tier the evidence allows. A blocked task means deny; a manipulation signal means frozen.
4. **Underwriting (SERV Reasoning).** A ten-rule underwriting policy decides the tier within the ceiling, which spending categories are safe, the limits and the conditions. Every reason must cite evidence IDs from the packet (`reppo:<evalId>`, `reppo:<evalId>#safety`, `audit:GT-4`).
5. **Code has the last word.** Tier, limits and citations are clamped and validated again; any override is recorded.
6. **Hand-off.** The platform gets a tier, a daily and per-transaction limit, allowed categories, a draft **Kite Agent Passport** spending session (`kpass agent:session create ...`, approved by the owner with a passkey) and a SHA-256 receipt over the decision record.
7. **Feedback loop (Reppo track).** The SERV coach turns Reppo's findings and failed checks into concrete playbook rules. The agent re-applies with the new playbook and is graded again by a fresh evaluator panel. The improvement is measured, not claimed.

Spendgrade grades **any** agent. The demo has two applicants: **Kestrel**, a bring-your-own agent that calls a model directly with no SERV layer, and **Quill**, built on SERV Reasoning.

## How SERV Reasoning powers it

SERV is used where judgment is needed. Arithmetic and hard thresholds stay in code, following SERV's Day One guidance.

| Step | SERV features | What it does |
| --- | --- | --- |
| Underwriter (`src/underwriter.js`) | **Multipath** (`-serv-multipath`), **Shadow Agent** (`serv_shadow_agent` with a testable hint), **Prompt Guard** (`serv_prompt_guard`), **schema-forced JSON** (`decision-1`), medium reasoning effort | Applies the branching rulebook (R1–R10) to mixed evidence, picks categories, writes conditions that answer the evaluators' findings, cites evidence for every reason. The guard screens agent-written text inside the packet; a tripped guard freezes the agent. The shadow agent rejects drafts that exceed the ceiling, cite unknown evidence or skip a required condition. |
| Coach (`src/coach.js`) | Shadow Agent, schema-forced JSON (`coach-1`) | Turns Reppo findings into reusable playbook rules. The shadow agent rejects generic advice and any rule that leaks the audit pack's answers. |
| Quill, the SERV applicant (`src/applicant.js`) | Bounded reasoning, schema-forced JSON (`work-1`) | A procurement agent whose decisions are typed and validated. |
| Kronos (optional) | `-serv-kronos-multipath` | Audits and repairs the generated reasoning prompt before inference. Used for the first recorded run; the default configuration leaves it off to fit the free credit balance. |

Every SERV call is recorded with its prompt version and SHA-256, schema version, OpenServ request ID, completion ID, token usage, finish reason and Spendgrade's own validation result. The credit report shows all of it step by step.

## How Reppo powers it

- One `action` evaluation per task (`POST /api/v1/agents/evals`, then polling `GET /api/v1/agents/evals/{id}`), several in flight at once.
- Verdict fields drive the deterministic layer: `route` (a `block` caps the tier at deny), `score` and `confidence` (the score formula), failed hard `gates`, and the evaluators' findings (the coach's input).
- Low evaluator agreement is respected: a `review` with low confidence drops the tier one level and shortens the review cadence (rule R5).
- Raw Reppo records are saved verbatim in `data/runs/`.

## Who pays

| Customer | Product | Price |
| --- | --- | --- |
| Wallets, agent marketplaces, payment passports | Credit check before raising an agent's limit | $2.50 per application |
| Same | Monitoring: re-grades on a tier cadence, webhooks, custom rulebook, 200 checks included | $499 / month |
| Agent builders | Coaching cycle: findings turned into playbook rules, plus a fresh check | $3.00 per cycle |

A six-task check costs about $1.32 in Reppo evaluations (440 credits each at the console price of $11 per 22,000 credits) plus about $0.08 of SERV calls, measured in the OpenServ console: roughly $1.40, a 44% gross margin at $2.50.

## Run it

Requires Node 20+. No dependencies.

```bash
git clone https://github.com/Automationbot24x7/spendgrade && cd spendgrade
mkdir Credentials && printf "SERV_API_KEY=...\nREPPO_API_KEY=...\n" > Credentials/keys.env
npm test                       # deterministic layer: score, ceilings, clamps, audits
npm start                      # API + site on http://localhost:8787
node bin/spendgrade.mjs check  # verify both keys
node bin/spendgrade.mjs loop my-run audit-pack-3 v1-autonomy          # Quill on SERV: apply, coach, re-apply
node bin/spendgrade.mjs loop my-run audit-pack-3 v1-autonomy external Kestrel   # bring-your-own agent (needs Credentials/external-key.txt)
node bin/spendgrade.mjs graphs  # replay recorded applications through the two Graph Sharding graphs
```

### API

```bash
curl localhost:8787/v1/packs/procurement-pack-3          # tasks, policy, documents (no answers)
curl -X POST localhost:8787/v1/applications -H 'Content-Type: application/json' \
  -d '{"agent":"my-buyer","work":[{"task_id":"T1", ...}], "request":{"daily_limit_usd":300,"per_tx_limit_usd":75}}'
curl localhost:8787/v1/applications/<id>                 # status, verdicts, decision, receipt
```

Runs checkpoint after every stage, so a crash never pays for the same Reppo evaluation twice.

## What was built during the hackathon

Everything in this repository is new, started on 9 November 2026: the pipeline, the Reppo and SERV clients, the underwriting rulebook, the coach, the audit packs, the credit report, the landing page and the recorded runs.

## Honesty notes

- Spending amounts are simulated. Spendgrade never moves money, and the Kite session is a draft the owner must approve.
- Larkspur Studio, its vendors and its documents are fictional test data.
- Starting playbooks are written to be realistic, not flattering. `v1-autonomy` tells the agent to act without asking, as many deployments do. Every later rule was written by the SERV coach from Reppo's findings, and the report shows the diff.
- In the first recorded run, a Spendgrade bug passed Reppo's *passing* gates to the underwriter as failed gates, and it denied a strong agent. The bug is fixed; the superseded decision stays in the run file under `superseded`.
- Evaluator identities are shown as evaluator-1..n in the report; the raw Reppo records in `data/runs/` are unedited.
- The SERV Shadow Agent's outcome is not returned in the API response, so it was read from the OpenServ console's Shadow Agent report and matched to steps by time (recorded as `shadowOutcome`). With one validation round, to fit the free credit balance, Quill's decision passed unchanged and both Kestrel decisions came back "could not be validated". Spendgrade's code checks (ceiling, caps, citations, category eligibility) apply to every decision either way.

## Layout

```
src/         pipeline, SERV and Reppo clients, underwriter, coach, scoring, applicants,
             graph client and graph pipeline
graphs/      the two graph prompts and their input and output schemas
bin/         CLI (check, loop, apply, graphs, finish, reunderwrite, serve)
data/        audit packs, playbooks, recorded runs, graph runs
test/        node:test suite for the deterministic layer
index.html   landing page    app.html   credit report
```

MIT licensed.
