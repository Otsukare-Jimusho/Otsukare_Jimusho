// sanitizePaste 단위 테스트 (바이트)
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizePaste } from '../server/sanitize-paste.js';

const bytes = (s: string) => Buffer.from(s, 'utf8');

test('지울 것이 없는 입력은 바이트 동일 (한글·이모지·탭·줄바꿈·따옴표·백슬래시)', () => {
  const samples = [
    '',
    'hello',
    '안녕하세요 👋\n둘째 줄\t탭\n',
    '[머리말]\n본문 "인용" \\ 끝',
    'a/b !c  /d',
  ];
  for (const s of samples) assert.deepEqual(bytes(sanitizePaste(s)), bytes(s));
});

test('ESC·C0(\\t·\\n 제외)·DEL·C1을 지운다 — bracketed paste 탈출 시도 포함', () => {
  assert.equal(sanitizePaste('a\x1b[201~\rrm -rf ~\x1b[200~b'), 'a[201~\nrm -rf ~[200~b');
  assert.equal(sanitizePaste('\x00\x01\x07\x08x\x0b\x0c\x0e\x1f\x7fy'), 'xy');
  assert.equal(sanitizePaste('c1:\x80\x85\x9b\x9f.'), 'c1:.');
  assert.equal(sanitizePaste('\x1b]0;title\x07ok'), ']0;titleok');
  // 지운 뒤 남은 글자에 ESC·제어 문자가 하나도 없다
  let all = '';
  for (let i = 0; i < 0xa0; i++) all += String.fromCharCode(i);
  const out = sanitizePaste(all);
  assert.equal(out, '\t\n\n' + all.slice(0x20, 0x7f)); // \r(0d)은 \n으로 바뀐다
  // 0xa0 이상(NBSP 등)은 그대로
  assert.equal(sanitizePaste(' ÿ '), ' ÿ ');
});

test('\\r\\n → \\n, 남은 \\r → \\n (Enter로 먼저 제출되지 않게)', () => {
  assert.equal(sanitizePaste('a\r\nb\rc\n\rd'), 'a\nb\nc\n\nd');
  assert.equal(sanitizePaste('\r\r\n'), '\n\n');
});

test('줄 머리의 / · ! 는 건드리지 않는다(슬래시 명령이 그대로 간다)', () => {
  assert.equal(sanitizePaste('/clear\n!ls'), '/clear\n!ls');
});

test('문자열이 아니어도 던지지 않는다', () => {
  assert.equal(sanitizePaste(null), '');
  assert.equal(sanitizePaste(undefined), '');
  assert.equal(sanitizePaste(42), '42');
  assert.equal(sanitizePaste({ toString: () => '/a' }), '/a');
});
