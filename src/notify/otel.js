import { randomBytes } from 'node:crypto';
import { redact } from '../security/secrets.js';

/**
 * OpenTelemetry export. Converts a finished run into OTLP/HTTP JSON
 * traces: one span for the run and one per task, with cost, tokens,
 * model and verification results as attributes. Works with any OTLP
 * collector, including AgentPulse. Off unless telemetry.otlpEndpoint is set.
 */
function attr(key, value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isInteger(value) ? { key, value: { intValue: String(value) } } : { key, value: { doubleValue: value } };
  if (typeof value === 'boolean') return { key, value: { boolValue: value } };
  return { key, value: { stringValue: redact(String(value)).slice(0, 4000) } };
}

const nanos = (iso) => (iso ? String(BigInt(Date.parse(iso)) * 1_000_000n) : String(BigInt(Date.now()) * 1_000_000n));

export function runToOtlp(run, VERSION) {
  const traceId = randomBytes(16).toString('hex');
  const runSpanId = randomBytes(8).toString('hex');
  const spans = [
    {
      traceId,
      spanId: runSpanId,
      name: `sigil.run`,
      kind: 1,
      startTimeUnixNano: nanos(run.startedAt || run.createdAt),
      endTimeUnixNano: nanos(run.finishedAt || run.updatedAt),
      attributes: [
        attr('sigil.run.id', run.id),
        attr('sigil.run.status', run.status),
        attr('sigil.run.brief', run.brief?.slice(0, 500)),
        attr('sigil.cost.usd', run.totals?.costUsd ?? 0),
        attr('sigil.tasks.total', run.plan?.tasks?.length ?? 0),
        attr('sigil.tasks.done', Object.values(run.tasks || {}).filter((t) => t.status === 'done').length),
      ].filter(Boolean),
      status: { code: run.status === 'done' ? 1 : 2 },
    },
  ];
  for (const t of run.plan?.tasks || []) {
    const st = run.tasks?.[t.id] || {};
    spans.push({
      traceId,
      spanId: randomBytes(8).toString('hex'),
      parentSpanId: runSpanId,
      name: `sigil.task ${t.id}`,
      kind: 1,
      startTimeUnixNano: nanos(st.startedAt || run.startedAt),
      endTimeUnixNano: nanos(st.finishedAt || st.startedAt || run.updatedAt),
      attributes: [
        attr('sigil.task.id', t.id),
        attr('sigil.task.title', t.title),
        attr('sigil.task.type', t.type),
        attr('sigil.task.status', st.status),
        attr('gen_ai.system', st.provider),
        attr('gen_ai.request.model', st.model),
        attr('gen_ai.usage.input_tokens', st.tokens?.input),
        attr('gen_ai.usage.output_tokens', st.tokens?.output),
        attr('sigil.cost.usd', st.costUsd),
        attr('sigil.overhead.tokens', st.overheadTokens),
        attr('sigil.review.score', st.reviewScore),
        attr('sigil.checks.passed', st.checksPassed),
        attr('sigil.files.changed', st.filesChanged?.length),
      ].filter(Boolean),
      status: { code: st.status === 'done' ? 1 : 2 },
    });
  }
  return {
    resourceSpans: [
      {
        resource: { attributes: [attr('service.name', 'sigil'), attr('service.version', VERSION)].filter(Boolean) },
        scopeSpans: [{ scope: { name: 'sigil', version: VERSION }, spans }],
      },
    ],
  };
}

/** Parse "k1=v1,k2=v2" header strings (the OTEL_EXPORTER_OTLP_HEADERS format). */
export function parseHeaders(s) {
  const out = {};
  for (const pair of String(s || '').split(',')) {
    const i = pair.indexOf('=');
    if (i > 0) out[pair.slice(0, i).trim()] = decodeURIComponent(pair.slice(i + 1).trim());
  }
  return out;
}

export async function exportRun(cfg, run, VERSION, env = process.env) {
  const endpoint = cfg.telemetry?.otlpEndpoint;
  if (!cfg.telemetry?.enabled || !endpoint || cfg.offline) return { sent: false };
  const url = endpoint.replace(/\/+$/, '') + (endpoint.endsWith('/v1/traces') ? '' : '/v1/traces');
  const headers = { 'content-type': 'application/json', ...parseHeaders(env[cfg.telemetry.headersEnv || 'SIGIL_OTLP_HEADERS']) };
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(runToOtlp(run, VERSION)), signal: AbortSignal.timeout(10_000) });
  return { sent: res.ok, status: res.status };
}
