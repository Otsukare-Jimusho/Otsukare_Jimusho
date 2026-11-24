import test from 'node:test';
import assert from 'node:assert/strict';
import { pickerCommands, pickFolder } from '../server/pick-folder.js';

test('Windows는 탐색기 스타일 폴더 선택 창을 STA PowerShell로 띄우고 시작 폴더·제목을 환경 변수로 넘긴다', () => {
  const [c] = pickerCommands('win32', 'C:\\작업 "폴더"', '제목');
  assert.equal(c.cmd, 'powershell.exe');
  assert.ok(c.args.includes('-STA') && c.args.includes('-EncodedCommand'));
  const script = Buffer.from(c.args.at(-1)!, 'base64').toString('utf16le');
  assert.match(script, /IFileDialog/);
  assert.match(script, /0x20/); // FOS_PICKFOLDERS
  assert.ok(!script.includes('작업'), '경로는 스크립트에 끼워 넣지 않는다');
  assert.deepEqual(c.env, { JIMUSHO_PICK_START: 'C:\\작업 "폴더"', JIMUSHO_PICK_TITLE: '제목' });
});

test('macOS는 osascript, Linux는 zenity → kdialog 순서로 시도한다', () => {
  const [mac] = pickerCommands('darwin', '/Users/me', 'Pick');
  assert.equal(mac.cmd, 'osascript');
  assert.deepEqual(mac.args.slice(-2), ['/Users/me', 'Pick']);
  const linux = pickerCommands('linux', '/home/me', 'Pick');
  assert.deepEqual(linux.map((c) => c.cmd), ['zenity', 'kdialog']);
  assert.ok(linux[0].args.includes('--filename=/home/me/'));
});

test('선택 도구가 하나도 없으면 알기 쉬운 오류를 낸다', async () => {
  const saved = process.env.PATH;
  process.env.PATH = '';
  try {
    await assert.rejects(pickFolder({ start: '/', title: 't', platform: 'linux' }), /not found/);
  } finally { process.env.PATH = saved; }
});
