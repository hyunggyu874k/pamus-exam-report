/**
 * /api/admin — 파머스영어 내신 리포트 운영 관리자 API
 *
 * 인증: 요청 헤더 `x-admin-password: <ADMIN_PASSWORD>` 또는 `Authorization: Bearer <ADMIN_PASSWORD>`
 *   - Vercel 환경변수 ADMIN_PASSWORD 와 crypto.timingSafeEqual 로 비교합니다.
 *
 * GET    /api/admin            → 학원 목록 + 학원별 사용량 집계 + 최근 로그 50건 + 전체 KPI
 * POST   /api/admin            → 새 학원 코드 발급 { code, name, memo?, monthly_limit? }
 * PATCH  /api/admin            → { code, active?, name?, memo?, monthly_limit? } 수정/중지·재개
 * DELETE /api/admin?code=...   → 코드 삭제 (또는 body { code })
 */
const crypto = require('node:crypto');
const supabase = require('./_supabase');

const MAX_RECENT_LOGS = 50;

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function parseBody(req) {
  let body = req.body;
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    const trimmed = body.trim();
    if (!trimmed) return {};
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
      const err = new Error('요청 본문이 올바른 JSON이 아닙니다.');
      err.statusCode = 400;
      err.code = 'INVALID_JSON';
      throw err;
    }
  }
  return body && typeof body === 'object' ? body : {};
}

function queryOf(req) {
  if (req.query && typeof req.query === 'object') return req.query;
  try {
    const u = new URL(req.url || '/', 'http://localhost');
    const out = {};
    u.searchParams.forEach((v, k) => { out[k] = v; });
    return out;
  } catch (e) {
    return {};
  }
}

function headerOf(req, name) {
  const h = req.headers || {};
  const lower = String(name).toLowerCase();
  if (h[lower] !== undefined) return h[lower];
  const key = Object.keys(h).find((k) => k.toLowerCase() === lower);
  return key ? h[key] : undefined;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a), 'utf8').digest();
  const hb = crypto.createHash('sha256').update(String(b), 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

function providedPassword(req) {
  const x = headerOf(req, 'x-admin-password');
  if (typeof x === 'string' && x.trim()) return x.trim();
  const auth = headerOf(req, 'authorization');
  if (typeof auth === 'string') {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (m) return m[1].trim();
  }
  return '';
}

function checkAuth(req, env = process.env) {
  const expected = String(env.ADMIN_PASSWORD || '').trim();
  if (!expected) return { ok: false, status: 503, code: 'ADMIN_NOT_CONFIGURED', error: '관리자 비밀번호가 서버에 설정되지 않았습니다.' };
  const given = providedPassword(req);
  if (!given || !safeEqual(given, expected)) {
    return { ok: false, status: 401, code: 'UNAUTHORIZED', error: '관리자 비밀번호가 올바르지 않습니다.' };
  }
  return { ok: true };
}

// ---------- 입력값 검증 ----------
function validateCode(raw) {
  const code = supabase.normalizeCode(raw);
  if (!code) return { error: '학원 코드를 입력해 주세요.' };
  if (!supabase.isValidCode(code)) return { error: '코드는 영문 소문자·숫자·하이픈으로 2~40자여야 합니다. (예: pamus-gileum)' };
  return { code };
}

function validateName(raw) {
  const name = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!name) return { error: '학원명을 입력해 주세요.' };
  if (name.length > 80) return { error: '학원명은 80자 이하로 입력해 주세요.' };
  return { name };
}

function validateMemo(raw) {
  if (raw == null || String(raw).trim() === '') return { memo: null };
  const memo = String(raw).trim();
  if (memo.length > 300) return { error: '메모는 300자 이하로 입력해 주세요.' };
  return { memo };
}

function validateLimit(raw) {
  if (raw == null || String(raw).trim() === '') return { monthly_limit: null };
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 100000) {
    return { error: '월 한도는 0~100000 사이의 정수로 입력하거나, 비워 두면 무제한입니다.' };
  }
  return { monthly_limit: n };
}

function mapUsage(row, summary, now) {
  const limit = row.monthly_limit == null ? null : Number(row.monthly_limit);
  const monthCount = summary.ok ? summary.monthOk : null;
  return {
    monthCount,
    monthOk: summary.monthOk,
    monthFail: summary.monthFail,
    monthlyLimit: limit,
    remaining: limit == null || monthCount == null ? null : Math.max(0, limit - monthCount),
    limitReached: limit != null && monthCount != null && monthCount >= limit,
    totalOk: summary.totalOk,
    totalFail: summary.totalFail,
    totalCount: summary.totalCount,
    lastUsedAt: summary.lastUsedAt
  };
}

async function fetchDashboard(now = new Date()) {
  const monthStart = supabase.kstMonthStartIso(now);
  const dayStart = supabase.kstDayStartIso(now);

  const [acRes, logRes, todayCount] = await Promise.all([
    supabase.listAcademies(),
    supabase.listRecentLogs(MAX_RECENT_LOGS),
    supabase.countRows('pamus_usage_logs', { created_at: `gte.${dayStart}`, ok: 'is.true' })
  ]);

  if (!acRes.ok) {
    const err = new Error('학원 목록을 불러오지 못했습니다.');
    err.statusCode = 503;
    err.code = 'USAGE_DB_ERROR';
    err.detail = acRes.error;
    throw err;
  }

  const academies = Array.isArray(acRes.data) ? acRes.data : [];
  const summaries = await Promise.all(academies.map((a) => supabase.getUsageSummary(a.code, { now })));

  const items = academies.map((row, i) => {
    const usage = mapUsage(row, summaries[i], now);
    return {
      code: row.code,
      name: row.name,
      memo: row.memo || null,
      active: row.active !== false,
      monthly_limit: row.monthly_limit == null ? null : Number(row.monthly_limit),
      created_at: row.created_at,
      usage
    };
  });

  const totals = items.reduce((acc, it) => {
    acc.academyCount += 1;
    if (it.active) acc.activeCount += 1;
    acc.monthCount += it.usage.monthOk || 0;
    acc.monthFail += it.usage.monthFail || 0;
    acc.totalCount += it.usage.totalOk || 0;
    acc.totalFail += it.usage.totalFail || 0;
    return acc;
  }, { academyCount: 0, activeCount: 0, monthCount: 0, monthFail: 0, totalCount: 0, totalFail: 0 });
  totals.todayCount = typeof todayCount === 'number' ? todayCount : 0;

  const recentLogs = logRes.ok && Array.isArray(logRes.data) ? logRes.data : [];

  return {
    ok: true,
    generatedAt: now.toISOString(),
    month: supabase.kstMonthLabel(now),
    monthStart,
    totals,
    academies: items,
    recentLogs
  };
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Allow', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.end();
    return;
  }
  const allowed = ['GET', 'POST', 'PATCH', 'DELETE'];
  if (!allowed.includes(req.method)) {
    res.setHeader('Allow', allowed.concat('OPTIONS').join(', '));
    return sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '지원하지 않는 요청 방식입니다.' });
  }

  const auth = checkAuth(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { ok: false, code: auth.code, error: auth.error });
  }
  if (!supabase.isConfigured()) {
    return sendJson(res, 503, { ok: false, code: 'USAGE_DB_ERROR', error: '사용량 DB 설정이 서버에 되어 있지 않습니다.' });
  }

  try {
    if (req.method === 'GET') {
      const data = await fetchDashboard(new Date());
      return sendJson(res, 200, data);
    }

    const body = parseBody(req);

    if (req.method === 'POST') {
      const c = validateCode(body.code);
      if (c.error) return sendJson(res, 400, { ok: false, code: 'INVALID_CODE', error: c.error });
      const n = validateName(body.name);
      if (n.error) return sendJson(res, 400, { ok: false, code: 'INVALID_NAME', error: n.error });
      const m = validateMemo(body.memo);
      if (m.error) return sendJson(res, 400, { ok: false, code: 'INVALID_MEMO', error: m.error });
      const l = validateLimit(body.monthly_limit);
      if (l.error) return sendJson(res, 400, { ok: false, code: 'INVALID_LIMIT', error: l.error });

      const created = await supabase.createAcademy({
        code: c.code,
        name: n.name,
        memo: m.memo,
        active: true,
        monthly_limit: l.monthly_limit
      });
      if (!created.ok) {
        if (created.status === 409) {
          return sendJson(res, 409, { ok: false, code: 'DUPLICATE_CODE', error: '이미 등록된 학원 코드입니다.' });
        }
        console.error('[admin] create academy failed:', created.status, created.error);
        return sendJson(res, 400, { ok: false, code: 'CREATE_FAILED', error: '학원 코드를 발급하지 못했습니다. 입력값을 확인해 주세요.' });
      }
      const row = Array.isArray(created.data) ? created.data[0] : created.data;
      return sendJson(res, 201, { ok: true, academy: row });
    }

    if (req.method === 'PATCH') {
      const code = supabase.normalizeCode(body.code);
      if (!supabase.isValidCode(code)) {
        return sendJson(res, 400, { ok: false, code: 'INVALID_CODE', error: '수정할 학원 코드가 올바르지 않습니다.' });
      }
      const patch = {};
      if (Object.prototype.hasOwnProperty.call(body, 'active')) {
        if (typeof body.active !== 'boolean') {
          return sendJson(res, 400, { ok: false, code: 'INVALID_ACTIVE', error: 'active 값은 true 또는 false 여야 합니다.' });
        }
        patch.active = body.active;
      }
      if (Object.prototype.hasOwnProperty.call(body, 'name')) {
        const n = validateName(body.name);
        if (n.error) return sendJson(res, 400, { ok: false, code: 'INVALID_NAME', error: n.error });
        patch.name = n.name;
      }
      if (Object.prototype.hasOwnProperty.call(body, 'memo')) {
        const m = validateMemo(body.memo);
        if (m.error) return sendJson(res, 400, { ok: false, code: 'INVALID_MEMO', error: m.error });
        patch.memo = m.memo;
      }
      if (Object.prototype.hasOwnProperty.call(body, 'monthly_limit')) {
        const l = validateLimit(body.monthly_limit);
        if (l.error) return sendJson(res, 400, { ok: false, code: 'INVALID_LIMIT', error: l.error });
        patch.monthly_limit = l.monthly_limit;
      }
      if (!Object.keys(patch).length) {
        return sendJson(res, 400, { ok: false, code: 'NO_FIELDS', error: '수정할 내용이 없습니다.' });
      }

      const updated = await supabase.updateAcademy(code, patch);
      if (!updated.ok) {
        console.error('[admin] update academy failed:', updated.status, updated.error);
        return sendJson(res, 400, { ok: false, code: 'UPDATE_FAILED', error: '학원 정보를 수정하지 못했습니다.' });
      }
      if (!updated.data) {
        return sendJson(res, 404, { ok: false, code: 'ACADEMY_NOT_FOUND', error: '학원 코드를 찾을 수 없습니다.' });
      }
      return sendJson(res, 200, { ok: true, academy: updated.data });
    }

    // DELETE
    const q = queryOf(req);
    const code = supabase.normalizeCode(q.code || body.code || '');
    if (!supabase.isValidCode(code)) {
      return sendJson(res, 400, { ok: false, code: 'INVALID_CODE', error: '삭제할 학원 코드가 올바르지 않습니다.' });
    }
    const deleted = await supabase.deleteAcademy(code);
    if (!deleted.ok) {
      console.error('[admin] delete academy failed:', deleted.status, deleted.error);
      return sendJson(res, 400, { ok: false, code: 'DELETE_FAILED', error: '학원 코드를 삭제하지 못했습니다.' });
    }
    if (!deleted.data) {
      return sendJson(res, 404, { ok: false, code: 'ACADEMY_NOT_FOUND', error: '학원 코드를 찾을 수 없습니다.' });
    }
    return sendJson(res, 200, { ok: true, deleted: code });
  } catch (err) {
    if (err && err.statusCode) {
      return sendJson(res, err.statusCode, { ok: false, code: err.code || 'BAD_REQUEST', error: err.message });
    }
    console.error('[admin] unexpected error:', err && err.message);
    return sendJson(res, 500, { ok: false, code: 'INTERNAL_ERROR', error: '서버 내부 오류가 발생했습니다.' });
  }
};

module.exports.fetchDashboard = fetchDashboard;
module.exports.checkAuth = checkAuth;
