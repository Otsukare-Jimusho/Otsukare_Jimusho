// 데이터 파일 저장 재시도 (Windows에서 대상 파일이 잠깐 열려 있으면 rename이 EPERM/EBUSY/EACCES)
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { renameWithRetry, writeFileAtomic, RETRY_CODES, RENAME_RETRIES } from '../server/safe-write.js';

const err = (code: string | undefined) => Object.assign(new Error(code), { code });
// n번 code로 실패한 뒤 성공하는 가짜 rename
const flaky = (n: number, code: string | undefined = 'EPERM') => {
  const calls: [string, string][] = [];
  return { calls, rename: (from: string, to: string) => { calls.push([from, to]); if (calls.length <= n) throw err(code); } };
};

test('일시적 잠금(EPERM/EBUSY/EACCES)은 간격을 두고 다시 시도해 성공한다', () => {
  for (const code of RETRY_CODES) {
    const f = flaky(2, code);
    const sleeps: number[] = [];
    const retried = renameWithRetry('a.tmp', 'a', { rename: f.rename, sleep: (ms) => sleeps.push(ms), delayMs: 25 });
    assert.equal(retried, 2, code);
    assert.equal(f.calls.length, 3);
    assert.deepEqual(sleeps, [25, 25]);
  }
});

test('재시도는 최대 RENAME_RETRIES번, 그래도 실패하면 마지막 오류를 던진다', () => {
  const f = flaky(100);
  assert.throws(() => renameWithRetry('a.tmp', 'a', { rename: f.rename, sleep: () => {} }), { code: 'EPERM' });
  assert.equal(f.calls.length, 1 + RENAME_RETRIES);
});

test('잠금이 아닌 오류(ENOENT 등)는 다시 시도하지 않는다', () => {
  for (const code of ['ENOENT', 'ENOSPC', 'EISDIR', undefined]) {
    const f = flaky(100, code);
    assert.throws(() => renameWithRetry('a.tmp', 'a', { rename: f.rename, sleep: () => assert.fail('sleep') }));
    assert.equal(f.calls.length, 1, String(code));
  }
});

test('첫 시도에 성공하면 기다리지 않는다', () => {
  const f = flaky(0);
  assert.equal(renameWithRetry('a.tmp', 'a', { rename: f.rename, sleep: () => assert.fail('sleep') }), 0);
});

test('writeFileAtomic: tmp에 쓰고 바꿔 끼운다(tmp는 남지 않는다)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'safe-write-'));
  try {
    const file = join(dir, 'x.json');
    writeFileAtomic(file, '{"a":1}');
    writeFileAtomic(file, '{"a":2}');
    assert.equal(readFileSync(file, 'utf8'), '{"a":2}');
    assert.equal(existsSync(`${file}.tmp`), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 다른 프로세스가 대상 파일을 열고 holdMs 동안 붙잡는다. 열었다는 신호를 받은 뒤 돌려준다
async function holdOpen(file: string, holdMs: number) {
  const child = spawn(process.execPath, ['-e', `
    const fs = require('node:fs');
    const fd = fs.openSync(${JSON.stringify(file)}, 'r');
    process.stdout.write('open\\n');
    setTimeout(() => { fs.closeSync(fd); process.exit(0); }, ${holdMs});
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  await once(child.stdout, 'data');
  return child;
}

test('실제 Windows 잠금: 다른 프로세스가 잠깐 열고 있던 파일도 재시도로 저장된다', { skip: process.platform !== 'win32' && 'Windows 전용 동작' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'safe-write-'));
  try {
    const file = join(dir, 'agents.json');
    writeFileSync(file, 'old');
    const child = await holdOpen(file, 60); // 확인용 rename이 잠금 중에 끝나도록 여유를 둔다
    // 잠금이 실제로 rename을 막는지 먼저 확인한다(막지 않으면 이 테스트는 의미가 없다)
    writeFileSync(`${file}.tmp`, 'probe');
    assert.throws(() => renameWithRetry(`${file}.tmp`, file, { retries: 0 }), (e: NodeJS.ErrnoException) => RETRY_CODES.has(e.code ?? ''));
    writeFileAtomic(file, 'new', { delayMs: 40 });
    assert.equal(readFileSync(file, 'utf8'), 'new');
    await once(child, 'exit');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('실제 Windows 잠금: 계속 열려 있으면 정해진 시간 안에 포기하고 던진다(옛 내용 유지)', { skip: process.platform !== 'win32' && 'Windows 전용 동작' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'safe-write-'));
  try {
    const file = join(dir, 'agents.json');
    writeFileSync(file, 'old');
    const child = await holdOpen(file, 3000);
    const started = Date.now();
    assert.throws(() => writeFileAtomic(file, 'new'), (e: NodeJS.ErrnoException) => RETRY_CODES.has(e.code ?? ''));
    assert.ok(Date.now() - started < 1000, `${Date.now() - started}ms`);
    assert.equal(readFileSync(file, 'utf8'), 'old');
    child.kill();
    await once(child, 'exit');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
