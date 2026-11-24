// 가짜 claude (하니스 server-harness.js가 임시 폴더에 복사해 CLAUDE_BIN으로 띄운다) — 소유: qa1
//  - 출근할 때 받은 인자·JIMUSHO_* 환경을 FAKE_CLAUDE_LOG에 JSON 한 줄로 적고, 퇴근(pty kill)될 때까지 기다린다
//  - 받은 PTY 입력(stdin)은 <FAKE_CLAUDE_LOG>.stdin에 {pid, at, b64} 줄로 덧붙인다. 실제 claude처럼 raw 모드로 읽는다
//  - 확인 화면 흉내(FAKE_CLAUDE_SCREENS = JSON 배열의 PTY 원문 파일 경로들, FAKE_CLAUDE_SCREEN_BOARD=1이면 게시판 출근만):
//      첫 화면을 그린다. 아래 화살표(ESC[B)마다 커서를 Yes↔No로 옮겨 "❯ <선택지>" 줄을 다시 그린다.
//      Enter(\r)를 커서 Yes에서 받으면 다음 화면을 그린다(마지막 화면이면 'fake claude ready'). 커서 No에서 Enter면 실제처럼 끝난다(종료 코드 1).
//      FAKE_CLAUDE_CURSOR_DELAY_MS가 있으면 실제 2.1.330처럼 화면 글을 먼저(❯ 뺌) 그리고 커서 줄은 그만큼 뒤에 그린다
//      (그 사이 앞 화면의 "❯ Yes"를 읽고 일찍 Enter를 보내는 결함을 재현, 9.3 시연).
//      화면의 Yes 문구는 원문에서 찾는다("Yes, I trust this folder" / "Yes, add it"). 원문의 기본 커서는 No다(2.1.330 실측)
import { appendFileSync, readFileSync } from 'node:fs';

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('JIMUSHO_')));
appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ at: Date.now(), pid: process.pid, cwd: process.cwd(), argv: process.argv.slice(2), env }) + '\n');
if (process.stdin.isTTY) { try { process.stdin.setRawMode(true); } catch {} }

let screens = [];
try { screens = JSON.parse(process.env.FAKE_CLAUDE_SCREENS || '[]'); } catch {}
if (process.env.FAKE_CLAUDE_SCREEN_BOARD === '1' && !process.argv.includes('--mcp-config')) screens = [];
const texts = screens.map((f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } });
const yesOf = (t) => (t.match(/Yes,[^\r\n\x1b]*/) || ['Yes'])[0].trim();
let i = 0;
let cursor = 'no';
const delay = Number(process.env.FAKE_CLAUDE_CURSOR_DELAY_MS) || 0;
const show = (t) => {
  if (!delay) { process.stdout.write(t); return; }
  const at = i;
  process.stdout.write(t.split('\u276f').join(' '));
  setTimeout(() => { if (i === at) draw(); }, delay);
};
const ready = () => process.stdout.write('fake claude ready\r\n');
const draw = () => process.stdout.write('\r\n❯ ' + (cursor === 'yes' ? yesOf(texts[i]) : 'No, exit') + '\r\n');

process.stdin.on('data', (d) => {
  try { appendFileSync(process.env.FAKE_CLAUDE_LOG + '.stdin', JSON.stringify({ pid: process.pid, at: Date.now(), b64: Buffer.from(d).toString('base64') }) + '\n'); } catch {}
  if (i >= texts.length) return;
  const s = Buffer.from(d).toString('latin1');
  if (s.includes('\x1b[B') || s.includes('\x1b[A')) { cursor = cursor === 'yes' ? 'no' : 'yes'; draw(); return; }
  if (s.includes('\r')) {
    if (cursor !== 'yes') { setTimeout(() => process.exit(1), 50); return; } // "No, exit"
    i++;
    cursor = 'no';
    if (i < texts.length) show(texts[i]);
    else ready();
  }
});

if (texts.length) show(texts[0]);
else ready();
process.stdin.resume();
setInterval(() => {}, 1 << 30);
