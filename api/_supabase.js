/**
 * api/_supabase.js
 * 가벼운 Supabase REST(PostgREST) 헬퍼 — 외부 패키지 0개, 내장 fetch만 사용합니다.
 * 서버(Vercel Serverless Function) 전용이며 SUPABASE_SERVICE_ROLE_KEY(secret key)로만 접근합니다.
 * 테이블: pamus_academies, pamus_usage_logs, pamus_recognition_feedback (openbuild-gallery의 기존 테이블과 무관)
 */

const DEFAULT_TIMEOUT_MS = 8000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const CODE_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;

function getConfig(env = process.env) {
  const url = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return { url, key, configured: Boolean(url && key) };
}

function isConfigured(env = process.env) {
  return getConfig(env).configured;
}

function normalizeCode(raw) {
  return String(raw == null ? '' : raw).trim().toLowerCase();
}

function isValidCode(code) {
  return CODE_RE.test(String(code || ''));
}

function extractError(data, text) {
  if (data && typeof data === 'object') {
    const parts = [data.message, data.details, data.hint, data.code].filter(Boolean);
    if (parts.length) return String(parts.join(' / ')).slice(0, 300);
  }
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

async function rest(path, opts = {}) {
  const {
    env = process.env,
    method = 'GET',
    query = null,
    body = undefined,
    prefer = null,
    timeoutMs = DEFAULT_TIMEOUT_MS
  } = opts;
  const cfg = getConfig(env);
  if (!cfg.configured) {
    return { ok: false, status: 503, data: null, error: 'SUPABASE_NOT_CONFIGURED', contentRange: null };
  }

  let url = `${cfg.url}/rest/v1/${String(path).replace(/^\/+/, '')}`;
  if (query) {
    const qs = new URLSearchParams();
    Object.keys(query).forEach((k) => {
      const v = query[k];
      if (v !== undefined && v !== null) qs.append(k, String(v));
    });
    const s = qs.toString();
    if (s) url += `?${s}`;
  }

  const headers = {
    apikey: cfg.key,
    Authorization: `Bearer ${cfg.key}`,
    Accept: 'application/json'
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, timeoutMs));
  try {
    const res = await fetch(url, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal
    });
    const text = await res.text().catch(() => '');
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch (e) { data = text; }
    }
    return {
      ok: res.ok,
      status: res.status,
      data,
      error: res.ok ? null : extractError(data, text),
      contentRange: res.headers.get('content-range')
    };
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    return {
      ok: false,
      status: aborted ? 504 : 502,
      data: null,
      error: aborted ? 'SUPABASE_TIMEOUT' : 'SUPABASE_UNREACHABLE',
      contentRange: null
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseCount(contentRange) {
  const m = /\/(\d+)\s*$/.exec(String(contentRange || ''));
  return m ? Number(m[1]) : null;
}

async function countRows(table, filters, opts = {}) {
  const r = await rest(table, {
    ...opts,
    method: 'HEAD',
    query: { select: 'id', limit: '1', ...filters },
    prefer: 'count=exact'
  });
  if (!r.ok) return null;
  return parseCount(r.contentRange);
}

// ---------- KST(한국시간) 날짜 경계 ----------
function kstParts(now = new Date()) {
  const d = new Date(now.getTime() + KST_OFFSET_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

function kstMonthStartIso(now = new Date()) {
  const { y, m } = kstParts(now);
  return new Date(Date.UTC(y, m - 1, 1) - KST_OFFSET_MS).toISOString();
}

function kstDayStartIso(now = new Date()) {
  const { y, m, d } = kstParts(now);
  return new Date(Date.UTC(y, m - 1, d) - KST_OFFSET_MS).toISOString();
}

function kstMonthLabel(now = new Date()) {
  const { y, m } = kstParts(now);
  return `${y}-${String(m).padStart(2, '0')}`;
}

// ---------- pamus_academies ----------
async function getAcademy(code, opts = {}) {
  const r = await rest('pamus_academies', {
    ...opts,
    query: { select: '*', code: `eq.${code}`, limit: '1' }
  });
  if (!r.ok) return r;
  const row = Array.isArray(r.data) && r.data.length ? r.data[0] : null;
  return { ...r, data: row };
}

async function listAcademies(opts = {}) {
  return rest('pamus_academies', {
    ...opts,
    query: { select: '*', order: 'created_at.desc' }
  });
}

async function createAcademy(row, opts = {}) {
  return rest('pamus_academies', {
    ...opts,
    method: 'POST',
    prefer: 'return=representation',
    body: row
  });
}

async function updateAcademy(code, patch, opts = {}) {
  const r = await rest('pamus_academies', {
    ...opts,
    method: 'PATCH',
    query: { code: `eq.${code}` },
    prefer: 'return=representation',
    body: patch
  });
  if (!r.ok) return r;
  const row = Array.isArray(r.data) && r.data.length ? r.data[0] : null;
  return { ...r, data: row };
}

async function deleteAcademy(code, opts = {}) {
  const r = await rest('pamus_academies', {
    ...opts,
    method: 'DELETE',
    query: { code: `eq.${code}` },
    prefer: 'return=representation'
  });
  if (!r.ok) return r;
  const deleted = Array.isArray(r.data) && r.data.length ? r.data[0] : null;
  return { ...r, data: deleted };
}

// ---------- pamus_usage_logs ----------
async function insertUsageLog(row, opts = {}) {
  return rest('pamus_usage_logs', {
    timeoutMs: 3500,
    ...opts,
    method: 'POST',
    prefer: 'return=minimal',
    body: row
  });
}

async function listRecentLogs(limit = 50, opts = {}) {
  const lim = Math.min(Math.max(1, Number(limit) || 50), 200);
  return rest('pamus_usage_logs', {
    ...opts,
    query: {
      select: 'id,code,academy_name,image_count,model,ok,status_code,elapsed_ms,created_at',
      order: 'created_at.desc',
      limit: String(lim)
    }
  });
}

// 이번 달(KST) 성공 분석 횟수 — monthly_limit 판정에 사용
// '담당 선생님 한마디' 다듬기 로그(image_count: 0)는 시험지 AI 분석(이미지 1장 이상, image_count ≥ 1)이 아니므로 한도에서 제외합니다.
async function countMonthUsage(code, opts = {}) {
  const now = opts.now || new Date();
  return countRows(
    'pamus_usage_logs',
    { code: `eq.${code}`, ok: 'is.true', image_count: 'gte.1', created_at: `gte.${kstMonthStartIso(now)}` },
    opts
  );
}

// 학원 1곳의 사용량 요약: 이번 달 성공/실패, 누적 성공/실패, 마지막 사용 시각
async function getUsageSummary(code, opts = {}) {
  const now = opts.now || new Date();
  const monthStart = kstMonthStartIso(now);
  const base = { code: `eq.${code}` };

  const [monthOk, monthFail, totalOk, totalFail, last] = await Promise.all([
    // 이번 달 성공 분석 횟수는 monthly_limit 판정과 같은 기준(image_count ≥ 1, 시험지 분석만)으로 셉니다.
    countRows('pamus_usage_logs', { ...base, ok: 'is.true', image_count: 'gte.1', created_at: `gte.${monthStart}` }, opts),
    countRows('pamus_usage_logs', { ...base, ok: 'is.false', created_at: `gte.${monthStart}` }, opts),
    countRows('pamus_usage_logs', { ...base, ok: 'is.true' }, opts),
    countRows('pamus_usage_logs', { ...base, ok: 'is.false' }, opts),
    rest('pamus_usage_logs', {
      ...opts,
      query: { select: 'created_at', ...base, order: 'created_at.desc', limit: '1' }
    })
  ]);

  const lastRow = last && last.ok && Array.isArray(last.data) && last.data.length ? last.data[0] : null;
  const num = (v) => (typeof v === 'number' ? v : 0);
  return {
    monthCount: monthOk,
    monthOk: num(monthOk),
    monthFail: num(monthFail),
    totalOk: num(totalOk),
    totalFail: num(totalFail),
    totalCount: num(totalOk) + num(totalFail),
    lastUsedAt: lastRow ? lastRow.created_at : null,
    ok: monthOk !== null && totalOk !== null
  };
}

module.exports = {
  CODE_RE,
  DEFAULT_TIMEOUT_MS,
  getConfig,
  isConfigured,
  normalizeCode,
  isValidCode,
  rest,
  countRows,
  kstMonthStartIso,
  kstDayStartIso,
  kstMonthLabel,
  getAcademy,
  listAcademies,
  createAcademy,
  updateAcademy,
  deleteAcademy,
  insertUsageLog,
  listRecentLogs,
  countMonthUsage,
  getUsageSummary
};
