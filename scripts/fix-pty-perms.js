// node-pty prebuild의 spawn-helper에 실행 권한이 빠져 "posix_spawnp failed"가 나는 경우가 있어 보정한다.
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const base = join(process.cwd(), 'node_modules', 'node-pty', 'prebuilds');
if (existsSync(base)) {
  for (const dir of readdirSync(base)) {
    const helper = join(base, dir, 'spawn-helper');
    if (existsSync(helper)) chmodSync(helper, 0o755);
  }
}
