// JSON 데이터 파일 저장: tmp에 쓰고 rename으로 바꿔 끼운다(쓰다 만 파일이 남지 않게).
// Windows에서는 백신·인덱서·다른 프로세스가 대상 파일을 잠깐 열고 있으면 rename이 EPERM/EBUSY/EACCES로 실패한다
// → 짧게 몇 번 다시 시도한다. 호출하는 쪽(hook 처리 등)이 동기 흐름이라 대기도 동기로 한다.
import { writeFileSync, renameSync } from 'node:fs';

export const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
export const RENAME_RETRIES = 3; // 첫 시도 뒤 추가 시도 횟수
export const RENAME_DELAY_MS = 30; // 시도 사이 간격 → 최악의 경우 이벤트 루프를 약 90ms 막는다

const waitCell = new Int32Array(new SharedArrayBuffer(4));
export const sleepSync = (ms: number): void => { if (ms > 0) Atomics.wait(waitCell, 0, 0, ms); };

// 일시적 잠금이면 다시 시도하고, 그 밖의 오류나 마지막 실패는 그대로 던진다
export type RenameOpts = { retries?: number; delayMs?: number; rename?: (from: string, to: string) => void; sleep?: (ms: number) => void };
export type WriteAtomicOpts = RenameOpts & { write?: (file: string, text: string) => void };

export function renameWithRetry(from: string, to: string, { retries = RENAME_RETRIES, delayMs = RENAME_DELAY_MS, rename = renameSync, sleep = sleepSync }: RenameOpts = {}): number {
  for (let attempt = 0; ; attempt++) {
    try {
      rename(from, to);
      return attempt; // 몇 번 다시 시도했는지 (테스트용)
    } catch (e) {
      if (attempt >= retries || !RETRY_CODES.has((e as NodeJS.ErrnoException)?.code ?? '')) throw e;
      sleep(delayMs);
    }
  }
}

// file에 text를 원자적으로 쓴다. 실패하면 던진다(호출하는 쪽이 로그를 남기고 false를 돌려준다)
export function writeFileAtomic(file: string, text: string, opts: WriteAtomicOpts = {}): void {
  const tmp = `${file}.tmp`;
  (opts.write || writeFileSync)(tmp, text);
  renameWithRetry(tmp, file, opts);
}
