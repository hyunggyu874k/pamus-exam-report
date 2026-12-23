/**
 * lib/wrong-grid.js 단위 테스트 — 버튼형 오답 선택 그리드의 양방향 동기화 로직
 * (브라우저 인라인 UI는 이 순수 모듈을 그대로 사용합니다.)
 * 실행: node --test tests/*.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const WG = require('../lib/wrong-grid.js');

test('normalizeWrongKey: 객관식·서술형 문항 표기를 정규 키로 변환한다', () => {
  assert.equal(WG.normalizeWrongKey('9번'), 'obj:9');
  assert.equal(WG.normalizeWrongKey('9'), 'obj:9');
  assert.equal(WG.normalizeWrongKey(' 09 번 '), 'obj:9');
  assert.equal(WG.normalizeWrongKey('제10번'), 'obj:10');
  assert.equal(WG.normalizeWrongKey('서술형 3'), 'sub:3');
  assert.equal(WG.normalizeWrongKey('서술형3번'), 'sub:3');
  assert.equal(WG.normalizeWrongKey('서술3'), 'sub:3');
  assert.equal(WG.normalizeWrongKey('35번'), 'obj:35');
  assert.equal(WG.normalizeWrongKey(''), '');
  assert.equal(WG.normalizeWrongKey('듣기 3번'), '');
  assert.equal(WG.normalizeWrongKey('0번'), '');
});

test('labelForKey: 키를 버튼에 보여 줄 문항 표기로 되돌린다', () => {
  assert.equal(WG.labelForKey('obj:1'), '1번');
  assert.equal(WG.labelForKey('obj:30'), '30번');
  assert.equal(WG.labelForKey('sub:6'), '서술형 6');
  assert.equal(WG.labelForKey('bad'), '');
});

test('그리드 범위: 객관식 기본 1~30(+더 보기 31~35), 서술형 1~6', () => {
  assert.equal(WG.objectiveRange(false).length, 30);
  assert.equal(WG.objectiveRange(false)[0], 'obj:1');
  assert.equal(WG.objectiveRange(false)[29], 'obj:30');
  assert.equal(WG.objectiveRange(true).length, 35);
  assert.equal(WG.objectiveRange(true)[34], 'obj:35');
  assert.equal(WG.subjectiveRange().length, 6);
  assert.equal(WG.subjectiveRange()[5], 'sub:6');
});

test('버튼 ON → state.wrongs에 자동 추가, 버튼 OFF → 제거 (양방향 토글)', () => {
  const state = { wrongs: [{ num: '', area: '어법', reason: '개념 부족', note: '' }] };

  // ON: 빈 기본 카드를 채워 중복 빈 카드를 만들지 않는다.
  const on1 = WG.toggleWrong(state, 'obj:9');
  assert.equal(on1.changed, true);
  assert.equal(on1.added, true);
  assert.equal(state.wrongs.length, 1);
  assert.equal(state.wrongs[0].num, '9번');
  assert.equal(state.wrongs[0].area, '어법');
  assert.equal(state.wrongs[0].reason, '개념 부족');
  assert.equal(WG.isSelected(state.wrongs, 'obj:9'), true);

  // ON: 서술형 버튼 → 새 카드 추가 + 서술형 기본값
  const on2 = WG.toggleWrong(state, 'sub:3');
  assert.equal(on2.added, true);
  assert.equal(state.wrongs.length, 2);
  assert.equal(state.wrongs[1].num, '서술형 3');
  assert.equal(state.wrongs[1].area, '서술형');
  assert.equal(state.wrongs[1].reason, '서술형 감점');
  assert.equal(WG.isSelected(state.wrongs, 'sub:3'), true);

  // OFF: 다시 누르면 해당 문항 제거
  const off = WG.toggleWrong(state, 'obj:9');
  assert.equal(off.changed, true);
  assert.equal(off.added, false);
  assert.equal(state.wrongs.length, 1);
  assert.equal(state.wrongs[0].num, '서술형 3');
  assert.equal(WG.isSelected(state.wrongs, 'obj:9'), false);
});

test('양방향 동기화: 기존 오답 카드의 문항을 직접 고쳐도 선택 키가 실시간으로 맞춰진다', () => {
  const state = { wrongs: [{ num: '9번', area: '어법', reason: '개념 부족', note: '해설' }] };
  assert.deepEqual(WG.wrongKeys(state.wrongs), ['obj:9']);

  // 교사가 입력칸에서 '9번' → '서술형 2번'으로 수정한 상황
  state.wrongs[0].num = '서술형 2번';
  assert.deepEqual(WG.wrongKeys(state.wrongs), ['sub:2']);
  assert.equal(WG.isSelected(state.wrongs, 'obj:9'), false);
  assert.equal(WG.isSelected(state.wrongs, 'sub:2'), true);

  // 삭제하면 선택 해제
  state.wrongs.splice(0, 1);
  assert.deepEqual(WG.wrongKeys(state.wrongs), []);
});

test('중복 문항이 있으면 OFF 시 같은 번호를 모두 제거한다', () => {
  const state = {
    wrongs: [
      { num: '14번', area: '어법', reason: '개념 부족', note: 'a' },
      { num: '14', area: '독해', reason: '지문 오독', note: 'b' },
      { num: '15번', area: '어법', reason: '개념 부족', note: 'c' }
    ]
  };
  assert.equal(WG.toggleWrong(state, 'obj:14').added, false);
  assert.deepEqual(state.wrongs.map((w) => w.num), ['15번']);
});

test('31~35번이 이미 선택돼 있으면 그리드를 더 보기로 펼쳐야 한다고 알려 준다', () => {
  assert.equal(WG.hasExtendedObjective([{ num: '9번' }]), false);
  assert.equal(WG.hasExtendedObjective([{ num: '30번' }]), false);
  assert.equal(WG.hasExtendedObjective([{ num: '32번' }]), true);
  assert.equal(WG.hasExtendedObjective([{ num: '서술형 3' }]), false);
});

test('토글 결과는 state.wrongs의 다른 항목 해설·영역을 건드리지 않는다', () => {
  const state = { wrongs: [{ num: '3번', area: '독해', reason: '지문 오독', note: '교사 수정 해설' }] };
  WG.toggleWrong(state, 'obj:4');
  assert.equal(state.wrongs[0].note, '교사 수정 해설');
  assert.equal(state.wrongs[0].area, '독해');
  assert.equal(state.wrongs[1].num, '4번');
});
