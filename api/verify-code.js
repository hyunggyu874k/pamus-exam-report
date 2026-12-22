/**
 * POST /api/verify-code
 * body: { code: "pamus-gileum" }
 *
 * 학원 초대 코드를 확인하고 학원명, 이번 달 사용량/한도를 돌려줍니다.
 * DB 미설정 시에는 503 DB_NOT_CONFIGURED.
 */
const supabase = require('./_supabase');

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
      return {};
    }
  }
  return body && typeof body === 'object' ? body : {};
}

function usagePayload(academy, summary) {
  const limit = academy.monthly_limit == null ? null : Number(academy.monthly_limit);
  const used = summary && typeof summary.monthCount === 'number' ? summary.monthCount : null;
  return {
    monthCount: used,
    monthlyLimit: limit,
    unlimited: limit == null,
    remaining: limit == null || used == null ? null : Math.max(0, limit - used),
    limitReached: limit != null && used != null && used >= limit
  };
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Allow', 'POST, OPTIONS');
    res.end();
    return;
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'POST 요청만 지원합니다.' });
  }
  if (!supabase.isConfigured()) {
    return sendJson(res, 503, {
      ok: false,
      code: 'DB_NOT_CONFIGURED',
      error: '초대 코드 서버 설정이 아직 완료되지 않았습니다. 관리자에게 문의해 주세요.'
    });
  }

  try {
    const payload = parseBody(req);
    const code = supabase.normalizeCode(payload.code || payload.academyCode || '');
    if (!code) {
      return sendJson(res, 400, {
        ok: false,
        code: 'ACADEMY_CODE_REQUIRED',
        error: '유효한 학원 초대 코드를 입력해 주세요.'
      });
    }
    if (!supabase.isValidCode(code)) {
      return sendJson(res, 401, {
        ok: false,
        code: 'INVALID_ACADEMY_CODE',
        error: '유효한 학원 초대 코드를 입력해 주세요.'
      });
    }

    const found = await supabase.getAcademy(code);
    if (!found.ok) {
      console.error('[verify-code] academy lookup failed:', found.status, found.error);
      return sendJson(res, 503, {
        ok: false,
        code: 'USAGE_DB_ERROR',
        error: '초대 코드를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.'
      });
    }
    const academy = found.data;
    if (!academy) {
      return sendJson(res, 401, {
        ok: false,
        code: 'INVALID_ACADEMY_CODE',
        error: '등록되지 않은 초대 코드입니다. 학원에서 받은 코드를 다시 확인해 주세요.'
      });
    }
    if (!academy.active) {
      return sendJson(res, 403, {
        ok: false,
        code: 'ACADEMY_INACTIVE',
        error: '사용이 중지된 초대 코드입니다. 관리자에게 문의해 주세요.'
      });
    }

    const summary = await supabase.getUsageSummary(academy.code);
    return sendJson(res, 200, {
      ok: true,
      academy: { code: academy.code, name: academy.name },
      usage: usagePayload(academy, summary)
    });
  } catch (err) {
    console.error('[verify-code] unexpected error:', err && err.message);
    return sendJson(res, 500, {
      ok: false,
      code: 'INTERNAL_ERROR',
      error: '초대 코드 확인 중 오류가 났습니다. 잠시 후 다시 시도해 주세요.'
    });
  }
};

module.exports.usagePayload = usagePayload;
