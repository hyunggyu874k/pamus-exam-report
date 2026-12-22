/**
 * POST /api/analyze
 * 시험지 사진(최대 8장)을 Google Gemini API로 분석해
 * 파머스영어 내신 리포트(app)의 데이터 구조와 1:1로 맞는 JSON을 반환합니다.
 *
 * API 키 우선순위
 *   1) Vercel 환경변수 process.env.GEMINI_API_KEY (서버 공용 키)
 *   2) 요청 본문의 apiKey (학원 원장님이 브라우저에 1회 입력한 BYOK 키)
 * 둘 다 없으면 400 NO_API_KEY 안내 JSON을 반환합니다.
 */

const MODEL = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim() || 'gemini-3.5-flash-lite';
// Gemini 2.5 계열만 thinkingBudget: 0(사고 토큰 끄기)을 허용합니다. 3.x 이상에 보내면 400 INVALID_ARGUMENT가 납니다.
const SUPPORTS_THINKING_BUDGET_ZERO = /^gemini-2\.5/i.test(MODEL);
const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_IMAGES = 8;
// Vercel Functions 요청 본문 한도는 4.5MB입니다. JSON·여유분을 남기고 base64 문자 수를 제한합니다.
const MAX_TOTAL_BASE64_CHARS = 4_300_000;
const GEMINI_TIMEOUT_MS = 55_000;

const GRADES = ['초5', '초6', '중1', '중2', '중3', '고1', '고2', '고3'];
const AREA_KEYS = ['vocab', 'grammar', 'reading', 'writing'];
const WRONG_AREAS = ['어휘', '어법', '독해', '서술형', '듣기·기타'];
const WRONG_REASONS = ['개념 부족', '어휘 혼동', '지문 오독', '서술형 감점', '단순 실수'];
const ALLOWED_MIME = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/gif'
]);

const AREA_SCHEMA = {
  type: 'OBJECT',
  properties: {
    correct: { type: 'INTEGER', description: '맞은 문항 수 (0 이상)' },
    total: { type: 'INTEGER', description: '해당 영역 전체 문항 수 (0 이상)' }
  },
  required: ['correct', 'total'],
  propertyOrdering: ['correct', 'total']
};

const REPORT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    name: { type: 'STRING', description: '학생 이름. 사진에 없으면 빈 문자열' },
    school: { type: 'STRING', description: '학교명. 사진에 없으면 빈 문자열' },
    grade: { type: 'STRING', description: '학년(초5~고3 중 하나). 사진에 없으면 빈 문자열' },
    period: { type: 'STRING', description: '시험명/시기. 예: 2026년 2학기 기말고사. 사진에 없으면 빈 문자열' },
    score: { type: 'NUMBER', description: '획득 점수(또는 영역별 정답률로 계산한 예상 점수)' },
    maxScore: { type: 'NUMBER', description: '만점. 모르면 100' },
    delta: { type: 'STRING', description: '직전 시험 대비 점수 변화. 예: +6점. 사진에 없으면 빈 문자열' },
    areas: {
      type: 'OBJECT',
      properties: {
        vocab: AREA_SCHEMA,
        grammar: AREA_SCHEMA,
        reading: AREA_SCHEMA,
        writing: AREA_SCHEMA
      },
      required: ['vocab', 'grammar', 'reading', 'writing'],
      propertyOrdering: ['vocab', 'grammar', 'reading', 'writing']
    },
    wrongs: {
      type: 'ARRAY',
      description: '핵심 오답 문항 목록 (최대 7개)',
      items: {
        type: 'OBJECT',
        properties: {
          num: { type: 'STRING', description: '문항 표기. 예: 9번, 서술형 3' },
          area: { type: 'STRING', enum: WRONG_AREAS },
          reason: { type: 'STRING', enum: WRONG_REASONS },
          note: { type: 'STRING', description: '오답 원인과 다시 볼 핵심 포인트 (한국어 1문장)' }
        },
        required: ['num', 'area', 'reason', 'note'],
        propertyOrdering: ['num', 'area', 'reason', 'note']
      }
    },
    improve: { type: 'STRING', description: '앞으로 보완할 점 · 학습 전략 (한국어 3~4문장)' },
    homeCoach: { type: 'STRING', description: '가정 내 가벼운 코칭 (한국어 1~2문장)' },
    examTrend: { type: 'STRING', description: '이번 학교 시험의 출제 경향과 난이도 분석 (한국어 2~3문장, 90~170자)' },
    strengths: { type: 'STRING', description: '이번 시험에서 잘한 점 · 학생의 강점 칭찬 (한국어 2문장, 60~120자)' },
    roadmap: {
      type: 'ARRAY',
      description: '다음 내신까지 3단계 학습 로드맵 (정확히 3개)',
      items: {
        type: 'OBJECT',
        properties: {
          step: { type: 'STRING', description: '단계명. 예: 1단계 · 기초 다지기' },
          detail: { type: 'STRING', description: '이 단계에서 할 학습 내용 (한국어 1문장, 30~60자)' }
        },
        required: ['step', 'detail'],
        propertyOrdering: ['step', 'detail']
      }
    }
  },
  required: ['name', 'school', 'grade', 'period', 'score', 'maxScore', 'delta', 'areas', 'wrongs', 'improve', 'homeCoach', 'examTrend', 'strengths', 'roadmap'],
  propertyOrdering: ['name', 'school', 'grade', 'period', 'score', 'maxScore', 'delta', 'areas', 'wrongs', 'improve', 'homeCoach', 'examTrend', 'strengths', 'roadmap']
};

const PROMPT = `당신은 한국 학원의 영어 내신 분석 담당 교사입니다. 첨부한 시험지 사진(여러 장, 최대 8장)을 꼼꼼히 읽고, 학부모님께 발송할 1장 내신 분석·코칭 리포트 JSON을 작성하세요.

[사진 판독 규칙]
1. 사진에서 확인되는 정보만 사실대로 추출합니다. 보이지 않는 학생 이름·학교·직전 점수는 지어내지 말고 빈 문자열("")로 둡니다.
2. 시험지에 채점 표시(○, ×, 점수, 감점, 빨간 펜 등)가 있으면 정확히 반영합니다.
3. 문항을 영역별(어휘, 어법, 독해, 서술형)로 분류해 맞은 수/전체 문항을 셉니다. 서술형은 부분 점수·감점 문항도 틀린 문항으로 포함합니다.
4. 전체 점수가 사진에 없으면 영역별 정답률로 예상 점수를 계산합니다: round((전체 맞은 수 / 전체 문항 수) × maxScore). 만점이 보이지 않으면 100으로 둡니다.
5. 시험 범위·시험명(예: 2026년 2학기 기말고사)이 보이면 period에 적고, 모르면 ""로 둡니다. 연도는 사진에 있는 경우만 적습니다.
6. 학년은 초5, 초6, 중1, 중2, 중3, 고1, 고2, 고3 중 하나로 적고, 확실하지 않으면 ""로 둡니다.

[작성 규칙]
- wrongs: 핵심 오답 문항을 최대 7개까지 고릅니다. 각 항목은 다음 형식으로 작성합니다.
  · num: "9번", "서술형 3"처럼 문항 표기
  · area: "어휘" | "어법" | "독해" | "서술형" | "듣기·기타" 중 하나
  · reason: "개념 부족" | "어휘 혼동" | "지문 오독" | "서술형 감점" | "단순 실수" 중 문항 성격에 맞는 하나
  · note: 왜 틀렸는지 + 다시 볼 핵심 포인트를 한국어 1문장(35~70자)로 구체적으로
- improve: 앞으로 2~4주간 학원에서 집중할 학습 전략. 담당 강사가 학부모님께 설명하는 담백한 존댓말로 3~4문장(220~340자).
- homeCoach: 가정에서 부담 없이 해 주실 수 있는 격려·루틴 조언. 따뜻한 존댓말 1~2문장(80~140자).
- examTrend: 이번 학교 시험 자체의 출제 경향과 난이도 분석. 사진에서 확인되는 문항 구성(지문 길이, 추론·어법 비중, 서술형 출제 방식, 체감 난이도 등)을 근거로 "이번 ○○중 시험은 ~했습니다"처럼 학교 시험을 정확히 꿰뚫고 있음을 보여 주는 담백한 존댓말 2~3문장(90~170자). 사진으로 확인할 수 없는 내용은 단정하지 말고 확인된 범위에서 적습니다.
- strengths: 이번 시험에서 학생이 잘한 점과 강점 칭찬. 영역별 정답률·맞은 문항 등 확인된 근거를 바탕으로 2문장(60~120자), 따뜻한 존댓말로 적습니다.
- roadmap: 다음 내신까지의 3단계 학습 로드맵. 정확히 3개를 만들고, step은 "1단계 · 기초 다지기", "2단계 · 유형 변형", "3단계 · 실전 모의" 형식의 단계명으로, detail은 이번 시험의 약점을 보완할 구체적인 학습 행동을 한국어 1문장(30~60자)으로 적습니다.
- delta: 직전 시험 대비 점수 변화가 사진에 보이면 "+6점"처럼 적고, 없으면 ""로 둡니다.
- 반드시 정해진 JSON 스키마만 정확히 출력하세요. 마크다운이나 설명 문장을 덧붙이지 마세요.`;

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

function normalizeImage(item, index) {
  let mimeType = 'image/jpeg';
  let data = '';

  if (typeof item === 'string') {
    const str = item.trim();
    const match = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/s.exec(str);
    if (match) {
      mimeType = (match[1] || 'image/jpeg').toLowerCase();
      data = match[2];
    } else {
      data = str;
    }
  } else if (item && typeof item === 'object') {
    const src = item.inlineData || item.inline_data || item;
    const rawMime = src.mimeType || src.mime_type || 'image/jpeg';
    mimeType = String(rawMime).toLowerCase();
    data = typeof src.data === 'string' ? src.data : '';
    const match = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/s.exec(data.trim());
    if (match) {
      mimeType = (match[1] || mimeType).toLowerCase();
      data = match[2];
    }
  }

  mimeType = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType;
  data = String(data || '').replace(/\s+/g, '');

  if (!data || data.length < 40 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(data)) {
    const err = new Error(`${index + 1}번째 이미지 데이터가 올바르지 않습니다.`);
    err.statusCode = 400;
    err.code = 'INVALID_IMAGE';
    throw err;
  }
  if (!ALLOWED_MIME.has(mimeType)) {
    const err = new Error(`${index + 1}번째 이미지는 지원하지 않는 형식입니다 (${mimeType}). JPG·PNG·WebP로 올려 주세요.`);
    err.statusCode = 400;
    err.code = 'INVALID_IMAGE_TYPE';
    throw err;
  }
  return { mimeType, data };
}

function normalizeImages(payload) {
  const rawList = payload.images || payload.images_data || payload.files;
  if (!Array.isArray(rawList) || rawList.length === 0) {
    const err = new Error('시험지 사진이 없습니다. 사진을 1장 이상 올려 주세요.');
    err.statusCode = 400;
    err.code = 'NO_IMAGES';
    throw err;
  }
  if (rawList.length > MAX_IMAGES) {
    const err = new Error(`AI 분석은 한 번에 최대 ${MAX_IMAGES}장까지 지원합니다.`);
    err.statusCode = 400;
    err.code = 'TOO_MANY_IMAGES';
    throw err;
  }

  const images = rawList.map((item, i) => normalizeImage(item, i));
  const totalChars = images.reduce((sum, img) => sum + img.data.length, 0);
  if (totalChars > MAX_TOTAL_BASE64_CHARS) {
    const err = new Error('사진 용량이 너무 큽니다. 사진 수를 줄이거나 다시 시도해 주세요.');
    err.statusCode = 413;
    err.code = 'PAYLOAD_TOO_LARGE';
    throw err;
  }
  return images;
}

function normalizeReport(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};

  const cleanText = (value, max = 2000) =>
    String(value == null ? '' : value).replace(/\r\n?/g, '\n').trim().slice(0, max);

  const toNumber = (value) => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
    if (typeof value === 'string') {
      const match = value.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
      return match ? Number(match[0]) : NaN;
    }
    return NaN;
  };
  const toCount = (value) => {
    const n = toNumber(value);
    return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  };
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

  let maxScore = toNumber(src.maxScore);
  if (!Number.isFinite(maxScore) || maxScore < 1) maxScore = 100;
  maxScore = clamp(Math.round(maxScore), 1, 200);

  const areas = {};
  AREA_KEYS.forEach((key) => {
    const a = src.areas && typeof src.areas === 'object' ? src.areas[key] : null;
    let total = toCount(a && a.total);
    let correct = toCount(a && a.correct);
    if (total === 0 && correct > 0) total = correct;
    if (correct > total) correct = total;
    areas[key] = { correct, total };
  });

  const sumCorrect = AREA_KEYS.reduce((sum, key) => sum + areas[key].correct, 0);
  const sumTotal = AREA_KEYS.reduce((sum, key) => sum + areas[key].total, 0);

  let score = toNumber(src.score);
  if (!Number.isFinite(score) && sumTotal > 0) {
    score = Math.round((sumCorrect / sumTotal) * maxScore);
  }
  score = Number.isFinite(score) ? clamp(Math.round(score), 0, maxScore) : null;

  const wrongs = Array.isArray(src.wrongs)
    ? src.wrongs
        .slice(0, 12)
        .map((w) => {
          const o = w && typeof w === 'object' ? w : {};
          const area = cleanText(o.area, 20);
          const reason = cleanText(o.reason, 20);
          return {
            num: cleanText(o.num, 40),
            area: WRONG_AREAS.includes(area) ? area : '듣기·기타',
            reason: WRONG_REASONS.includes(reason) ? reason : '개념 부족',
            note: cleanText(o.note, 400)
          };
        })
        .filter((w) => w.num || w.note)
        .slice(0, 7)
    : [];

  let grade = cleanText(src.grade, 10);
  if (!GRADES.includes(grade)) grade = '';

  let improve = cleanText(src.improve, 1200);
  if (!improve) {
    improve = '이번 시험에서 확인된 오답 문항을 중심으로 개념을 다시 점검하고, 유사 유형 문제를 반복 연습하며 약점을 보완하겠습니다.';
  }

  let homeCoach = cleanText(src.homeCoach, 600);
  if (!homeCoach) {
    homeCoach = '틀린 문항을 함께 살펴보며 스스로 고쳐 본 과정을 충분히 칭찬해 주세요.';
  }

  // 새 3블록: 출제 경향·강점 칭찬·3단계 학습 로드맵 (없으면 빈 값 → 앱에서 해당 블록 숨김)
  const examTrend = cleanText(src.examTrend, 600);
  const strengths = cleanText(src.strengths, 600);
  const roadmap = Array.isArray(src.roadmap)
    ? src.roadmap
        .slice(0, 3)
        .map((item) => {
          const o = item && typeof item === 'object' ? item : {};
          return {
            step: cleanText(o.step, 60),
            detail: cleanText(o.detail, 240)
          };
        })
        .filter((it) => it.step || it.detail)
    : [];

  return {
    name: cleanText(src.name, 80),
    school: cleanText(src.school, 80),
    grade,
    period: cleanText(src.period, 120),
    score,
    maxScore,
    delta: cleanText(src.delta, 40),
    areas,
    wrongs,
    improve,
    homeCoach,
    examTrend,
    strengths,
    roadmap
  };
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

module.exports = async function handler(req, res) {
  // 상태 확인용 GET (브라우저에서 주소를 열어도 404 대신 함수가 살아 있음을 확인할 수 있습니다.)
  if (req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      service: 'pamus-exam-report-analyze',
      method: 'POST',
      model: MODEL,
      maxImages: MAX_IMAGES,
      hasServerKey: Boolean((process.env.GEMINI_API_KEY || '').trim()),
      message: 'POST 요청으로 { images: [...] } 를 보내면 시험지 사진을 분석합니다.'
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

  try {
    const payload = parseBody(req);

    const serverKey = (process.env.GEMINI_API_KEY || '').trim();
    const requestKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    const apiKey = serverKey || requestKey;

    if (!apiKey) {
      return sendJson(res, 400, {
        ok: false,
        code: 'NO_API_KEY',
        error: 'API 키를 설정해 주세요.',
        message: '앱의 [API 키 설정]에서 무료 Gemini API 키를 입력하거나, Vercel 환경변수 GEMINI_API_KEY를 설정해 주세요.'
      });
    }

    const images = normalizeImages(payload);

    const startedAt = Date.now();
    const parts = [{ text: PROMPT }].concat(
      images.map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.data } }))
    );

    const body = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0.15,
        topP: 0.9,
        maxOutputTokens: 8192,
        responseMimeType: 'application/json',
        responseSchema: REPORT_SCHEMA,
        mediaResolution: 'MEDIA_RESOLUTION_HIGH',
        // Gemini 2.5 계열은 내부 사고 토큰을 끄고 구조화된 JSON 추출에 집중해 응답을 빠르게 합니다.
        // Gemini 3.x 이상은 thinkingBudget: 0을 거부하므로 thinkingConfig를 보내지 않습니다.
        ...(SUPPORTS_THINKING_BUDGET_ZERO ? { thinkingConfig: { thinkingBudget: 0 } } : {})
      }
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

    let upstream;
    try {
      upstream = await fetch(`${API_BASE}/${encodeURIComponent(MODEL)}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });
    } catch (fetchErr) {
      clearTimeout(timer);
      if (fetchErr && fetchErr.name === 'AbortError') {
        return sendJson(res, 504, {
          ok: false,
          code: 'GEMINI_TIMEOUT',
          error: 'AI 분석 시간이 초과되었습니다.',
          message: '사진 수를 줄이거나 잠시 후 다시 시도해 주세요.'
        });
      }
      console.error('[analyze] fetch failed:', safeMessage(fetchErr && fetchErr.message, 300));
      return sendJson(res, 502, {
        ok: false,
        code: 'UPSTREAM_UNREACHABLE',
        error: 'AI 분석 서버에 연결하지 못했습니다.',
        message: '네트워크 상태를 확인한 뒤 잠시 후 다시 시도해 주세요.'
      });
    }
    clearTimeout(timer);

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
      console.error('[analyze] Gemini error:', upstream.status, cleanDetail);

      if (/API_KEY_INVALID|API key not valid|API key expired|PERMISSION_DENIED|Generative Language API/i.test(cleanDetail)) {
        return sendJson(res, 401, {
          ok: false,
          code: 'INVALID_API_KEY',
          error: 'Gemini API 키가 올바르지 않거나 사용 권한이 없습니다.',
          message: 'API 키를 다시 확인해 주세요. Google AI Studio에서 발급한 키인지 확인하면 좋습니다.' + (cleanDetail ? ` (${cleanDetail})` : '')
        });
      }
      if (upstream.status === 429) {
        return sendJson(res, 429, {
          ok: false,
          code: 'GEMINI_QUOTA',
          error: 'Gemini API 무료 사용량을 초과했거나 요청이 많습니다.',
          message: '잠시 후 다시 시도해 주세요. 계속되면 Google AI Studio에서 사용량을 확인해 주세요.' + (cleanDetail ? ` (${cleanDetail})` : '')
        });
      }
      return sendJson(res, 502, {
        ok: false,
        code: 'GEMINI_ERROR',
        error: 'Gemini API 호출에 실패했습니다.',
        message: '잠시 후 다시 시도해 주세요.' + (cleanDetail ? ` (${cleanDetail})` : '')
      });
    }

    const geminiData = await upstream.json().catch(() => null);
    const text = extractResponseText(geminiData);

    if (!text) {
      const finishReason = geminiData && geminiData.candidates && geminiData.candidates[0]
        ? geminiData.candidates[0].finishReason
        : '';
      const blockReason = geminiData && geminiData.promptFeedback ? geminiData.promptFeedback.blockReason : '';
      console.error('[analyze] empty response:', finishReason || '', blockReason || '');
      return sendJson(res, 502, {
        ok: false,
        code: 'EMPTY_RESPONSE',
        error: 'AI가 분석 결과를 만들지 못했습니다.',
        message: finishReason === 'MAX_TOKENS'
          ? '사진 수를 줄여서 다시 시도해 주세요.'
          : '시험지 사진이 선명한지 확인한 뒤 다시 시도해 주세요.'
      });
    }

    let parsed;
    try {
      const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
      parsed = JSON.parse(cleaned);
    } catch (parseErr) {
      console.error('[analyze] JSON parse failed:', safeMessage(text, 300));
      return sendJson(res, 502, {
        ok: false,
        code: 'INVALID_JSON_RESPONSE',
        error: 'AI 응답을 JSON으로 해석하지 못했습니다.',
        message: '잠시 후 다시 시도해 주세요.'
      });
    }

    const report = normalizeReport(parsed);
    return sendJson(res, 200, {
      ok: true,
      report,
      meta: {
        model: MODEL,
        imageCount: images.length,
        keySource: serverKey ? 'server' : 'client',
        elapsedMs: Date.now() - startedAt
      }
    });
  } catch (err) {
    if (err && err.statusCode) {
      return sendJson(res, err.statusCode, {
        ok: false,
        code: err.code || 'BAD_REQUEST',
        error: err.message || '요청을 처리하지 못했습니다.'
      });
    }
    console.error('[analyze] unexpected error:', safeMessage(err && err.stack ? err.stack : err, 800));
    return sendJson(res, 500, {
      ok: false,
      code: 'INTERNAL_ERROR',
      error: '서버 내부 오류가 발생했습니다.',
      message: '잠시 후 다시 시도해 주세요.'
    });
  }
};
