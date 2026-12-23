/**
 * lib/feedback-client.js
 * 'AI 인식 오류 리포트(선택)' 프론트엔드 순수 로직 (window.PamusFeedback + Node module.exports)
 *
 * - AI 원본 스냅샷(aiBaseline) 생성 — 학생 이름·학교·전화번호·시험지 사진은 담지 않습니다.
 * - 현재 상태와의 차이(점수 차이, 오답 번호 증감) 요약
 * - 익명 피드백 페이로드 생성(화이트리스트 필드만: types, memo, diff, academyCode)
 * - 메모 개인정보 검사(전화번호·이메일·주민번호·긴 숫자열 / 학생 이름 포함)
 * - localStorage 임시 보관 폴백
 */
(function (root, factory) {
  let wg = root && root.PamusWrongGrid ? root.PamusWrongGrid : null;
  if (typeof module === 'object' && module.exports) {
    wg = require('./wrong-grid.js');
    module.exports = factory(wg);
  } else if (root) {
    root.PamusFeedback = factory(wg);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (WG) {
  // 서버(api/_recognition.js ERROR_TYPES)와 순서·표기가 정확히 같아야 합니다. (테스트로 검증)
  const FEEDBACK_TYPES = [
    '채점 기호 혼동(V/빗금/세모)',
    '붉은펜 흐림·번짐',
    '기울기·그림자',
    '손글씨 오독',
    '문항 번호 밀림',
    '서술형 부분점수',
    '페이지 누락/중복',
    '기타 표기'
  ];
  const MAX_MEMO_LEN = 100;
  const LOCAL_KEY = 'pamus_recognition_feedback_local_v1';
  const LOCAL_MAX = 50;

  const PERSONAL_RE = /(01[016789][-.\s]?\d{3,4}[-.\s]?\d{4})|([\w.+-]+@[\w-]+\.[\w.-]+)|(\d{6}[-.\s]?\d{7})|(\d{8,})/;

  function text(v) {
    return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  }

  function numOrNull(v) {
    if (v === '' || v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function canonicalKey(raw) {
    if (WG && typeof WG.normalizeWrongKey === 'function') return WG.normalizeWrongKey(raw);
    const s = text(raw).replace(/\s+/g, '');
    let m = /^(?:서술형|서술)(\d{1,2})(?:번)?$/.exec(s);
    if (m) return `sub:${Number(m[1])}`;
    m = /^(?:제)?(\d{1,3})(?:번)?$/.exec(s);
    if (m) return `obj:${Number(m[1])}`;
    return '';
  }

  function labelOf(raw) {
    const key = canonicalKey(raw);
    if (key && WG && typeof WG.labelForKey === 'function') return WG.labelForKey(key);
    return text(raw);
  }

  function numberedNums(wrongs) {
    const out = [];
    (Array.isArray(wrongs) ? wrongs : []).forEach((w) => {
      const raw = text(w && w.num);
      if (!raw) return;
      const label = labelOf(raw);
      if (label && out.indexOf(label) === -1) out.push(label);
    });
    return out;
  }

  function compareKey(label) {
    const key = canonicalKey(label);
    return key || text(label);
  }

  // AI가 읽은 원본 스냅샷 — 숫자·문항만 보관 (개인정보 없음)
  function createBaseline(report) {
    const r = report && typeof report === 'object' ? report : {};
    const score = numOrNull(r.score);
    const maxScore = numOrNull(r.maxScore);
    return {
      capturedAt: new Date().toISOString(),
      score: score,
      maxScore: maxScore == null ? 100 : maxScore,
      wrongNums: numberedNums(r.wrongs)
    };
  }

  // aiBaseline 대비 현재(교사 수정본) 차이 요약
  function computeDiff(baseline, current) {
    const base = baseline && typeof baseline === 'object' ? baseline : null;
    const cur = current && typeof current === 'object' ? current : {};
    const curNums = numberedNums(cur.wrongs);
    if (!base) {
      return {
        hadBaseline: false,
        scoreDiff: null,
        wrongCountBefore: null,
        wrongCountAfter: curNums.length,
        wrongCountDiff: null,
        wrongAdded: [],
        wrongRemoved: []
      };
    }
    const baseNums = Array.isArray(base.wrongNums) ? base.wrongNums.map(text).filter(Boolean) : [];
    const baseKeys = new Set(baseNums.map(compareKey));
    const curKeys = new Set(curNums.map(compareKey));
    const wrongAdded = curNums.filter((n) => !baseKeys.has(compareKey(n))).slice(0, 12);
    const wrongRemoved = baseNums.filter((n) => !curKeys.has(compareKey(n))).slice(0, 12);
    const bScore = numOrNull(base.score);
    const cScore = numOrNull(cur.score);
    const scoreDiff = (bScore != null && cScore != null) ? Math.round((cScore - bScore) * 10) / 10 : null;
    return {
      hadBaseline: true,
      scoreDiff: scoreDiff,
      wrongCountBefore: baseNums.length,
      wrongCountAfter: curNums.length,
      wrongCountDiff: curNums.length - baseNums.length,
      wrongAdded: wrongAdded,
      wrongRemoved: wrongRemoved
    };
  }

  function sanitizeMemo(raw) {
    return String(raw == null ? '' : raw).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function containsPersonalInfo(memo) {
    return PERSONAL_RE.test(String(memo || ''));
  }

  // 입력 초안 검사 (칩 선택 + 메모)
  function validateDraft(draft) {
    const d = draft && typeof draft === 'object' ? draft : {};
    const rawTypes = Array.isArray(d.types) ? d.types : [];
    const types = [];
    rawTypes.forEach((t) => {
      const s = text(t);
      if (FEEDBACK_TYPES.indexOf(s) !== -1 && types.indexOf(s) === -1) types.push(s);
    });
    const memo = sanitizeMemo(d.memo);
    if (!types.length && !memo) {
      return { ok: false, code: 'EMPTY_FEEDBACK', message: '오류 유형을 하나 이상 선택하거나 메모를 적어 주세요.' };
    }
    if (memo.length > MAX_MEMO_LEN) {
      return { ok: false, code: 'MEMO_TOO_LONG', message: `메모는 ${MAX_MEMO_LEN}자 이하로 적어 주세요.` };
    }
    if (memo && containsPersonalInfo(memo)) {
      return { ok: false, code: 'PERSONAL_INFO', message: '메모에 전화번호·이메일·긴 숫자열 같은 개인정보가 들어 있어요. 개인정보는 지우고 다시 적어 주세요.' };
    }
    const name = text(d.studentName);
    if (name.length >= 2) {
      const given = name.length >= 3 ? name.slice(1) : '';
      if (memo.indexOf(name) !== -1 || (given && memo.indexOf(given) !== -1)) {
        return { ok: false, code: 'STUDENT_NAME', message: '메모에 학생 이름이 들어 있어요. 익명 저장을 위해 이름은 빼고 적어 주세요.' };
      }
    }
    return { ok: true, types: types, memo: memo };
  }

  /**
   * POST /api/recognition-feedback 으로 보낼 익명 페이로드.
   * 화이트리스트 필드(types, memo, diff, academyCode)만 담으며
   * 학생 이름·학교·전화번호·시험지 사진·base64·답안 메모 등은 절대 포함하지 않습니다.
   */
  function buildFeedbackPayload(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const current = o.current && typeof o.current === 'object' ? o.current : {};
    const checked = validateDraft({ types: o.types, memo: o.memo, studentName: current.name });
    if (!checked.ok) return { ok: false, code: checked.code, message: checked.message, payload: null, diff: null };
    const diff = computeDiff(o.baseline, current);
    const payload = {
      types: checked.types,
      memo: checked.memo,
      diff: {
        hadBaseline: diff.hadBaseline === true,
        scoreDiff: diff.scoreDiff,
        wrongCountDiff: diff.wrongCountDiff,
        wrongAdded: diff.wrongAdded,
        wrongRemoved: diff.wrongRemoved
      }
    };
    if (o.academyCode) payload.academyCode = String(o.academyCode);
    return { ok: true, payload: payload, diff: diff };
  }

  // ----- localStorage 임시 보관 (서버 테이블 미생성·오프라인 폴백) -----
  function loadLocalFeedback(storage) {
    try {
      const st = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
      if (!st) return [];
      const raw = st.getItem(LOCAL_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) { return []; }
  }

  function saveLocalFeedback(storage, list) {
    try {
      const st = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
      if (!st) return false;
      st.setItem(LOCAL_KEY, JSON.stringify((Array.isArray(list) ? list : []).slice(0, LOCAL_MAX)));
      return true;
    } catch (e) { return false; }
  }

  function appendLocalFeedback(storage, payload, meta) {
    const list = loadLocalFeedback(storage);
    list.unshift({
      at: new Date().toISOString(),
      types: Array.isArray(payload && payload.types) ? payload.types : [],
      memo: payload && payload.memo ? String(payload.memo).slice(0, MAX_MEMO_LEN) : '',
      diff: payload && payload.diff ? payload.diff : null,
      reason: meta && meta.reason ? String(meta.reason) : 'LOCAL'
    });
    saveLocalFeedback(storage, list);
    return loadLocalFeedback(storage);
  }

  return {
    FEEDBACK_TYPES,
    MAX_MEMO_LEN,
    LOCAL_KEY,
    LOCAL_MAX,
    PERSONAL_RE,
    createBaseline,
    computeDiff,
    sanitizeMemo,
    containsPersonalInfo,
    validateDraft,
    buildFeedbackPayload,
    loadLocalFeedback,
    saveLocalFeedback,
    appendLocalFeedback
  };
});
