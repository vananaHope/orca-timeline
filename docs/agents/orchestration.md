# 프로젝트 설정

vstack 플러그인의 관리자와 맡기기(`v-mode`), 지휘(`orchestrate-issues`)가 읽는 이 프로젝트의 설정이다. 이슈 저장소, 병합, UI 작업, 간단한 구현에서 뺄 영역, 등급별 배치, Codex fast, 명세 점검은 지휘만 읽는다.

## 이슈 저장소

- 종류: GitHub 이슈(`vananaHope/orca-timeline`)
- 맡길 이슈: 라벨 `ready-for-agent`
- 선행 관계: GitHub 이슈 의존 관계를 먼저 보고, 없으면 본문의 `## Blocked by` 절
- 완료 기준: 본문의 체크리스트(`## 완료 기준` 또는 `## Acceptance criteria`)

## 병합

- 기본 브랜치: `main`
- 병합 방식: `자동`
- 병합 방법: `squash`
- 병합 위치: `원격`
- PR 생성·검증·CI 확인 및 스쿼시 자동 병합 실행은 QA, PR 담당 봇(`bot:QA, PR 담당`)에 위임한다.
- 메인 폴더의 `main`에 바로 커밋하지 않는다. 브랜치에서 PR을 올려 병합한다.

## 작성 규칙

- 메시지 언어: 한국어(명세·커밋·PR·이슈 댓글 모두). 코드 식별자·파일 경로·기술 용어는 원문 그대로
- PR 서명 줄: 뺌
- 공개 저장소다: 개인 경로·사용자명·시크릿·실제 세션 로그·`.local/`·`.scratch/`·`.orca/`·`node_modules/`를 커밋하지 않는다. 테스트는 합성 픽스처(`src/test-fixtures.ts`)만 쓴다.

## 스펙과 먼저 읽을 문서

- `README.md`: 기능, 권한·신뢰 경계, 설정, 스크린샷 규약 스니펫, 개발·테스트·로드 방법
- `GLOSSARY.md`: 도메인 용어(`Workspace`, `Session`, `Turn`, `Info Card`, `Shot`, `Compare Session`)
- `docs/adr/`: 구조(`0001`)와 트랜스크립트·요약 엔진(`0002`) 결정
- `orca-plugin.json`: 매니페스트(`manifestVersion: 2`, `pluginApi: 1`, `execution: "trusted-worker"`, 패널·커스텀 에디터·명령·이벤트·훅·설정·`capabilities`)
- `src/protocol.ts`: 패널(`src/panel/`)·비교 에디터(`src/compare-editor/`) ↔ 워커(`src/worker.ts`) 요청(`PluginRequests`)과 이벤트(`PluginPanelEvents`) 계약

## 구현 제약

- 기술 스택은 TypeScript(`strict: true`, `noEmit: true`), Node.js `trusted-worker`(`src/worker.ts`), 프레임워크 없는 DOM HTML 패널(`src/panel/`)과 커스텀 에디터(`src/compare-editor/`), 공용 UI(`src/ui/`)를 유지한다. 외부 CDN·네트워크 요청·런타임 npm 의존성을 넣지 않는다.
- `.npmrc`의 `bin-links=false`를 유지한다. Orca는 심볼릭 링크가 있는 플러그인 폴더를 거부하므로 스크립트는 `node node_modules/...`로 직접 실행한다.
- 워커 쪽 모듈(`src/*.ts`, `src/parsers/`)은 상대 임포트에 `.ts` 확장자를 붙이고, 프레임 쪽 모듈(`src/panel/`, `src/ui/`, `src/compare-editor/`)은 확장자 없이 임포트한다. 프레임 모듈은 `node:*`를 임포트하지 않는다.
- 신뢰 경계를 지킨다: 트랜스크립트·스크린샷은 읽기만 하고, 파일 쓰기는 워크스페이스의 `.session-timeline/` 비교 파일과 `info/exclude` 한 줄뿐이다. 외부 프로세스는 검증된 절대 경로의 `claude`만, 셸 없이 프롬프트를 stdin으로 넘겨 실행하며, 요약 입력은 `src/redact.ts`로 시크릿을 가린다. `agent:launch`·`terminal:send` 권한을 추가하지 않는다.
- 봇 격리(`~/.orca/bots/*` 세션은 그 봇 폴더를 포커스했을 때만)와 정적 자산 노이즈 필터(`src/`, `public/`, `assets/`, `static/`, `node_modules/`, `.git/`, `dist/`, `build/`)를 유지한다.
- `plugin.request` 응답 1 MiB 상한을 지킨다: 이미지는 `shot.readImageChunk`(청크당 288 KiB 원본)로만 보낸다.
- OS 호환성(Windows `win32`·macOS·Linux)을 지킨다: `src/exec.ts`는 Windows에서 `claude.exe` 절대 경로·`windowsHide: true`·`Path`/`PATH` 병합을 쓰고, `src/paths.ts`가 경로 비교를 정규화한다.
- 코드 스타일은 `.prettierrc`(`singleQuote: true`, `semi: false`, `printWidth: 120`, `trailingComma: "none"`)를 따른다.
- 테스트는 `orca/testing`(`assert`, `test`, `mountWorker`, `mockHost`)으로 작성하고, 홈 폴더·`claude` 실행·시각은 `createWorker({ env, runner, now })`와 `sandbox()` 픽스처로 주입한다.

## 환경 준비

- `npm install` (`.npmrc`의 `bin-links=false` 유지)
- `orca plugin types .` (`.orca/types` 생성, 커밋 제외). Orca가 없는 환경(CI)은 `bash scripts/orca-types.sh .`

## 테스트

- 단위 테스트: `npm test` (`orca plugin test .`)
- 포맷·타입 검사: `npm run check` (Prettier + `tsc`)
- 매니페스트·정적 검사: `orca plugin validate . --json`, `orca plugin check . --json`
- 로컬 Orca 실시간 확인: `orca plugin dev watch . --check` (첫 로드는 사용자 승인 필요)
- CI(`.github/workflows/ci.yml`)는 `ubuntu-latest`(Node 22)에서 `npm ci`, 최신 Orca 릴리스 타입 내려받기, `npm run check`만 실행한다. `npm test`와 `orca plugin validate/check`는 CI에 없으므로 로컬에서 반드시 실행한다.

## UI 작업

`src/panel/`·`src/compare-editor/`·`src/ui/`의 화면, 레이아웃, 테마(`--orca-*`), 키보드 조작(슬라이더 `←`/`→`), 문구를 바꾸는 이슈.

## 간단한 구현에서 뺄 영역

`orca-plugin.json` 매니페스트·`capabilities`·`execution`, `src/protocol.ts` 계약, `src/exec.ts`(프로세스 실행·실행 파일 검증), `src/redact.ts`(시크릿 마스킹), `src/parsers/`(트랜스크립트 형식·봇 격리), `src/compare.ts`(워크스페이스 파일 쓰기·정리), `src/shots.ts`의 청크 전송, `src/summary.ts`의 캐시 저장 포맷. 이 영역을 건드리는 일은 `hard`다.

## 등급별 배치

| 등급       | 구현 목록(앞부터)                                                                | 검토 목록(앞부터)                                                                |
| ---------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `light`    | codex:gpt-6.3-astra@medium → antigravity:gemini-4-neon-high → claude:opus@medium | claude:opus@medium → antigravity:gemini-4-neon-high → codex:gpt-6.3-astra@medium |
| `standard` | codex:gpt-6.3-astra@high → antigravity:gemini-4-neon-high → claude:opus@high     | claude:fable@high → antigravity:gemini-4-neon-high → codex:gpt-6.3-astra@high    |
| `hard`     | codex:gpt-6.3-astra@high → antigravity:gemini-4-neon-high → claude:fable@high    | claude:fable@high → antigravity:gemini-4-neon-high → codex:gpt-6.3-astra@high    |
| `UI`       | claude:opus@high                                                                 | codex:gpt-6.3-astra@high → antigravity:gemini-4-neon-high → claude:fable@high    |

- 2차 의견: 같은 계열 검토일 때만
- 배치 방식: 여유 균형
- UI 작업은 등급과 따로 Claude(`claude:opus@high`)가 구현한다. 위 `hard` 순서는 UI가 아닌 일에만 적용된다.

## 명세 점검 (선택)

- 점검자(앞부터): `claude:opus`

## 추가 완료 조건

- `src/` 또는 `README.md`를 바꾼 이슈: `npm run check`, `npm test`, `orca plugin validate . --json`, `orca plugin check . --json`이 모두 통과해야 한다.
- `src/parsers/` 변경 이슈: Claude·Codex·Antigravity 합성 픽스처로 봇 격리와 링크·PR/이슈·질문/대기 추출을 테스트한다.
- `src/panel/`·`src/compare-editor/` 변경 이슈: 다크·라이트 테마, 좁은 사이드바 폭(약 320px), 빈 상태·긴 텍스트·오류 표시를 확인한다.
- `src/exec.ts`·`src/paths.ts` 변경 이슈: Windows(`win32`)와 macOS/Linux 경로·오류 케이스를 단위 테스트로 검증한다.

## 맡기기 배치 (선택)

- 구현자: `antigravity:gemini-4-neon-high → claude:fable@high → codex:gpt-6.3-astra@high`
- 검토자: `claude:fable@high → codex:gpt-6.3-astra@high → antigravity:gemini-4-neon-high`
- 배치 방식: `여유 균형`

## 관리자 (선택)

- 관리자 도구: `claude, antigravity`
- 관리자 배치: `여유 균형`
