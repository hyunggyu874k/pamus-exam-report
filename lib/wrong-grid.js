/**
 * lib/wrong-grid.js
 * 버튼형 오답 선택 그리드의 순수 로직 (브라우저 전역 window.PamusWrongGrid + Node module.exports)
 *
 * - 문항 표기 정규화: '9번' / '9' / '09 번' / '제9번' → obj:9, '서술형 3' / '서술형3번' → sub:3
 * - 토글: state.wrongs에 없으면 추가(기본 area/reason), 있으면 제거 → 양방향 동기화의 단일 기준
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PamusWrongGrid = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const OBJECTIVE_DEFAULT_MAX = 30; // 기본 노출 1~30번
  const OBJECTIVE_MAX = 35;         // '+ 더 보기' 확장 시 31~35번
  const SUBJECTIVE_MAX = 6;         // 서술형 1~6
  const OBJECTIVE_DEFAULT = { area: '어법', reason: '개념 부족' };
  const SUBJECTIVE_DEFAULT = { area: '서술형', reason: '서술형 감점' };

  function text(v) {
    return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  }

  // 문항 표기 → 정규 키 ('obj:9' | 'sub:3' | '')
  function normalizeWrongKey(raw) {
    const s = text(raw).replace(/\s+/g, '').replace(/[()[\]{}.,:：\-–—_/]/g, '');
    if (!s) return '';
    let m = /^(?:서술형|서술)(\d{1,2})(?:번)?(?:문항)?$/.exec(s);
    if (m) {
      const n = Number(m[1]);
      return n >= 1 && n <= 99 ? `sub:${n}` : '';
    }
    m = /^(?:제)?(\d{1,3})(?:번)?(?:문항)?$/.exec(s);
    if (m) {
      const n = Number(m[1]);
      return n >= 1 && n <= 200 ? `obj:${n}` : '';
    }
    return '';
  }

  function labelForKey(key) {
    const m = /^(obj|sub):(\d+)$/.exec(String(key || ''));
    if (!m) return '';
    return m[1] === 'sub' ? `서술형 ${Number(m[2])}` : `${Number(m[2])}번`;
  }

  function defaultFor(key) {
    const k = String(key || '');
    if (/^sub:/.test(k)) return { area: SUBJECTIVE_DEFAULT.area, reason: SUBJECTIVE_DEFAULT.reason };
    return { area: OBJECTIVE_DEFAULT.area, reason: OBJECTIVE_DEFAULT.reason };
  }

  // state.wrongs에 현재 선택된(문항 번호가 있는) 정규 키 목록
  function wrongKeys(wrongs) {
    const out = [];
    const seen = new Set();
    (Array.isArray(wrongs) ? wrongs : []).forEach((w) => {
      const k = normalizeWrongKey(w && w.num);
      if (k && !seen.has(k)) { seen.add(k); out.push(k); }
    });
    return out;
  }

  function isSelected(wrongs, key) {
    return wrongKeys(wrongs).indexOf(String(key)) !== -1;
  }

  function rangeOf(prefix, max) {
    const out = [];
    for (let i = 1; i <= max; i++) out.push(`${prefix}:${i}`);
    return out;
  }

  function objectiveRange(expanded) {
    return rangeOf('obj', expanded ? OBJECTIVE_MAX : OBJECTIVE_DEFAULT_MAX);
  }

  function subjectiveRange() {
    return rangeOf('sub', SUBJECTIVE_MAX);
  }

  function hasExtendedObjective(wrongs) {
    return wrongKeys(wrongs).some((k) => {
      const m = /^obj:(\d+)$/.exec(k);
      return !!m && Number(m[1]) > OBJECTIVE_DEFAULT_MAX;
    });
  }

  /**
   * 버튼 ON/OFF → state.wrongs를 직접 갱신합니다.
   * - ON(없을 때): 빈 기존 오답 카드가 있으면 그 카드를 채우고, 없으면 새로 추가합니다.
   * - OFF(있을 때): 같은 문항 번호를 가진 항목을 모두 제거합니다.
   * @returns {{ changed: boolean, added: boolean, key: string, num?: string }}
   */
  function toggleWrong(state, key) {
    if (!state || typeof state !== 'object') return { changed: false, added: false, key: String(key || '') };
    if (!Array.isArray(state.wrongs)) state.wrongs = [];
    const k = String(key || '');
    const label = labelForKey(k);
    if (!label) return { changed: false, added: false, key: k };

    const wrongs = state.wrongs;
    const matches = [];
    wrongs.forEach((w, i) => { if (normalizeWrongKey(w && w.num) === k) matches.push(i); });
    if (matches.length) {
      for (let i = matches.length - 1; i >= 0; i--) wrongs.splice(matches[i], 1);
      return { changed: true, added: false, key: k, num: label };
    }

    const def = defaultFor(k);
    const blank = wrongs.find((w) => w && typeof w === 'object' && !text(w.num) && !text(w.note));
    if (blank) {
      blank.num = label;
      if (!text(blank.area)) blank.area = def.area;
      if (!text(blank.reason)) blank.reason = def.reason;
      if (/^sub:/.test(k)) {
        blank.area = def.area;
        blank.reason = def.reason;
      }
      if (typeof blank.note !== 'string') blank.note = '';
    } else {
      wrongs.push({ num: label, area: def.area, reason: def.reason, note: '' });
    }
    return { changed: true, added: true, key: k, num: label };
  }

  return {
    OBJECTIVE_DEFAULT_MAX,
    OBJECTIVE_MAX,
    SUBJECTIVE_MAX,
    OBJECTIVE_DEFAULT,
    SUBJECTIVE_DEFAULT,
    normalizeWrongKey,
    labelForKey,
    defaultFor,
    wrongKeys,
    isSelected,
    objectiveRange,
    subjectiveRange,
    hasExtendedObjective,
    toggleWrong
  };
});
