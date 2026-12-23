/**
 * lib/privacy.js — 학생 개인정보 AI 유출 차단 공용 로직 (window.PamusPrivacy + Node module.exports)
 *
 * 1) 업로드 사진 상단 이름 가림막 비율 계산 (0~25%, 기본 12%)
 * 2) '담당 선생님 한마디' 가명 토큰(__STUDENT__) 치환·복원 (한국어 조사 처리)
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PamusPrivacy = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const STUDENT_PLACEHOLDER = '__STUDENT__';
  const MASK_DEFAULT_RATIO = 0.12;
  const MASK_MAX_RATIO = 0.25;
  const MASK_PRESETS = [0, 0.12, 0.18];

  function clampMaskRatio(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return MASK_DEFAULT_RATIO;
    const clamped = Math.min(MASK_MAX_RATIO, Math.max(0, n));
    return Math.round(clamped * 1000) / 1000;
  }

  function percentToRatio(percent) {
    const n = Number(percent);
    if (!Number.isFinite(n)) return MASK_DEFAULT_RATIO;
    return clampMaskRatio(n / 100);
  }

  function ratioToPercent(ratio) {
    return Math.round(clampMaskRatio(ratio) * 100);
  }

  // 이미지 픽셀 크기와 비율 → 상단 가림 사각형 (0%면 height 0)
  function maskRect(width, height, ratio) {
    const w = Math.max(0, Math.round(Number(width) || 0));
    const h = Math.max(0, Math.round(Number(height) || 0));
    const r = clampMaskRatio(ratio);
    const maskH = r > 0 && h > 0 ? Math.max(1, Math.min(h, Math.round(h * r))) : 0;
    return { x: 0, y: 0, width: w, height: maskH, ratio: r };
  }

  // 썸네일 오버레이용 CSS height 값 (예: '12%')
  function maskOverlayHeight(ratio) {
    return `${Math.round(clampMaskRatio(ratio) * 1000) / 10}%`;
  }

  // ---------- 가명 토큰 치환·복원 ----------
  function text(v) {
    return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  }

  function hasHangulBatchim(word) {
    const s = text(word);
    if (!s) return false;
    const code = s.charCodeAt(s.length - 1);
    return code >= 0xAC00 && code <= 0xD7A3 && ((code - 0xAC00) % 28) !== 0;
  }

  // 앱 공통 호칭 규칙: 받침 있으면 '서준이가', 없으면 '지수가'
  function nameWithJosa(name) {
    const n = text(name);
    if (!n) return '학생';
    const code = n.charCodeAt(n.length - 1);
    if (code >= 0xAC00 && code <= 0xD7A3) return hasHangulBatchim(n) ? `${n}이가` : `${n}가`;
    return `${n}가`;
  }

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // 메모 속 실제 이름(전체 이름, 3자 이상이면 이름 부분까지)을 __STUDENT__ 토큰으로 치환
  function pseudonymizeText(input, name) {
    let out = String(input == null ? '' : input);
    const full = text(name);
    if (!full) return out;
    out = out.split(full).join(STUDENT_PLACEHOLDER);
    if (full.length >= 3) {
      const given = full.slice(1);
      const particles = '(?:에게|한테|으로|이가|이는|이를|이의|와|과|은|는|을|를|의|이|가|도|만|로|야|아)?';
      const re = new RegExp(escapeRegExp(given) + '(?=' + particles + '(?:[\\s,.!?~]|$))', 'g');
      out = out.replace(re, STUDENT_PLACEHOLDER);
    }
    return out;
  }

  function applyNameSuffix(realName, rawSuffix) {
    const name = text(realName);
    const suffix = String(rawSuffix || '').replace(/[()\s]/g, '');
    if (!name) {
      // 이름을 모를 때는 중립 표기 '학생' + 자연스러운 조사
      if (!suffix) return '학생';
      if (suffix === '이가' || suffix === '이' || suffix === '가') return '학생이';
      if (suffix === '이는' || suffix === '은' || suffix === '는') return '학생은';
      if (suffix === '이를' || suffix === '을' || suffix === '를') return '학생을';
      if (suffix === '이의' || suffix === '의') return '학생의';
      if (suffix === '을' || suffix === '를') return '학생을';
      if (suffix === '와' || suffix === '과') return '학생과';
      if (suffix === '야' || suffix === '아') return '학생아';
      if (suffix === '로' || suffix === '으로') return '학생으로';
      return `학생${suffix}`;
    }
    if (!suffix) return name;
    const batchim = hasHangulBatchim(name);
    if (suffix === '이가' || suffix === '이' || suffix === '가') {
      return batchim ? `${name}이가` : `${name}가`;
    }
    if (suffix === '이는' || suffix === '은' || suffix === '는') return `${name}${batchim ? '은' : '는'}`;
    if (suffix === '이를' || suffix === '을' || suffix === '를') return `${name}${batchim ? '을' : '를'}`;
    if (suffix === '이의' || suffix === '의') return `${name}의`;
    if (suffix === '을' || suffix === '를') return `${name}${batchim ? '을' : '를'}`;
    if (suffix === '와' || suffix === '과') return `${name}${batchim ? '과' : '와'}`;
    if (suffix === '야' || suffix === '아') return `${name}${batchim ? '아' : '야'}`;
    if (suffix === '로' || suffix === '으로') return `${name}${batchim ? '으로' : '로'}`;
    return `${name}${suffix}`;
  }

  /**
   * AI가 돌려준 가명 문장의 __STUDENT__ 토큰(+뒤 조사)을 브라우저에서만 실제 이름으로 복원합니다.
   * 예: '__STUDENT__이가' + '김서준' → '김서준이가', + '김지수' → '김지수가'
   *     '__STUDENT__는' + '김서준' → '김서준은'
   */
  function restoreStudentName(input, name) {
    const src = String(input == null ? '' : input);
    // 조사는 보통 토큰 뒤에 공백 없이 붙습니다(예: __STUDENT__이가). 공백은 여러 글자 조사일 때만 허용합니다.
    const noSpace = '(?:\\(이\\)가|이가|이는|이를|이의|이|가|\\(은\\)는|은|는|\\(을\\)를|을|를|\\(와\\)과|와|과|\\(이\\)|에게|한테|으로|로|의|도|만|야|아)';
    const withSpace = '(?:이가|이는|이를|이의|에게|한테|으로|\\(이\\)가|\\(은\\)는|\\(을\\)를|\\(와\\)과)';
    const token = escapeRegExp(STUDENT_PLACEHOLDER) + '(?:' + noSpace + '|\\s' + withSpace + ')?';
    const re = new RegExp(token, 'g');
    let out = src.replace(re, (match) => applyNameSuffix(name, match.slice(STUDENT_PLACEHOLDER.length)));
    // 조사가 특이하게 붙어 남은 토큰은 이름만이라도 복원
    out = out.split(STUDENT_PLACEHOLDER).join(text(name) || '학생');
    return out;
  }

  /**
   * /api/polish-note 요청 본문 — 실제 학생 이름은 어디에도 담지 않습니다.
   * (메모 속 이름은 토큰으로 치환, studentName 은 토큰만 전송)
   */
  function buildPolishRequestPayload(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const name = text(o.name);
    const payload = {
      memo: pseudonymizeText(o.memo == null ? '' : o.memo, name),
      tone: o.tone || 'praise',
      studentName: name ? STUDENT_PLACEHOLDER : '',
      grade: text(o.grade)
    };
    if (o.academyCode) payload.academyCode = String(o.academyCode);
    if (o.apiKey) payload.apiKey = String(o.apiKey);
    return payload;
  }

  return {
    STUDENT_PLACEHOLDER,
    MASK_DEFAULT_RATIO,
    MASK_MAX_RATIO,
    MASK_PRESETS,
    clampMaskRatio,
    percentToRatio,
    ratioToPercent,
    maskRect,
    maskOverlayHeight,
    hasHangulBatchim,
    nameWithJosa,
    pseudonymizeText,
    restoreStudentName,
    buildPolishRequestPayload
  };
});
