// PTY 화면을 서버에서 그대로 따라 그리는 가상 터미널. 터미널을 열 때(attach) 지금 화면을 직렬화해 보낸다.
// 옛 방식(출력 원문 256KB를 잘라 다시 재생)은 잘린 자리가 이스케이프 시퀀스 중간이거나 크기가 달랐던 때의 출력이면
// 화면이 깨졌다 — 오래 일한 동료일수록 잘 깨진 이유.
import headless from '@xterm/headless';
import serializePkg from '@xterm/addon-serialize';

const { Terminal } = headless as unknown as typeof import('@xterm/headless');
const { SerializeAddon } = serializePkg as unknown as typeof import('@xterm/addon-serialize');

export type ScreenMirror = {
  /** done: 이 출력이 반영된 뒤에 부른다 — 실시간 방송을 여기서 하면 snapshot과 순서가 어긋나지 않는다 */
  write(data: string, done?: () => void): void;
  resize(cols: number, rows: number): void;
  /** 지금까지 받은 출력을 모두 반영한 뒤의 화면(+스크롤백)을 넘긴다 */
  snapshot(cb: (data: string) => void): void;
};

export function createScreenMirror(cols: number, rows: number, scrollback = 5000): ScreenMirror {
  const term = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
  const ser = new SerializeAddon();
  term.loadAddon(ser as never); // 애드온 타입은 브라우저 Terminal 기준이라 맞춰 준다
  return {
    write: (d, done) => term.write(d, done),
    resize: (c, r) => { if (c > 0 && r > 0) term.resize(c, r); },
    // write는 비동기로 처리되므로, 빈 write의 콜백 = 앞선 출력이 모두 반영된 때
    snapshot: (cb) => term.write('', () => cb(ser.serialize({ scrollback }))),
  };
}
