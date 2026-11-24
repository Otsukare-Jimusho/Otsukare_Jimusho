// Windows 테스트용 가짜 claude 실행 파일 (fake-claude.exe)
//  왜: fake-claude.cmd는 cmd.exe를 거치는데, cmd.exe는 명령줄이 8,191자를 넘으면 "명령줄이 너무 깁니다"로 실행조차 하지 않는다.
//      게시판 실행 인자(시스템 프롬프트 포함)는 이 한도를 넘어서 게시판 테스트가 모두 'board run missing'으로 실패했다.
//      실제 앱은 claude.exe를 pty.spawn으로 바로 띄우므로(CreateProcess 한도 32,767자) 이 문제가 없다 → 하네스도 .exe로 맞춘다.
//  어떻게: Windows 기본 .NET Framework의 csc.exe로 작은 런처를 한 번 컴파일해 tmpdir에 캐시하고, 서버 임시 폴더마다 복사한다.
//      런처는 자기 폴더의 fake-claude.node(첫 줄 = node 경로)와 fake-claude.mjs를 읽어
//      `node fake-claude.mjs <받은 명령줄 그대로>`를 같은 콘솔에서 실행하고 종료 코드를 돌려준다.
//      명령줄을 다시 따옴표 처리하지 않고 그대로 넘기므로 인자가 바이트 그대로 보존된다(.cmd와 달리 argv를 믿을 수 있다).
//  csc.exe가 없으면 null → 호출자는 기존 .cmd로 돌아간다.
import { existsSync } from 'node:fs';
import { writeFile, copyFile, rename, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';

const run = promisify(execFile);

const SOURCE = String.raw`using System;
using System.Diagnostics;
using System.IO;
static class FakeClaude {
  static int Main() {
    string dir = AppDomain.CurrentDomain.BaseDirectory;
    string node = File.ReadAllLines(Path.Combine(dir, "fake-claude.node"))[0].Trim();
    string js = Path.Combine(dir, "fake-claude.mjs");
    // 자기 실행 파일 이름 토큰을 떼고 나머지 명령줄을 그대로 넘긴다
    string cl = Environment.CommandLine;
    int i = 0;
    if (cl.Length > 0 && cl[0] == '"') { i = cl.IndexOf('"', 1); i = i < 0 ? cl.Length : i + 1; }
    else { while (i < cl.Length && cl[i] != ' ' && cl[i] != '\t') i++; }
    string rest = cl.Substring(i);
    var psi = new ProcessStartInfo(node, "\"" + js + "\"" + rest);
    psi.UseShellExecute = false;
    using (var p = Process.Start(psi)) { p.WaitForExit(); return p.ExitCode; }
  }
}
`;

const CSC = join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const hash = createHash('sha256').update(SOURCE).digest('hex').slice(0, 12);
const cacheDir = join(tmpdir(), 'jimusho-test-launcher');
const cached = join(cacheDir, `fake-claude-${hash}.exe`);

let building = null;
async function build() {
  if (existsSync(cached)) return cached;
  if (!existsSync(CSC)) return null;
  await mkdir(cacheDir, { recursive: true });
  // 테스트 파일이 동시에 컴파일해도 되게: 각자 임시 이름으로 만들고 rename. 이미 있으면 그것을 쓴다
  const tag = randomBytes(4).toString('hex');
  const src = join(cacheDir, `src-${tag}.cs`);
  const out = join(cacheDir, `tmp-${tag}.exe`);
  try {
    await writeFile(src, SOURCE);
    await run(CSC, ['/nologo', '/target:exe', '/optimize+', `/out:${out}`, src], { windowsHide: true });
    try { await rename(out, cached); } catch (e) { if (!existsSync(cached)) throw e; }
    return cached;
  } catch {
    return existsSync(cached) ? cached : null;
  } finally {
    await rm(src, { force: true }).catch(() => {});
    await rm(out, { force: true }).catch(() => {});
  }
}

/** dir에 fake-claude.exe(+ fake-claude.node)를 만들고 경로를 돌려준다. 만들 수 없으면 null */
export async function winFakeClaude(dir) {
  building ||= build();
  const exe = await building;
  if (!exe) return null;
  const dest = join(dir, 'fake-claude.exe');
  await copyFile(exe, dest);
  await writeFile(join(dir, 'fake-claude.node'), process.execPath + '\r\n');
  return dest;
}
