// Graph Sharding client. A graph is called like a model on the Responses API:
// its gr_ id goes where the model name goes, and the run input goes in
// `instructions` (the graph already holds the prompt it was generated from).
// Every call returns a step record for the audit trail (never the API key).
import { SERV_BASE, SERV_API_KEY } from './config.js';
import { sha256 } from './serv.js';
import { validate } from './validate.js';

export class GraphError extends Error {
  constructor(message, step) {
    super(message);
    this.step = step;
  }
}

// Pull the answer text out of a Responses API body.
function outputText(raw) {
  if (typeof raw?.output_text === 'string') return raw.output_text;
  const parts = [];
  for (const item of raw?.output || []) {
    for (const c of item?.content || []) if (typeof c?.text === 'string') parts.push(c.text);
  }
  return parts.join('');
}

export async function runGraph({ title, graph, graphId, input, schema, timeoutMs = 900000 }) {
  if (!SERV_API_KEY) throw new Error('SERV_API_KEY is not set (Credentials/keys.env)');
  if (!/^gr_/.test(graphId || '')) throw new Error(`No graph id for "${graph}" (set it in src/config.js or the environment)`);
  const instructions = JSON.stringify(input);
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res, text;
  try {
    res = await fetch(`${SERV_BASE}/responses`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${SERV_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: graphId, instructions }),
      signal: ctrl.signal,
    });
    text = await res.text();
  } finally {
    clearTimeout(timer);
  }
  const headers = {};
  res.headers.forEach((v, k) => {
    if (/^(x-|openserv|serv|request-id|cf-ray)/i.test(k) && !/key|auth|cookie/i.test(k)) headers[k] = v;
  });
  let raw = null;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = { unparsed: text.slice(0, 4000) };
  }
  const step = {
    kind: 'graph',
    title,
    graph,
    graphId,
    startedAt,
    latencyMs: Date.now() - t0,
    endpoint: 'POST /v1/responses',
    httpStatus: res.status,
    // The same id opens this run in the console's Runs panel.
    requestId: headers['x-openserv-request-id'] || null,
    responseId: raw?.id || null,
    responseStatus: raw?.status || null,
    responseHeaders: headers,
    inputSha256: sha256(instructions),
    request: { instructions: input },
    usage: raw?.usage || null,
    output: null,
    validation: null,
    error: null,
  };
  if (!res.ok) {
    step.error = raw?.error?.message || `HTTP ${res.status}`;
    step.rawError = raw;
    throw new GraphError(`Graph ${graph} failed: ${step.error}`, step);
  }
  const content = outputText(raw);
  step.rawContent = content;
  try {
    step.output = JSON.parse(content);
  } catch {
    step.error = 'Graph answer was not valid JSON';
    step.rawBody = raw;
    throw new GraphError(`Graph ${graph}: ${step.error}`, step);
  }
  if (schema) {
    step.validation = validate(schema, step.output);
    if (!step.validation.ok) {
      step.error = 'Schema validation failed';
      throw new GraphError(`Graph ${graph}: schema validation failed: ${step.validation.errors.join('; ')}`, step);
    }
  }
  return { output: step.output, step };
}
