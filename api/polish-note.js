/**
 * POST /api/polish-note
 * 선생님이 짧게 적은 관찰 메모를 학부모님께 보내는 '담당 선생님 한마디' 2~3문장으로
 * 선택한 말투(칭찬·격려형 / 아쉬움·응원형 / 집중 관리형)에 맞게 자연스럽게 다듬어 줍니다.
 *
 * 요청 본문: { memo, tone, studentName?, grade?, academyCode?, apiKey? }
 *   - memo: 필수, 2~400자 (선생님이 짧게 적은 키워드/메모)
 *   - tone: 'praise' | 'encourage' | 'focus'  (별칭: cheer→encourage, care→focus)
 *   - studentName: 가명 토큰 "__STUDENT__"만 보냅니다. 실명이 실수로 전달돼도 서버가
 *     프롬프트·로그에 남기지 않도록 "__STUDENT__" 토큰으로 중립화합니다.
 *     (실제 이름 복원은 브라우저 로컬에서 lib/privacy.js restoreStudentName 으로만 수행)
 *   - academyCode: DB 설정 시 필수(REQUIRE_ACADEMY_CODE=false 로만 해제) — /api/analyze 와 동일 규칙
 *   - apiKey: BYOK 키(선택). 서버 환경변수 GEMINI_API_KEY 가 있으면 서버 키를 우선 사용
 *
 * 응답: { ok: true, polished: "...", meta: { model, fallbackUsed, attemptedModels, ... } }
 *
 * API 키 우선순위·Gemini 폴백 체인 4종·초대 코드 검증·사용 로그 기록은 /api/analyze 와 같은 패턴을 씁니다.
 * 사진을 다루지 않는 텍스트 전용 함수라 사용 로그에는 image_count: 0 으로 남겨 시험지 분석과 구분합니다.
 */

const supabase = require('./_supabase');

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
// /api/analyze 와 같은 검증된 예비 모델 체인 (2026-12-22 실호출 검증)
const VERIFIED_FALLBACK_MODELS = ['gemini-3.1-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.1-flash-lite-preview'];

// 텍스트 다듬기는 사진 분석보다 빠릅니다. Vercel maxDuration 30초 안에서 여유 있게 끝냅니다.
const TOTAL_BUDGET_MS = 25_000;
const FIRST_ATTEMPT_TIMEOUT_MS = 14_000;
const FALLBACK_ATTEMPT_TIMEOUT_MS = 10_000;
const MIN_ATTEMPT_TIMEOUT_MS = 4_000;
const RESPONSE_RESERVE_MS = 1_000;
const RETRY_BACKOFF_MS = 700;

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const RETRYABLE_MESSAGE_RE = /high demand|overloaded|UNAVAILABLE|RESOURCE_EXHAUSTED|try again later|temporarily/i;
const MODEL_PARAM_HINT_RE = /thinkingConfig|thinkingBudget|mediaResolution|responseMimeType|responseSchema|propertyOrdering/i;
const INVALID_KEY_RE = /API_KEY_INVALID|API key not valid|API key expired|PERMISSION_DENIED|Generative Language API/i;

const MIN_MEMO_LENGTH = 2;
const MAX_MEMO_LENGTH = 400;
const MAX_OUTPUT_LENGTH = 400;
const GRADES = ['초5', '초6', '중1', '중2', '중3', '고1', '고2', '고3'];
// 학생 이름 가명 토큰 — 실제 이름은 브라우저 밖으로 나가지 않습니다.
const STUDENT_PLACEHOLDER = '__STUDENT__';

// 말투 3종: 프론트엔드 칩(praise / cheer / care)에서 아래 정식 키로 매핑해 보냅니다.
const TONES = {
  praise: {
    key: 'praise',
    label: '칭찬·격려형',
    direction: '변화와 강점을 구체적으로 칭찬하고, 다음에 더 기대된다는 마음으로 따뜻하게 마무리합니다.'
  },
  encourage: {
    key: 'encourage',
    label: '아쉬움·응원형',
    direction: '아쉬운 점을 먼저 탓하지 않고 노력한 과정을 다독인 뒤, 부족한 부분은 선생님과 편하게 같이 잡아가자는 응원으로 마무리합니다.'
  },
  focus: {
    key: 'focus',
    label: '집중 관리형',
    direction: '지금 꼭 필요한 핵심 방향을 또렷하게 짚어 주고, 곁에서 꼼꼼히 챙기겠다는 믿음을 줍니다.'
  }
};

const TONE_ALIASES = {
  praise: 'praise',
  cheer: 'encourage',
  care: 'focus',
  encourage: 'encourage',
  focus: 'focus'
};

function cleanStr(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
}

function normalizeTone(raw) {
  const key = cleanStr(raw).toLowerCase();
  return TONE_ALIASES[key] || 'praise';
}

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function getConfig(env = process.env) {
  const primary = String(env.GEMINI_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const fallbackList = (env.GEMINI_FALLBACK_MODELS ? String(env.GEMINI_FALLBACK_MODELS).split(',') : VERIFIED_FALLBACK_MODELS)
    .map((m) => m.trim())
    .filter(Boolean);
  const fallbacks = fallbackList.filter((m, i, arr) => m !== primary && arr.indexOf(m) === i);
  const chain = [primary, ...fallbacks].filter((m, i, arr) => arr.indexOf(m) === i);
  return {
    primary,
    fallbacks,
    chain,
    totalBudgetMs: positiveNumber(env.GEMINI_POLISH_TOTAL_BUDGET_MS, TOTAL_BUDGET_MS),
    firstTimeoutMs: positiveNumber(env.GEMINI_POLISH_FIRST_TIMEOUT_MS, FIRST_ATTEMPT_TIMEOUT_MS),
    fallbackTimeoutMs: positiveNumber(env.GEMINI_POLISH_FALLBACK_TIMEOUT_MS, FALLBACK_ATTEMPT_TIMEOUT_MS),
    minAttemptMs: positiveNumber(env.GEMINI_POLISH_MIN_ATTEMPT_MS, MIN_ATTEMPT_TIMEOUT_MS),
    backoffMs: positiveNumber(env.GEMINI_POLISH_RETRY_BACKOFF_MS, RETRY_BACKOFF_MS)
  };
}

// 학원 초대 코드 검증 설정: Supabase 환경변수가 있고 REQUIRE_ACADEMY_CODE 가 'false'가 아니면 코드 필수
function getAcademyGate(env = process.env) {
  const dbConfigured = supabase.isConfigured(env);
  const flag = String(env.REQUIRE_ACADEMY_CODE == null ? '' : env.REQUIRE_ACADEMY_CODE).trim().toLowerCase();
  return { dbConfigured, requireCode: dbConfigured && flag !== 'false' };
}

// Gemini 2.5 계열만 thinkingBudget: 0(사고 토큰 끄기)을 허용합니다. 3.x 이상에 보내면 400 INVALID_ARGUMENT 가 납니다.
function supportsThinkingBudgetZero(model) {
  return /^gemini-2\.5/i.test(String(model || ''));
}

function hasHangulBatchim(word) {
  const s = cleanStr(word);
  if (!s) return false;
  const code = s.charCodeAt(s.length - 1);
  return code >= 0xAC00 && code <= 0xD7A3 && ((code - 0xAC00) % 28) !== 0;
}

// {이름}가 → 받침 있는 이름은 '김서준이가', 없는 이름은 '김지수가'처럼 조사를 자연스럽게 붙입니다.
function nameWithJosa(name) {
  const n = cleanStr(name);
  if (!n) return '';
  const last = n.charCodeAt(n.length - 1);
  if (last >= 0xAC00 && last <= 0xD7A3) return hasHangulBatchim(n) ? `${n}이가` : `${n}가`;
  return `${n}가`;
}

function normalizeMemo(raw) {
  return String(raw == null ? '' : raw)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// 메모 안에 실제 이름이 들어 있어도 프롬프트로 빠져나가지 않도록 가명 토큰으로 치환합니다.
function neutralizeMemoName(input, rawName) {
  let out = String(input == null ? '' : input);
  const full = cleanStr(rawName).slice(0, 30);
  if (!full) return out;
  out = out.split(full).join(STUDENT_PLACEHOLDER);
  if (full.length >= 3) {
    const given = full.slice(1);
    const esc = given.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const particles = '(?:에게|한테|으로|이가|이는|이를|이의|와|과|은|는|을|를|의|이|가|도|만|로|야|아)?';
    const re = new RegExp(esc + '(?=' + particles + '(?:[\\s,.!?~]|$))', 'g');
    out = out.replace(re, STUDENT_PLACEHOLDER);
  }
  return out;
}

function validateMemo(raw) {
  const memo = normalizeMemo(raw);
  if (memo.length < MIN_MEMO_LENGTH) {
    const err = new Error('다듬을 간단 메모를 2자 이상 적어 주세요.');
    err.statusCode = 400;
    err.code = 'MEMO_REQUIRED';
    throw err;
  }
  if (memo.length > MAX_MEMO_LENGTH) {
    const err = new Error(`간단 메모는 ${MAX_MEMO_LENGTH}자 이하로 적어 주세요.`);
    err.statusCode = 400;
    err.code = 'MEMO_TOO_LONG';
    throw err;
  }
  return memo;
}

/**
 * "당신은 한국 학원의 따뜻한 영어 담당 선생님입니다..." — AI 티가 나는 과한 미사여구·보고서 말투·
 * 메모에 없는 사실 지어내기를 금지하고, 선택한 말투 방향으로 2~3문장(90~180자)을 쓰게 합니다.
 */
function buildPrompt({ memo, tone, studentName, grade }) {
  const toneInfo = TONES[tone] || TONES.praise;
  const name = cleanStr(studentName).slice(0, 30);
  const gradeStr = cleanStr(grade).slice(0, 10);
  // 실제 이름은 어떤 경우에도 프롬프트에 넣지 않습니다. 이름이 필요한 자리는 가명 토큰만 사용합니다.
  const usePlaceholder = !!name && name !== '학생';
  const lines = [];

  lines.push("당신은 한국 학원의 따뜻한 영어 담당 선생님입니다. 선생님이 짧게 적은 관찰 메모를 학부모님께 보내는 '담당 선생님 한마디' 2~3문장(공백 포함 90~180자)으로 자연스럽게 풀어 다듬어 주세요.");
  lines.push('');
  lines.push('[학생 정보]');
  if (usePlaceholder) {
    lines.push(`- 학생 이름: ${STUDENT_PLACEHOLDER} (실제 이름이 가려진 자리표시자 토큰입니다. 토큰을 다른 말로 바꾸거나 풀어 쓰지 마세요.)`);
    lines.push(`- 이름은 문장 전체에서 "${STUDENT_PLACEHOLDER}" 토큰을 그대로 써서 딱 1회만 부르고(예: "${STUDENT_PLACEHOLDER}이가", "${STUDENT_PLACEHOLDER}는"), 토큰을 풀어 쓰거나 이름을 줄인 표현으로 다시 부르거나 반복하지 않습니다.`);
  } else {
    lines.push('- 학생 이름: 없음 (이름이나 "학생"이라는 말을 억지로 넣지 않습니다)');
  }
  if (GRADES.includes(gradeStr)) lines.push(`- 학년: ${gradeStr}`);
  lines.push(`- 말투 유형: ${toneInfo.label}`);
  lines.push(`- 이 말투의 방향: ${toneInfo.direction}`);
  lines.push('');
  lines.push('[선생님 메모]');
  lines.push(memo);
  lines.push('');
  lines.push('[꼭 지킬 것]');
  lines.push('1. 메모의 뜻을 학부모님이 읽기 편한 따뜻한 문장으로 자연스럽게 풀어 주되, 메모에 없는 구체적인 사실이나 배경(점수·등수·시험 결과, 기간 표현("이번 달" 등), 특정 활동·학습법·수업 에피소드)은 지어내지 않습니다.');
  lines.push('2. 과한 미사여구("빛나는 미래", "무한한 가능성", "열정적으로", "큰 잠재력", "최고의 선택")를 쓰지 않습니다. 실제 학원 선생님이 학부모님께 보내는 담백하고 따뜻한 존댓말로 씁니다.');
  lines.push('3. "~했음을 확인했습니다", "~로 판단됩니다", "~로 평가됩니다" 같은 보고서·평가서 말투를 쓰지 않습니다.');
  lines.push('4. 이모지·이모티콘·불릿 기호·번호·따옴표·제목 없이 순수한 문장으로만 씁니다.');
  lines.push('5. 2~3문장, 공백 포함 90~180자 안에서 씁니다.');
  lines.push('6. 메모의 짧은 키워드(예: "어휘력이 향상했고 스피킹이 자연스러움")는 의미를 살려 조금 더 풀어서, 읽는 학부모님이 학생의 모습을 그려 볼 수 있는 문장으로 씁니다.');
  lines.push('7. "어머님", "학부모님" 같은 호칭이나 인사말로 시작하지 않고, 바로 학생 이야기로 시작합니다.');
  lines.push('');
  lines.push('[출력 형식]');
  lines.push('다듬은 "담당 선생님 한마디" 본문만 출력하세요. 설명, 인사말, 제목, 따옴표, 마크다운을 붙이지 마세요.');
  return lines.join('\n');
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function safeMessage(value, max = 500) {
  return String(value == null ? '' : value).replace(/\r/g, ' ').replace(/\n+/g, ' ').trim().slice(0, max);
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

function stripWrappingQuotes(text) {
  let t = String(text || '').trim();
  const pairs = [['"', '"'], ['“', '”'], ['‘', '’'], ["'", "'"], ['「', '」'], ['『', '』']];
  let changed = true;
  while (changed) {
    changed = false;
    for (const [l, r] of pairs) {
      if (t.length > 1 && t.startsWith(l) && t.endsWith(r)) {
        const inner = t.slice(l.length, t.length - r.length);
        // 안쪽에 같은 따옴표가 짝으로 있는 경우(예: "가" 와 "나")에는 전체를 감싼 것이 아니므로 건너뜁니다.
        if (inner && !inner.includes(l) && !inner.includes(r)) {
          t = inner.trim();
          changed = true;
        }
      }
    }
  }
  return t;
}

function cleanPolished(raw) {
  let text = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n').trim();
  if (!text) return '';
  // 코드 펜스 제거
  text = text.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/i, '').trim();
  // "선생님 한마디:" 같은 머리말 제거
  text = text.replace(/^(?:담당\s*)?(?:선생님\s*)?한마디\s*[:：-]\s*/i, '').trim();
  // 전체를 감싼 따옴표 제거
  text = stripWrappingQuotes(text);
  // 불릿·번호·굵게 표시 제거
  text = text.replace(/^\s*(?:[-*•·]|\d+[.)])\s+/gm, '');
  text = text.replace(/\*\*(.+?)\*\*/g, '$1');
  // __STUDENT__ 가명 토큰은 마크다운 굵게(__text__) 제거 대상에서 보호합니다.
  text = text.replace(/__([^_]+?)__/g, (m) => (m === STUDENT_PLACEHOLDER ? m : m.slice(2, -2)));
  // 줄 끝 공백·과한 빈 줄 정리
  text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length > MAX_OUTPUT_LENGTH) {
    const cut = text.slice(0, MAX_OUTPUT_LENGTH);
    const sentenceEnd = cut.match(/^[\s\S]*[.!?](?=\s|$)/);
    text = (sentenceEnd ? sentenceEnd[0] : cut).trim();
  }
  return text;
}

function extractResponseText(apiResponse) {
  const candidate = apiResponse && Array.isArray(apiResponse.candidates) ? apiResponse.candidates[0] : null;
  const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
    ? candidate.content.parts
    : [];
  return parts
    .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
    .join('')
    .trim();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 텍스트 다듬기: JSON 스키마 없이 본문 텍스트만 받습니다. (2.5 계열만 thinkingBudget: 0, 3.x 는 생략)
function buildGeminiBody(model, prompt) {
  return {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.55,
      topP: 0.9,
      maxOutputTokens: 512,
      ...(supportsThinkingBudgetZero(model) ? { thinkingConfig: { thinkingBudget: 0 } } : {})
    }
  };
}

// 실패를 재시도 가능(과부하·한도·모델 미제공·일시 오류)과 즉시 종료(키 오류 등)로 분류합니다.
function classifyFailure(status, detail) {
  const text = detail || '';
  if (INVALID_KEY_RE.test(text) || status === 401 || status === 403) return { retryable: false, kind: 'auth' };
  if (status === 404) return { retryable: true, kind: 'model_unavailable' };
  if (RETRYABLE_STATUS.has(status)) return { retryable: true, kind: status === 429 ? 'quota' : 'demand' };
  if (status === 400 && MODEL_PARAM_HINT_RE.test(text)) return { retryable: true, kind: 'model_param' };
  if (RETRYABLE_MESSAGE_RE.test(text)) return { retryable: true, kind: 'demand' };
  return { retryable: false, kind: 'upstream' };
}

// 모델 1개에 대한 단일 시도. 시도별 타임아웃을 넘기면 AbortController 로 끊고 다음 모델로 넘어갑니다.
async function callGeminiModel({ model, prompt, apiKey, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  const startedAt = Date.now();

  try {
    const upstream = await fetch(`${API_BASE}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(buildGeminiBody(model, prompt)),
      signal: controller.signal
    });

    if (!upstream.ok) {
      const rawError = await upstream.text().catch(() => '');
      let detail = '';
      try {
        const parsedErr = JSON.parse(rawError);
        detail = safeMessage(parsedErr && parsedErr.error && parsedErr.error.message, 500);
      } catch (e) {
        detail = safeMessage(rawError, 500);
      }
      const cleanDetail = apiKey ? detail.split(apiKey).join('[key]') : detail;
      const { retryable, kind } = classifyFailure(upstream.status, cleanDetail);
      return { ok: false, model, status: upstream.status, detail: cleanDetail, kind, retryable, elapsedMs: Date.now() - startedAt };
    }

    const geminiData = await upstream.json().catch(() => null);
    const elapsedMs = Date.now() - startedAt;
    const text = extractResponseText(geminiData);
    const candidate = geminiData && Array.isArray(geminiData.candidates) ? geminiData.candidates[0] : null;
    const finishReason = candidate ? candidate.finishReason || '' : '';
    const blockReason = geminiData && geminiData.promptFeedback ? geminiData.promptFeedback.blockReason || '' : '';
    const polished = cleanPolished(text);

    if (!polished) {
      return { ok: false, model, status: 502, detail: '', elapsedMs, kind: 'empty', retryable: false, finishReason, blockReason };
    }

    return { ok: true, model, status: 200, elapsedMs, polished };
  } catch (fetchErr) {
    const elapsedMs = Date.now() - startedAt;
    if (fetchErr && fetchErr.name === 'AbortError') {
      return { ok: false, model, status: 504, detail: '', kind: 'timeout', retryable: true, elapsedMs };
    }
    return { ok: false, model, status: 502, detail: safeMessage(fetchErr && fetchErr.message, 300), elapsedMs, kind: 'network', retryable: true };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async function handler(req, res) {
  // 상태 확인용 GET
  if (req.method === 'GET') {
    const cfg = getConfig();
    const gate = getAcademyGate();
    return sendJson(res, 200, {
      ok: true,
      service: 'pamus-exam-report-polish-note',
      method: 'POST',
      model: cfg.primary,
      fallbackModels: cfg.fallbacks,
      models: cfg.chain,
      tones: Object.keys(TONES),
      hasServerKey: Boolean((process.env.GEMINI_API_KEY || '').trim()),
      hasDatabase: gate.dbConfigured,
      requiresAcademyCode: gate.requireCode,
      message: 'POST 요청으로 { memo: "어휘력이 향상했고 스피킹이 자연스러움", tone: "praise", studentName: "__STUDENT__", academyCode: "pamus-..." } 를 보내면 선택한 말투로 다듬은 선생님 한마디를 돌려줍니다. 실제 이름은 보내지 않고 브라우저에서만 복원합니다.'
    });
  }
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    res.end();
    return;
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    return sendJson(res, 405, {
      ok: false,
      code: 'METHOD_NOT_ALLOWED',
      error: 'POST 요청만 지원합니다.'
    });
  }

  const startedAt = Date.now();
  const usageCtx = { code: null, academyName: null, model: '', logged: false };

  // 모든 응답은 finish() 로 나가며, 학원 초대 코드가 확인된 요청은 pamus_usage_logs 에 기록합니다.
  // 한마디 다듬기는 image_count: 0 으로 남겨 시험지 AI 분석(image_count ≥ 1)과 구분합니다.
  // 로깅 실패는 try/catch 로 삼켜 다듬기 응답을 망가뜨리지 않습니다.
  async function finish(status, payload) {
    try {
      if (usageCtx.code && !usageCtx.logged) {
        usageCtx.logged = true;
        const meta = payload && payload.meta && typeof payload.meta === 'object' ? payload.meta : {};
        const attempts = Array.isArray(meta.attempts) ? meta.attempts : [];
        const lastAttemptModel = attempts.length ? attempts[attempts.length - 1].model : '';
        const model = String(meta.model || lastAttemptModel || meta.requestedModel || usageCtx.model || '').slice(0, 80);
        const row = {
          code: usageCtx.code,
          academy_name: usageCtx.academyName,
          image_count: 0,
          model: model || null,
          ok: status === 200 && payload && payload.ok === true,
          status_code: status,
          elapsed_ms: Math.max(0, Date.now() - startedAt)
        };
        const logged = await supabase.insertUsageLog(row);
        if (!logged || !logged.ok) {
          console.error('[polish-note] usage log failed:', logged && logged.status, logged && logged.error);
        }
      }
    } catch (e) {
      console.error('[polish-note] usage log error:', safeMessage(e && e.message, 200));
    }
    return sendJson(res, status, payload);
  }

  try {
    const payload = parseBody(req);

    // ---- 학원 초대 코드 검증 (/api/analyze 와 동일: DB 설정 시 필수, REQUIRE_ACADEMY_CODE=false 면 선택) ----
    const gate = getAcademyGate();
    const rawCode = supabase.normalizeCode(payload.academyCode || payload.code || '');

    if (gate.dbConfigured) {
      if (!rawCode) {
        if (gate.requireCode) {
          return sendJson(res, 401, {
            ok: false,
            code: 'ACADEMY_CODE_REQUIRED',
            error: '유효한 학원 초대 코드를 입력해 주세요.',
            message: '한마디 다듬기를 쓰려면 학원 초대 코드를 한 번만 입력해 주세요.'
          });
        }
      } else if (!supabase.isValidCode(rawCode)) {
        return sendJson(res, 401, {
          ok: false,
          code: 'INVALID_ACADEMY_CODE',
          error: '유효한 학원 초대 코드를 입력해 주세요.'
        });
      } else {
        const found = await supabase.getAcademy(rawCode);
        if (!found.ok) {
          console.error('[polish-note] academy lookup failed:', found.status, found.error);
          return sendJson(res, 503, {
            ok: false,
            code: 'USAGE_DB_ERROR',
            error: '사용량 서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'
          });
        }
        const academy = found.data;
        if (!academy) {
          return sendJson(res, 401, {
            ok: false,
            code: 'INVALID_ACADEMY_CODE',
            error: '유효한 학원 초대 코드를 입력해 주세요.'
          });
        }
        if (academy.active === false) {
          return sendJson(res, 403, {
            ok: false,
            code: 'ACADEMY_INACTIVE',
            error: '사용이 중지된 초대 코드입니다. 관리자에게 문의해 주세요.'
          });
        }
        usageCtx.code = academy.code;
        usageCtx.academyName = academy.name;
      }
    }

    const serverKey = (process.env.GEMINI_API_KEY || '').trim();
    const requestKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    const apiKey = serverKey || requestKey;

    if (!apiKey) {
      return finish(400, {
        ok: false,
        code: 'NO_API_KEY',
        error: 'API 키를 설정해 주세요.',
        message: '앱의 [API 키 설정]에서 무료 Gemini API 키를 입력하거나, Vercel 환경변수 GEMINI_API_KEY를 설정해 주세요.'
      });
    }

    let memo = validateMemo(payload.memo);
    const toneKey = normalizeTone(payload.tone);
    const rawStudentName = cleanStr(payload.studentName || payload.student || '').slice(0, 30);
    // 이중 안전장치: 실명이 실수로 전달돼도 프롬프트에 남지 않도록 메모 속 이름도 토큰으로 치환합니다.
    const looksLikePlaceholder = !rawStudentName || rawStudentName === STUDENT_PLACEHOLDER || rawStudentName === '학생';
    const nameNeutralized = !looksLikePlaceholder;
    if (nameNeutralized) {
      memo = neutralizeMemoName(memo, rawStudentName);
    }
    const placeholderMode = rawStudentName && rawStudentName !== '학생';
    const prompt = buildPrompt({
      memo,
      tone: toneKey,
      studentName: placeholderMode ? STUDENT_PLACEHOLDER : '',
      grade: payload.grade || ''
    });

    const cfg = getConfig();
    usageCtx.model = cfg.primary;
    const deadline = startedAt + cfg.totalBudgetMs;
    const attempts = [];
    let lastFailure = null;

    // 1차 기본 모델 → 실패 시 짧은 백오프 후 검증된 예비 모델로 순서대로 전환합니다.
    for (let i = 0; i < cfg.chain.length; i++) {
      const model = cfg.chain[i];

      if (i > 0) {
        const remainingAfterBackoff = deadline - Date.now() - cfg.backoffMs - RESPONSE_RESERVE_MS;
        if (remainingAfterBackoff < cfg.minAttemptMs) break;
        await sleep(cfg.backoffMs);
      }

      const remaining = deadline - Date.now() - RESPONSE_RESERVE_MS;
      if (remaining < cfg.minAttemptMs) break;

      const cap = i === 0 ? cfg.firstTimeoutMs : cfg.fallbackTimeoutMs;
      const timeoutMs = Math.min(cap, remaining);

      const attempt = await callGeminiModel({ model, prompt, apiKey, timeoutMs });
      attempts.push({
        model,
        ok: attempt.ok,
        status: attempt.status,
        elapsedMs: attempt.elapsedMs,
        ...(attempt.ok ? {} : { kind: attempt.kind, retryable: attempt.retryable })
      });

      if (attempt.ok) {
        return finish(200, {
          ok: true,
          polished: attempt.polished,
          meta: {
            model,
            requestedModel: cfg.primary,
            fallbackUsed: i > 0,
            attemptedModels: attempts.map((a) => a.model),
            attempts,
            tone: toneKey,
            keySource: serverKey ? 'server' : 'client',
            academy: usageCtx.code ? { code: usageCtx.code, name: usageCtx.academyName } : null,
            privacy: { placeholder: STUDENT_PLACEHOLDER, placeholderUsed: !!placeholderMode, nameNeutralized: nameNeutralized },
            elapsedMs: Date.now() - startedAt
          }
        });
      }

      lastFailure = attempt;
      console.error(`[polish-note] attempt ${i + 1}/${cfg.chain.length} failed: ${model} status=${attempt.status} kind=${attempt.kind} retryable=${attempt.retryable} detail=${attempt.detail || '-'}`);

      // API 키 오류·잘못된 요청처럼 다른 모델로 다시 시도해도 결과가 같은 오류는 즉시 종료합니다.
      if (!attempt.retryable) break;
    }

    const failureMeta = {
      requestedModel: cfg.primary,
      fallbackUsed: attempts.length > 1,
      attemptedModels: attempts.map((a) => a.model),
      attempts,
      tone: toneKey,
      keySource: serverKey ? 'server' : 'client',
      academy: usageCtx.code ? { code: usageCtx.code, name: usageCtx.academyName } : null,
      elapsedMs: Date.now() - startedAt,
      ...(lastFailure && lastFailure.detail ? { lastError: safeMessage(lastFailure.detail, 200) } : {})
    };

    // 시간 예산 안에서 시도 자체를 못 한 경우
    if (!lastFailure) {
      return finish(504, {
        ok: false,
        code: 'GEMINI_TIMEOUT',
        error: 'AI 다듬기 시간이 초과되었습니다.',
        message: 'AI 다듬기 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.',
        meta: failureMeta
      });
    }

    if (lastFailure.kind === 'auth') {
      return finish(401, {
        ok: false,
        code: 'INVALID_API_KEY',
        error: 'Gemini API 키가 올바르지 않거나 사용 권한이 없습니다.',
        message: 'API 키를 다시 확인해 주세요. Google AI Studio에서 발급한 키인지 확인하면 좋습니다.' + (lastFailure.detail ? ` (${lastFailure.detail})` : ''),
        meta: failureMeta
      });
    }
    if (lastFailure.kind === 'empty') {
      return finish(502, {
        ok: false,
        code: 'EMPTY_RESPONSE',
        error: 'AI가 다듬은 문장을 만들지 못했습니다.',
        message: lastFailure.finishReason === 'MAX_TOKENS'
          ? '메모를 조금 짧게 줄여 다시 시도해 주세요.'
          : '잠시 후 다시 시도해 주세요.',
        meta: failureMeta
      });
    }
    if (!lastFailure.retryable) {
      return finish(502, {
        ok: false,
        code: 'GEMINI_ERROR',
        error: 'Gemini API 호출에 실패했습니다.',
        message: '잠시 후 다시 시도해 주세요.' + (lastFailure.detail ? ` (${lastFailure.detail})` : ''),
        meta: failureMeta
      });
    }
    if (lastFailure.kind === 'quota') {
      return finish(429, {
        ok: false,
        code: 'GEMINI_QUOTA',
        error: 'Gemini API 무료 사용량을 초과했거나 요청이 많습니다.',
        message: '여러 Gemini 모델로 자동 재시도했지만 모두 사용량 초과·과부하 상태였습니다. 1~2분 뒤 다시 시도해 주세요. 계속되면 Google AI Studio에서 사용량을 확인해 주세요.',
        meta: failureMeta
      });
    }
    if (lastFailure.kind === 'timeout') {
      return finish(504, {
        ok: false,
        code: 'GEMINI_TIMEOUT',
        error: 'AI 다듬기 시간이 초과되었습니다.',
        message: '여러 Gemini 모델로 시도했지만 시간 안에 다듬기를 마치지 못했습니다. 잠시 후 다시 시도해 주세요.',
        meta: failureMeta
      });
    }
    if (lastFailure.kind === 'network') {
      return finish(502, {
        ok: false,
        code: 'UPSTREAM_UNREACHABLE',
        error: 'AI 다듬기 서버에 연결하지 못했습니다.',
        message: 'AI 다듬기 서버에 연결하지 못했습니다. 네트워크 상태를 확인한 뒤 잠시 후 다시 시도해 주세요.',
        meta: failureMeta
      });
    }
    return finish(503, {
      ok: false,
      code: 'GEMINI_UNAVAILABLE',
      error: 'AI 모델이 일시적으로 응답하지 않습니다.',
      message: '지금 Gemini AI 모델이 잠시 붐비고 있어 다듬기를 끝내지 못했어요. 여러 모델로 자동으로 다시 시도했지만 모두 응답하지 않았습니다. 1~2분 뒤 다시 눌러 주세요.',
      meta: failureMeta
    });
  } catch (err) {
    if (err && err.statusCode) {
      return finish(err.statusCode, {
        ok: false,
        code: err.code || 'BAD_REQUEST',
        error: err.message || '요청을 처리하지 못했습니다.'
      });
    }
    console.error('[polish-note] unexpected error:', safeMessage(err && err.stack ? err.stack : err, 800));
    return finish(500, {
      ok: false,
      code: 'INTERNAL_ERROR',
      error: '서버 내부 오류가 발생했습니다.',
      message: '잠시 후 다시 시도해 주세요.'
    });
  }
};

// 단위 테스트에서 직접 검증할 수 있도록 내부 도우미를 함께 노출합니다.
module.exports.TONES = TONES;
module.exports.normalizeTone = normalizeTone;
module.exports.normalizeMemo = normalizeMemo;
module.exports.validateMemo = validateMemo;
module.exports.buildPrompt = buildPrompt;
module.exports.cleanPolished = cleanPolished;
module.exports.nameWithJosa = nameWithJosa;
module.exports.hasHangulBatchim = hasHangulBatchim;
module.exports.getConfig = getConfig;
module.exports.getAcademyGate = getAcademyGate;
module.exports.STUDENT_PLACEHOLDER = STUDENT_PLACEHOLDER;
module.exports.neutralizeMemoName = neutralizeMemoName;
