/**
 * api/_recognition.js
 * AI 사진 인식 오류 누적 데이터 공용 모듈 — 외부 패키지 0개
 *
 * - ERROR_TYPES: 프론트엔드(lib/feedback-client.js FEEDBACK_TYPES)와 동일한 8종 칩
 * - DEFAULT_RULES: 한국 시험지에서 흔한 표기 혼동 기본 내장 주의사항
 * - 수집된 유형·메모를 [반복 인식 오류 주의사항] 프롬프트 섹션(최대 6개 규칙)으로 조립
 * - pamus_recognition_feedback 테이블 조회/저장 헬퍼 (테이블 부재·DB 미설정 시 안전 폴백)
 */
const supabase = require('./_supabase');

const ERROR_TYPES = [
  '채점 기호 혼동(V/빗금/세모)',
  '붉은펜 흐림·번짐',
  '기울기·그림자',
  '손글씨 오독',
  '문항 번호 밀림',
  '서술형 부분점수',
  '페이지 누락/중복',
  '기타 표기'
];

const MAX_PROMPT_RULES = 6;
const MAX_MEMO_LEN = 100;

// 교사 제보 유형 → AI 프롬프트 규칙 문장
const TYPE_RULES = {
  '채점 기호 혼동(V/빗금/세모)': '채점 기호: 빨간 빗금(/)·∨·V·×·X는 오답(감점), ○·동그라미는 정답 표시입니다. 기호 모양만으로 단정하지 말고 옆의 감점·배점 숫자와 함께 확인하세요.',
  '붉은펜 흐림·번짐': '붉은펜이 흐리거나 번진 곳은 감점 숫자·동그라미 위치를 기준으로 읽고, 애매하면 주변 문항 배점 합계와 대조하세요.',
  '기울기·그림자': '사진이 기울었거나 그림자가 진 부분은 문항 번호·배점 행을 따라 다시 정렬해 판독하세요.',
  '손글씨 오독': '손글씨의 0/O, 1/l, 5/S, 6/G처럼 헷갈리는 글자는 문항 맥락으로 구분하고, 확정이 어려우면 추정하지 마세요.',
  '문항 번호 밀림': '페이지 경계에서 문항 번호가 밀려 보이면 번호 연속성으로 실제 번호를 복원하고 답안지 번호와 교차 확인하세요.',
  '서술형 부분점수': '서술형은 문항별 부분 감점(-1, -2 등)과 △ 표시를 구분해 감점 합계로 점수를 계산하세요.',
  '페이지 누락/중복': '중복된 페이지는 페이지 번호·문항 번호로 걸러내고, 누락 페이지가 있으면 확인되는 문항만 집계하세요.',
  '기타 표기': '교사 제보 메모에 적힌 표기 오류를 최우선으로 주의하세요.'
};

// 한국 시험지에서 흔한 표기 혼동 기본 내장 주의사항 (제보가 없어도 항상 프롬프트에 포함)
const DEFAULT_RULES = [
  '채점 기호 혼동 주의: 빨간 빗금(/)·∨·V·×·X는 오답(감점) 표시, ○·동그라미는 정답 표시입니다. 기호만 보고 판단하지 말고 옆의 감점 숫자·배점과 함께 확인하세요.',
  '△·세모 표시나 "-1", "-2" 같은 부분 감점은 틀린 문항으로 분류하되, 적힌 감점 점수만큼만 차감해 전체 점수를 계산하세요. 감점 표시가 없으면 모두 맞은 것으로 단정하지 마세요.',
  '답안지(정답·채점 표시)가 없는 문제지 사진만으로는 정오를 지어내지 말고, 확인되는 문항 구성·학생 풀이 흔적·배점만으로 판독하세요.',
  '문항 번호가 페이지 경계·여백에서 잘리거나 밀려 보이면 앞뒤 번호 연속성으로 실제 번호를 복원하세요.',
  '흐림·번짐·기울기·그림자로 숫자(3/8, 5/6, 1/7)가 헷갈리면 페이지 내 배점표·문항 배점 합계와 대조하고, 확인이 어려우면 추정하지 말고 빈 값으로 두세요.',
  '서술형 문항은 "서술형 1", "서술형 2"처럼 번호와 부분 감점을 문항별로 구분해 읽으세요.'
];

const PERSONAL_RE = /(01[016789][-.\s]?\d{3,4}[-.\s]?\d{4})|([\w.+-]+@[\w-]+\.[\w.-]+)|(\d{6}[-.\s]?\d{7})|(\d{8,})/;

function normalizeMemo(raw) {
  return String(raw == null ? '' : raw).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function hasPersonalInfo(memo) {
  return PERSONAL_RE.test(String(memo || ''));
}

// 오답 번호 라벨은 '9번' / '서술형 3' 형식만 허용 (그 외 자유 텍스트는 저장하지 않음 → 개인정보 유입 차단)
function sanitizeLabel(raw) {
  const s = normalizeMemo(raw).replace(/\s+/g, '');
  if (!s) return '';
  let m = /^(?:서술형|서술)(\d{1,2})(?:번)?(?:문항)?$/.exec(s);
  if (m) {
    const n = Number(m[1]);
    return n >= 1 && n <= 20 ? `서술형 ${n}` : '';
  }
  m = /^(?:제)?(\d{1,3})(?:번)?(?:문항)?$/.exec(s);
  if (m) {
    const n = Number(m[1]);
    return n >= 1 && n <= 999 ? `${n}번` : '';
  }
  return '';
}

function isMissingTableResult(r) {
  if (!r) return false;
  if (r.status === 404) return true;
  return /PGRST205|42P01|Could not find the table|does not exist/i.test(String(r.error || ''));
}

function emptyStats() {
  return { total: 0, byType: [], memos: [], recentMemos: [] };
}

// 조회한 행들을 유형별 건수 TOP · 자주 쓰인 표기 메모 · 최근 메모로 집계
function aggregateFeedback(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const typeCounts = new Map();
  const memoMap = new Map();
  const recentMemos = [];

  list.forEach((row) => {
    const rawTypes = row && row.types;
    const types = (Array.isArray(rawTypes) ? rawTypes : (typeof rawTypes === 'string' ? [rawTypes] : []))
      .map(normalizeMemo)
      .filter((t) => ERROR_TYPES.indexOf(t) !== -1);
    types.forEach((t) => { typeCounts.set(t, (typeCounts.get(t) || 0) + 1); });

    const memo = normalizeMemo(row && row.memo).slice(0, MAX_MEMO_LEN);
    if (memo) {
      const cur = memoMap.get(memo) || { memo: memo, count: 0, lastAt: row.created_at || null };
      cur.count += 1;
      if (row.created_at && (!cur.lastAt || String(row.created_at) > String(cur.lastAt))) cur.lastAt = row.created_at;
      memoMap.set(memo, cur);
      if (recentMemos.length < 12) {
        recentMemos.push({ memo: memo, types: types, created_at: row.created_at || null });
      }
    }
  });

  const byType = ERROR_TYPES
    .map((type) => ({ type: type, count: typeCounts.get(type) || 0 }))
    .filter((x) => x.count > 0)
    .sort((a, b) => (b.count - a.count) || (ERROR_TYPES.indexOf(a.type) - ERROR_TYPES.indexOf(b.type)));

  const memos = Array.from(memoMap.values())
    .sort((a, b) => (b.count - a.count) || String(b.lastAt || '').localeCompare(String(a.lastAt || '')))
    .slice(0, 10);

  return { total: list.length, byType: byType, memos: memos, recentMemos: recentMemos };
}

// 상위 반복 표기 오류 규칙을 최대 6개까지 조립 (피드백 우선 → 기본 내장 규칙으로 채움)
function collectPromptRules(stats) {
  const rules = [];
  const seen = new Set();
  const push = (rule) => {
    const r = normalizeMemo(rule);
    if (!r || seen.has(r) || rules.length >= MAX_PROMPT_RULES) return;
    seen.add(r);
    rules.push(r);
  };

  const src = stats && typeof stats === 'object' ? stats : null;
  const topTypes = src
    ? (Array.isArray(src.byType) ? src.byType : (Array.isArray(src.topTypes) ? src.topTypes : []))
    : [];

  // 1) 자주 발생한 유형 상위 3개 → 유형별 규칙
  topTypes.slice(0, 3).forEach((it) => {
    const type = typeof it === 'string' ? it : (it && it.type);
    if (type && TYPE_RULES[type]) push(TYPE_RULES[type]);
  });

  // 2) 자주 쓰인 교사 제보 표기 메모 상위 2개
  const memos = src && Array.isArray(src.memos) ? src.memos : [];
  memos.slice(0, 2).forEach((m) => {
    const memoText = normalizeMemo(m && m.memo).slice(0, 50).replace(/"/g, "'");
    if (!memoText) return;
    const count = Number(m && m.count) || 1;
    push(`교사 제보 표기 오류${count > 1 ? ` (${count}회 반복)` : ''}: "${memoText}" — 이 표기를 정답/오답으로 잘못 읽지 말고 채점 기호·배점과 대조하세요.`);
  });

  // 3) 나머지는 기본 내장 주의사항으로 채워 항상 6개 규칙을 유지
  DEFAULT_RULES.forEach(push);
  return rules;
}

function buildRecognitionPromptSection(stats) {
  const rules = collectPromptRules(stats);
  return `[반복 인식 오류 주의사항]\n${rules.map((r) => `- ${r}`).join('\n')}`;
}

// ----- 저장/조회 -----
async function fetchFeedbackRows(opts = {}) {
  const lim = Math.min(Math.max(1, Number(opts.limit) || 500), 1000);
  return supabase.rest('pamus_recognition_feedback', {
    env: opts.env,
    timeoutMs: opts.timeoutMs || 2500,
    query: {
      select: 'id,academy_code,types,memo,had_baseline,score_diff,wrong_count_diff,wrong_added,wrong_removed,created_at',
      order: 'created_at.desc',
      limit: String(lim)
    }
  });
}

async function getRecognitionStats(opts = {}) {
  const env = opts.env || process.env;
  if (!supabase.isConfigured(env)) {
    return { available: false, reason: 'DB_NOT_CONFIGURED', detail: '', stats: emptyStats() };
  }
  try {
    const r = await fetchFeedbackRows(opts);
    if (!r.ok) {
      return {
        available: false,
        reason: isMissingTableResult(r) ? 'TABLE_MISSING' : 'DB_ERROR',
        detail: String(r.error || '').slice(0, 200),
        stats: emptyStats()
      };
    }
    return { available: true, reason: null, detail: '', stats: aggregateFeedback(Array.isArray(r.data) ? r.data : []) };
  } catch (e) {
    return { available: false, reason: 'DB_ERROR', detail: String(e && e.message || '').slice(0, 200), stats: emptyStats() };
  }
}

async function insertFeedback(row, opts = {}) {
  return supabase.rest('pamus_recognition_feedback', {
    env: opts.env,
    timeoutMs: opts.timeoutMs || 4000,
    method: 'POST',
    prefer: 'return=representation',
    body: row
  });
}

// POST 본문 검증 — 화이트리스트 필드(types, memo, diff)만 반환
function validateFeedback(body) {
  const src = body && typeof body === 'object' ? body : {};

  const types = [];
  (Array.isArray(src.types) ? src.types : []).forEach((t) => {
    const s = normalizeMemo(t);
    if (ERROR_TYPES.indexOf(s) !== -1 && types.indexOf(s) === -1) types.push(s);
  });

  const memo = normalizeMemo(src.memo);
  if (memo.length > MAX_MEMO_LEN) {
    return { ok: false, code: 'MEMO_TOO_LONG', error: `메모는 ${MAX_MEMO_LEN}자 이하로 적어 주세요.` };
  }
  if (memo && hasPersonalInfo(memo)) {
    return { ok: false, code: 'PERSONAL_INFO', error: '메모에 전화번호·이메일·긴 숫자열 같은 개인정보가 들어 있습니다. 개인정보를 지우고 다시 저장해 주세요.' };
  }
  if (!types.length && !memo) {
    return { ok: false, code: 'EMPTY_FEEDBACK', error: '오류 유형을 하나 이상 선택하거나 메모를 적어 주세요.' };
  }

  const rawDiff = src.diff && typeof src.diff === 'object' ? src.diff : {};
  const num1 = (v, lo, hi) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    return Math.round(Math.min(hi, Math.max(lo, n)) * 10) / 10;
  };
  const int = (v, lo, hi) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    return Math.min(hi, Math.max(lo, Math.round(n)));
  };
  const labels = (arr) => {
    const out = [];
    (Array.isArray(arr) ? arr : []).forEach((v) => {
      const l = sanitizeLabel(v);
      if (l && out.indexOf(l) === -1 && out.length < 12) out.push(l);
    });
    return out;
  };

  const diff = {
    hadBaseline: rawDiff.hadBaseline === true,
    scoreDiff: num1(rawDiff.scoreDiff, -200, 200),
    wrongCountDiff: int(rawDiff.wrongCountDiff, -60, 60),
    wrongAdded: labels(rawDiff.wrongAdded),
    wrongRemoved: labels(rawDiff.wrongRemoved)
  };

  return { ok: true, types: types, memo: memo, diff: diff };
}

module.exports = {
  ERROR_TYPES,
  TYPE_RULES,
  DEFAULT_RULES,
  MAX_PROMPT_RULES,
  MAX_MEMO_LEN,
  normalizeMemo,
  hasPersonalInfo,
  sanitizeLabel,
  isMissingTableResult,
  aggregateFeedback,
  collectPromptRules,
  buildRecognitionPromptSection,
  fetchFeedbackRows,
  getRecognitionStats,
  insertFeedback,
  validateFeedback
};
