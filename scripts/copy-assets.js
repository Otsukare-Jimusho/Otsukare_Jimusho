// 빌드 뒤처리: tsc가 내보내지 않는 테스트 픽스처(tests/fixtures의 비JS 파일)를 dist로 복사한다 (npm run build)
// 원본 public/의 html·css·이미지는 복사하지 않는다 — 서버가 원본 public/에서 직접 서빙한다
import { cpSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
cpSync(join(root, 'tests', 'fixtures'), join(root, 'dist', 'tests', 'fixtures'), { recursive: true, filter: (src) => !/\.(js|mjs|ts|mts)$/.test(src) });
