/**
 * /api/recognition-feedback — AI 사진 인식 오류 익명 제보 & 통계 API
 *
 * POST /api/recognition-feedback
 *   body: { types: ['문항 번호 밀림', ...], memo?: '빗금(/)을 정답으로 읽음', diff?: { hadBaseline, scoreDiff, wrongCountDiff, wrongAdded, wrongRemoved }, academyCode?: 'pamus-gileum' }
 *   - 학생 이름·학교·전화번호·시험지 사진·base64 등 개인정보는 받지 않으며, 화이트리스트 필드만 저장합니다.
 *   - 초대 코드 검증: /api/analyze 와 같은 규칙(DB 설정 시 필수, REQUIRE_ACADEMY_CODE=false 로 해제).
 *   - 테이블 미생성·DB 미설정·저장 실패 시에도 500으로 죽지 않고 202 폴백 응답(클라이언트 localStorage 보관 유도).
 *
 * GET /api/recognition-feedback  (관리자 인증: x-admin-password 또는 Authorization: Bearer <ADMIN_PASSWORD>)
 *   - 유형별 발생 건수 TOP, 자주 틀린 표기 메모 집계.
 *   - 테이블 미생성 시 200 { ok: true, available: false, reason: 'TABLE_MISSING', message } 로 안내.
 */
const supabase = require('./_supabase');
const recognition = require('./_recognition');
const admin = require('./admin');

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

// /api/analyze 와 같은 초대 코드 게이트 규칙
function getAcademyGate(env = process.env) {
  const dbConfigured = supabase.isConfigured(env);
  const flag = String(env.REQUIRE_ACADEMY_CODE == null ? '' : env.REQUIRE_ACADEMY_CODE).trim().toLowerCase();
  return { dbConfigured: dbConfigured, requireCode: dbConfigured && flag !== 'false' };
}

async function resolveAcademyCode(rawCode, gate) {
  const code = supabase.normalizeCode(rawCode || '');
  if (!gate.dbConfigured) return { ok: true, code: null };

  if (!code) {
    if (gate.requireCode) {
      return { ok: false, status: 401, code: 'ACADEMY_CODE_REQUIRED', error: '유효한 학원 초대 코드를 입력해 주세요.' };
    }
    return { ok: true, code: null };
  }
  if (!supabase.isValidCode(code)) {
    if (gate.requireCode) return { ok: false, status: 401, code: 'INVALID_ACADEMY_CODE', error: '유효한 학원 초대 코드를 입력해 주세요.' };
    return { ok: true, code: null };
  }
  const found = await supabase.getAcademy(code);
  if (!found.ok) {
    console.error('[recognition-feedback] academy lookup failed:', found.status, found.error);
    return { ok: false, status: 503, code: 'USAGE_DB_ERROR', error: '초대 코드를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.' };
  }
  const academy = found.data;
  if (!academy) {
    if (gate.requireCode) return { ok: false, status: 401, code: 'INVALID_ACADEMY_CODE', error: '등록되지 않은 초대 코드입니다. 학원에서 받은 코드를 다시 확인해 주세요.' };
    return { ok: true, code: null };
  }
  if (academy.active === false) {
    return { ok: false, status: 403, code: 'ACADEMY_INACTIVE', error: '사용이 중지된 초대 코드입니다. 관리자에게 문의해 주세요.' };
  }
  return { ok: true, code: academy.code };
}

function fallbackMessage(reason) {
  if (reason === 'TABLE_MISSING') {
    return '서버 저장소 테이블이 아직 준비되지 않아 이 브라우저에만 임시 보관됩니다. 기본 인식 주의사항은 이미 AI 분석에 적용 중이에요.';
  }
  if (reason === 'DB_NOT_CONFIGURED') {
    return '서버 저장소 설정 전이라 이 브라우저에만 임시 보관됩니다. 기본 인식 주의사항은 이미 AI 분석에 적용 중이에요.';
  }
  return '지금 서버에 저장하지 못해 이 브라우저에만 임시 보관됩니다. 잠시 후 다시 시도해 주세요.';
}

function statsUnavailableMessage(reason) {
  if (reason === 'TABLE_MISSING') {
    return '인식 오류 테이블(pamus_recognition_feedback)이 아직 생성되지 않았어요. sql/recognition_feedback.sql을 Supabase SQL Editor에서 실행하면 통계가 쌓입니다.';
  }
  if (reason === 'DB_NOT_CONFIGURED') {
    return 'Supabase 환경변수가 설정되지 않아 인식 오류 통계를 불러올 수 없어요.';
  }
  return '인식 오류 통계를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.';
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    res.end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    return sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'GET·POST 요청만 지원합니다.' });
  }

  // ---------- GET: 관리자 통계 ----------
  if (req.method === 'GET') {
    const auth = admin.checkAuth(req);
    if (!auth.ok) {
      return sendJson(res, auth.status, { ok: false, code: auth.code, error: auth.error });
    }
    const result = await recognition.getRecognitionStats({ limit: 500, timeoutMs: 6000 });
    if (result.available) {
      return sendJson(res, 200, {
        ok: true,
        available: true,
        generatedAt: new Date().toISOString(),
        stats: result.stats
      });
    }
    return sendJson(res, 200, {
      ok: true,
      available: false,
      reason: result.reason,
      message: statsUnavailableMessage(result.reason),
      generatedAt: new Date().toISOString(),
      stats: result.stats
    });
  }

  // ---------- POST: 익명 오류 패턴 저장 ----------
  try {
    const body = parseBody(req);

    // 1) 화이트리스트 검증 (개인정보·임의 필드는 버림)
    const checked = recognition.validateFeedback(body);
    if (!checked.ok) {
      return sendJson(res, 400, { ok: false, code: checked.code, error: checked.error });
    }

    // 2) 초대 코드 검증 (DB 설정 시)
    const gate = getAcademyGate();
    const academy = await resolveAcademyCode(body.academyCode || body.code || '', gate);
    if (!academy.ok) {
      return sendJson(res, academy.status, { ok: false, code: academy.code, error: academy.error });
    }

    // 3) DB 미설정 → 202 폴백 (클라이언트 localStorage 보관)
    if (!gate.dbConfigured) {
      return sendJson(res, 202, {
        ok: true,
        stored: false,
        fallback: true,
        reason: 'DB_NOT_CONFIGURED',
        message: fallbackMessage('DB_NOT_CONFIGURED'),
        defaultRules: recognition.DEFAULT_RULES,
        defaultRuleCount: recognition.DEFAULT_RULES.length
      });
    }

    // 4) 화이트리스트 컬럼만 저장 (학생 이름·사진·원문 메모 필드 없음)
    const row = {
      academy_code: academy.code || null,
      types: checked.types,
      memo: checked.memo || null,
      had_baseline: checked.diff.hadBaseline,
      score_diff: checked.diff.scoreDiff,
      wrong_count_diff: checked.diff.wrongCountDiff,
      wrong_added: checked.diff.wrongAdded,
      wrong_removed: checked.diff.wrongRemoved
    };

    const inserted = await recognition.insertFeedback(row);
    if (inserted.ok) {
      const created = Array.isArray(inserted.data) ? inserted.data[0] : inserted.data;
      return sendJson(res, 201, {
        ok: true,
        stored: true,
        id: created && created.id != null ? created.id : null,
        message: '익명 인식 오류 패턴을 저장했어요. 반복되는 유형은 다음 AI 분석 프롬프트에 자동 반영됩니다.'
      });
    }

    const missing = recognition.isMissingTableResult(inserted);
    const reason = missing ? 'TABLE_MISSING' : 'DB_ERROR';
    console.error('[recognition-feedback] insert failed:', inserted.status, inserted.error);
    return sendJson(res, 202, {
      ok: true,
      stored: false,
      fallback: true,
      reason: reason,
      message: fallbackMessage(reason),
      defaultRules: recognition.DEFAULT_RULES,
      defaultRuleCount: recognition.DEFAULT_RULES.length
    });
  } catch (err) {
    if (err && err.statusCode) {
      return sendJson(res, err.statusCode, { ok: false, code: err.code || 'BAD_REQUEST', error: err.message });
    }
    console.error('[recognition-feedback] unexpected error:', err && err.message);
    return sendJson(res, 500, { ok: false, code: 'INTERNAL_ERROR', error: '서버 내부 오류가 발생했습니다.' });
  }
};

module.exports.getAcademyGate = getAcademyGate;
module.exports.resolveAcademyCode = resolveAcademyCode;
