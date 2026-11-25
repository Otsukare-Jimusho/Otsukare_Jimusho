import test from 'node:test';
import assert from 'node:assert/strict';
import headless from '@xterm/headless';
import { createScreenMirror } from '../server/screen-mirror.js';
import { isWebKitIme, bridgeWebKitHangul } from '../public/webkit-hangul.js';

const { Terminal } = headless as unknown as typeof import('@xterm/headless');
const screenOf = (t: InstanceType<typeof Terminal>) => {
  const b = t.buffer.active, out: string[] = [];
  for (let y = 0; y < t.rows; y++) out.push(b.getLine(b.baseY + y)!.translateToString(true));
  return out;
};
const writeAll = (t: InstanceType<typeof Terminal>, d: string) => new Promise<void>((r) => t.write(d, r));

test('오래 출력한 뒤(256KB 넘게) 다시 열어도 지금 화면이 그대로 복원된다', async () => {
  const mirror = createScreenMirror(80, 24);
  const truth = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
  // TUI처럼: 줄을 쓰고, 커서를 올려 상태줄을 고쳐 쓰고, 한글·색을 섞는다
  let out = '';
  for (let i = 0; i < 6000; i++) out += `\x1b[32m작업 ${i}\x1b[0m 로그 줄입니다 ${'x'.repeat(20)}\r\n\x1b[2K> 입력 ${i}\x1b[1A\r`;
  out += '\x1b[2J\x1b[H╭─ 최종 화면 ─╮\r\n│ 안녕 │\r\n';
  assert.ok(out.length > 256 * 1024);
  for (let i = 0; i < out.length; i += 4096) mirror.write(out.slice(i, i + 4096)); // PTY처럼 조각으로
  await writeAll(truth, out);
  const snap = await new Promise<string>((r) => mirror.snapshot(r));
  const replayed = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
  await writeAll(replayed, snap);
  assert.deepEqual(screenOf(replayed), screenOf(truth));
});

test('출력이 쏟아지는 중에 열어도 사본과 실시간 출력이 겹치거나 빠지지 않는다', async () => {
  const mirror = createScreenMirror(40, 10);
  const truth = new Terminal({ cols: 40, rows: 10, allowProposedApi: true });
  const msgs: { type: string; data: string }[] = []; // 화면이 받는 순서 그대로
  // Ink처럼: 입력칸을 지우고(줄 지우기 + 위로) 다시 그린다 — 한 덩어리라도 빠지면 다음 지우기가 어긋나 글자가 겹친다
  const chunks = Array.from({ length: 40 }, (_, i) => `\x1b[2K\x1b[1A\x1b[2K\r╭ 입력 ╮\r\n│ ${'가'.repeat(i % 7)}\x1b[K`);
  chunks.forEach((c, i) => {
    mirror.write(c, () => msgs.push({ type: 'pty', data: c }));
    if (i === 20) mirror.snapshot((data) => msgs.push({ type: 'ptyReplay', data })); // 중간에 attach
  });
  await writeAll(truth, chunks.join(''));
  await new Promise<void>((r) => mirror.snapshot(() => r()));
  const client = new Terminal({ cols: 40, rows: 10, allowProposedApi: true });
  for (const m of msgs) { if (m.type === 'ptyReplay') client.reset(); await writeAll(client, m.data); } // app.ts의 pty·ptyReplay 처리와 같다
  assert.deepEqual(screenOf(client), screenOf(truth));
});

test('크기가 바뀐 뒤에도 바뀐 크기로 복원한다', async () => {
  const mirror = createScreenMirror(120, 34);
  mirror.write('첫 줄\r\n');
  mirror.resize(60, 20);
  mirror.write('둘째 줄');
  const snap = await new Promise<string>((r) => mirror.snapshot(r));
  const t = new Terminal({ cols: 60, rows: 20, allowProposedApi: true });
  await writeAll(t, snap);
  assert.equal(screenOf(t)[0], '첫 줄');
  assert.equal(screenOf(t)[1], '둘째 줄');
});

test('Safari 계열만 한글 브리지를 켠다', () => {
  assert.equal(isWebKitIme('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'), true);
  assert.equal(isWebKitIme('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)'), true); // WKWebView
  assert.equal(isWebKitIme('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'), false);
  assert.equal(isWebKitIme('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'), false);
});

test('WebKit 한글 IME: 고친 글자는 앞 글자를 지우고 다시 보낸다', () => {
  const host = new EventTarget();
  const sent: string[] = [];
  bridgeWebKitHangul(host, (d) => sent.push(d));
  const key = (keyCode: number) => host.dispatchEvent(Object.assign(new Event('keydown'), { keyCode }));
  const input = (inputType: string, data: string | null) => {
    const e = Object.assign(new Event('input'), { inputType, data, isComposing: false });
    let reached = false;
    host.addEventListener('input', () => { reached = true; }, { once: true }); // capture 리스너 뒤 = xterm 자리
    host.dispatchEvent(e);
    return reached;
  };
  // '안' + '나': ㅇ → 아 → 안 → (ㅏ) 아 + 나
  key(229); assert.equal(input('insertText', 'ㅇ'), false);
  key(229); input('insertReplacementText', '아');
  key(229); input('insertReplacementText', '안');
  key(229); input('insertReplacementText', '아'); input('insertText', '나');
  key(229); input('deleteContentBackward', null);
  assert.deepEqual(sent, ['ㅇ', '\x7f아', '\x7f안', '\x7f아', '나', '\x7f']);
  // 띄어쓰기 뒤 새 글자: 첫 자모는 일반 키로 와서 xterm이 보낸다 → 고칠 때 그 자모를 지워야 한다 ('ㅎ하'로 두 번 찍히던 문제)
  key(32); assert.equal(input('insertText', ' '), true);
  key(71); assert.equal(input('insertText', 'ㅎ'), true);
  key(229); input('insertReplacementText', '하');
  assert.deepEqual(sent.slice(6), ['\x7f하']);
  sent.length = 6;
  // IME가 아닌 키(영문)는 xterm이 그대로 처리한다
  key(65); assert.equal(input('insertText', 'a'), true);
  assert.equal(sent.length, 6);
});
