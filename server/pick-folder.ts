// 작업 폴더 고르기: 이 컴퓨터의 기본 폴더 선택 창을 띄워 고른 절대 경로를 돌려준다.
// 브라우저의 폴더 선택은 보안상 전체 경로를 알려 주지 않으므로, 같은 컴퓨터에서 도는 서버가 대신 창을 연다.
import { execFile, type ExecFileException } from 'node:child_process';

// Windows: 탐색기 스타일 폴더 선택 창(IFileOpenDialog + FOS_PICKFOLDERS). 맨 위에 뜨도록 보이지 않는 TopMost 창을 주인으로 둔다.
// 시작 폴더·제목은 따옴표 문제를 피하려고 환경 변수로 넘긴다. 취소하면 아무것도 출력하지 않는다.
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class JimushoFolderPicker {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialog {}
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem ppsi);
    void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetAttributes(uint mask, out uint attrs);
    void Compare(IShellItem psi, uint hint, out int order);
  }
  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint c, IntPtr specs);
    void SetFileTypeIndex(uint i);
    void GetFileTypeIndex(out uint i);
    void Advise(IntPtr events, out uint cookie);
    void Unadvise(uint cookie);
    void SetOptions(uint fos);
    void GetOptions(out uint fos);
    void SetDefaultFolder(IShellItem psi);
    void SetFolder(IShellItem psi);
    void GetFolder(out IShellItem psi);
    void GetCurrentSelection(out IShellItem psi);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
    void GetResult(out IShellItem psi);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItem item);

  public static string Pick(IntPtr owner, string start, string title) {
    IFileDialog dlg = (IFileDialog)new FileOpenDialog();
    uint fos; dlg.GetOptions(out fos);
    dlg.SetOptions(fos | 0x20 | 0x40 | 0x8); // PICKFOLDERS | FORCEFILESYSTEM | NOCHANGEDIR
    if (!String.IsNullOrEmpty(title)) dlg.SetTitle(title);
    if (!String.IsNullOrEmpty(start)) {
      try { Guid iid = typeof(IShellItem).GUID; IShellItem folder; SHCreateItemFromParsingName(start, IntPtr.Zero, ref iid, out folder); dlg.SetFolder(folder); } catch {}
    }
    int hr = dlg.Show(owner);
    if (hr == unchecked((int)0x800704C7)) return null; // 사용자가 취소
    if (hr != 0) Marshal.ThrowExceptionForHR(hr);
    IShellItem result; dlg.GetResult(out result);
    string path; result.GetDisplayName(0x80058000, out path); // SIGDN_FILESYSPATH
    return path;
  }
}
'@
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; FormBorderStyle = 'None'; Opacity = 0; Width = 1; Height = 1; StartPosition = 'CenterScreen' }
$owner.Show(); $owner.Activate()
try { $picked = [JimushoFolderPicker]::Pick($owner.Handle, $env:JIMUSHO_PICK_START, $env:JIMUSHO_PICK_TITLE) } finally { $owner.Close() }
if ($picked) { [Console]::Out.Write($picked) }
`;

// macOS: Finder 폴더 선택. 취소하면 오류 -128로 끝난다.
const MAC_SCRIPT = [
  'on run argv',
  'try',
  'set startFolder to POSIX file (item 1 of argv)',
  'return POSIX path of (choose folder with prompt (item 2 of argv) default location startFolder)',
  'on error number -128',
  'return ""',
  'end try',
  'end run',
];

const TEN_MINUTES = 10 * 60 * 1000;

// 실행 실패 오류: execFile 오류 + stderr. code는 종료 코드(숫자) 또는 'ENOENT' 같은 오류 이름
export type PickerError = Omit<ExecFileException, 'code'> & { stderr?: string; code?: number | string; path?: string };

function run(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(cmd, args, { encoding: 'utf8', timeout: TEN_MINUTES, windowsHide: true, maxBuffer: 1 << 20, ...opts }, (err, stdout, stderr) => {
      if (err) { (err as PickerError).stderr = stderr; return reject(err); }
      resolvePromise(stdout);
    });
  });
}

// 각 OS의 명령. 결과: 고른 경로 문자열, 취소하면 null
export type PickerCommand = { cmd: string; args: string[]; env?: Record<string, string>; cancelCode?: number };
export function pickerCommands(platform: string, start: string, title: string): PickerCommand[] {
  if (platform === 'win32') {
    const encoded = Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64');
    return [{ cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      env: { JIMUSHO_PICK_START: start, JIMUSHO_PICK_TITLE: title } }];
  }
  if (platform === 'darwin') return [{ cmd: 'osascript', args: [...MAC_SCRIPT.flatMap((l) => ['-e', l]), start, title] }];
  // Linux 등: zenity(GNOME) → kdialog(KDE) 순서로 시도. 둘 다 취소하면 종료 코드 1
  return [
    { cmd: 'zenity', args: ['--file-selection', '--directory', `--title=${title}`, `--filename=${start.replace(/\/?$/, '/')}`], cancelCode: 1 },
    { cmd: 'kdialog', args: ['--getexistingdirectory', start, '--title', title], cancelCode: 1 },
  ];
}

export async function pickFolder({ start = '', title = '', platform = process.platform as string }: { start?: string; title?: string; platform?: string } = {}): Promise<string | null> {
  let lastError: PickerError | undefined;
  for (const c of pickerCommands(platform, start, title)) {
    try {
      const out = (await run(c.cmd, c.args, c.env ? { env: { ...process.env, ...c.env } } : {})).replace(/\r?\n$/, '');
      if (!out) return null;
      // macOS는 끝에 '/'를 붙여 주므로 드라이브·루트가 아니면 떼어 낸다
      return /^([A-Za-z]:\\|\/)$/.test(out) ? out : out.replace(/[\\/]+$/, '');
    } catch (err) {
      const e = err as PickerError;
      if (c.cancelCode !== undefined && e.code === c.cancelCode) return null;
      lastError = e;
      if (e.code !== 'ENOENT') break; // 명령은 있는데 실패했으면 다른 도구로 넘어가지 않는다
    }
  }
  // 오류 메시지에 긴 명령줄이 들어가지 않게 마지막 stderr 줄이나 종료 코드만 남긴다
  const stderrLine = String(lastError?.stderr || '').trim().split(/\r?\n/).filter(Boolean).pop();
  const detail = lastError?.code === 'ENOENT' ? `${lastError.path || 'picker'} not found`
    : stderrLine || (lastError?.killed ? 'timed out' : `exit code ${lastError?.code ?? '?'}`);
  throw new Error(detail);
}
