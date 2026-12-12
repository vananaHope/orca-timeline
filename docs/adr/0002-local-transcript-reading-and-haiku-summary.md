# 0002. 로컬 트랜스크립트 직접 파싱과 Claude Haiku 요약 고정

- 상태: 채택
- 날짜: 2026-12-12

## 맥락

`history:read`(`agent.listSessions`)는 세션 제목·시각·개수만 주고 대화 본문과 파일 경로는 주지 않으며, Antigravity 대화는 아예 빠진다. 타임라인·질문/대기 표시·링크·진행률·작성 파일·스크린샷 감지는 본문이 있어야 만들 수 있다. 요약은 LLM이 필요하지만 플러그인 안에 API 키를 두거나 네트워크 호출을 직접 하면 신뢰 경계가 넓어진다.

## 결정

- **트랜스크립트는 워커가 로컬 JSONL을 직접 읽는다**(읽기 전용).
  - Claude Code: `~/.claude/projects/<cwd의 영숫자 외 문자를 '-'로 바꾼 이름>/<sessionId>.jsonl`. 폴더 이름이 겹칠 수 있으므로 파일 안의 `cwd`가 워크스페이스와 정확히 같은 것만 쓴다.
  - Codex: `~/.codex/sessions/**/rollout-*-<id>.jsonl`의 `session_meta.cwd`로 매칭하고, 제목은 `~/.codex/session_index.jsonl`의 `thread_name`. Codex는 한 메시지를 `item_completed`(새 형식), `user_message`/`agent_message`(옛 형식), `response_item` 세 곳에 쓰고 한 파일 안에서 버전이 섞일 수 있으므로, 파일 전체 플래그 없이 세 출처를 모두 읽고 메시지 단위로 중복을 지운다(같은 역할의 직전 메시지와 글이 같고 출처가 다르며 5분 안이면 사본). 그 사이에 상대 역할의 메시지가 있었으면 같은 글이라도 새 메시지로 본다(같은 프롬프트를 답변 뒤에 다시 보낸 경우).
  - 한 턴의 도구 호출은 32개까지 싣고 나머지는 `+N more` 한 줄로 줄이며, 도구 이름은 64자에서 자른다.
  - Antigravity: Orca 데이터 폴더의 `agy-sessions/<hash>/brain/<id>/.system_generated/logs/transcript.jsonl`. 워크스페이스는 같은 `<hash>`의 `jetbox_summaries_proto.pb`(protobuf)에서 대화별 `file:///` 폴더를 꺼내 매칭하고, 제목은 `annotations/<id>.pbtxt`.
  - `history:read`와 `agents.list`는 제목·실행 상태·터미널을 보태는 데만 쓰고, 같은 `agent:sessionId`로 합친다.
  - 24 MiB를 넘는 트랜스크립트는 끝 24 MiB로 턴을 만들고, 앞부분(`min(2 MiB, 파일 크기)`)을 따로 읽어 첫 프롬프트·시작 시각·cwd를 보존한다. 턴 id는 역할과 시작 시각으로 만들어(같은 값이 겹치면 순번을 붙임) 꼬리가 밀려도 같은 턴은 같은 id다. 타임라인 응답은 파싱한 꼬리의 시작 바이트(`window`)를 함께 주고, 패널은 `window`가 같을 때만 앞서 불러온 이전 턴 페이지를 이어 붙인다. 다르면 새 첫 페이지부터 다시 보여 준다(이전 턴 커서는 꼬리 기준 순번이기 때문).
- **노이즈 정제**(`src/clean.ts`): 세 파서가 같은 `cleanMessage`를 쓴다. `<system-reminder>`·`<SYSTEM_MESSAGE>`·`<ADDITIONAL_METADATA>`·`<local-command-stdout>`·`<command-name>` 같은 주입 블록은 내용째, `[Orca: …]`(`<<< >>>` 인용 포함)·`[Orca rules update:]`·`[Your SOUL.md/MEMORY.md …]` 알림은 괄호 짝을 세어 지우고, `<USER_REQUEST>`는 태그만 지운다. 에이전트 메일은 `✉ 종류 · 보낸이: 제목`과 본문 첫 줄로 접는다. `NO_REPLY`와 정제 뒤 빈 턴은 버린다. 요약 발췌도 정제된 턴으로 만든다.
- **수동 추출**(`src/activity.ts`·`src/deliverables.ts`): 도구 호출 입력에서 체크리스트(`TodoWrite`·`TaskCreate`/`TaskUpdate`·`update_plan`·`update_steps`, 최대 60단계)·작성/수정 파일(`Write`·`Edit`·`MultiEdit`·`apply_patch`·Codex `FileChange`·Antigravity `write_to_file` 등)·질문 도구를 읽는다. 파일은 워크스페이스 안의 일반 파일만(바깥 경로·심볼릭 링크/정션 경유·`.git/`·`node_modules/`·`.session-timeline/` 제외) 최대 200개를 내고, `file.open`은 그 목록에 있는 경로만 연다. Stuck은 blocked, 작업 중 15분 무활동, 연속 3회 도구 실패다.
- **도구 결과 대조**: 도구 호출과 결과를 `tool_use_id`/`call_id`로 잇는다. 실패한 쓰기·패치는 파일 목록에 넣지 않고, 질문 도구는 자기 결과(또는 새 프롬프트)로만 닫히며, `TaskCreate` 단계는 결과가 알려 준 실제 task ID를 쓴다. 호출 ID가 없는 Antigravity는 뒤따르는 단계가 가장 오래 기다린 호출부터 차례로 정산한다.
- **`file.open` 재검증**: `session.deliverables`가 패널에 보여 준 파일만, 그 목록을 만들 때 기록한 장치/inode와 함께 승인한다. `editor.open` 직전마다(재시도 포함) 캐시 없이 포커스 워크스페이스·새로 나열한 세션 목록의 세션 소속·트랜스크립트의 파일 이름·경로 전 구간 링크 없음·`realpath`·승인 때와 같은 장치/inode인지를 다시 확인한다. 세션이 사라졌거나 파일이 교체되면 `editor.open`을 부르지 않는다.
- **파일 성공 판정**: 결과가 성공일 때만 파일을 인정한다. Codex `apply_patch`는 실패 문구 목록에만 기대지 않고 성공 근거(exit code 0·`success: true`·완료 상태·`Success. Updated the following files:`)가 있고 실패 문구(`Failed to`·`failed:`·`rejected`·`error` 등, 성공 목록의 파일 이름 줄 제외)가 없을 때만 성공이다. 결과를 기록하는 Claude·Codex에서 호출 ID 없는 결과는 ID 없는 가장 오래된 호출을 정산하고, 결과가 없는 호출은 인정하지 않는다(결과를 남기지 않는 Antigravity의 마지막 단계만 예외).
- **민감 정보**: `token`·`sig`·`password` 같은 매개변수나 `user:pass@`가 든 URL은 링크로 모으지도, 카드·Deliverables·Markdown 복사에 내보내지도 않는다. 본문 속 URL의 서명·토큰 매개변수 값(`sig`·`signature`·`X-Amz-Signature`·`X-Amz-Credential`·`X-Amz-Security-Token`·`token`·`access_token`·`api_key`·`key`·`auth`·`secret` 등)은 `redact`가 `[REDACTED]`로 바꾸고 나머지 매개변수는 둔다(최근 턴 Markdown 복사와 Haiku 발췌 모두). 마스킹과 민감 URL 판정은 같은 규칙(`isSecretParamName`)을 쓴다. 키는 퍼센트 디코딩하고 배열·중첩 괄호(`token[]`·`auth[token]`)를 풀어 판정하며, 매개변수 값 안의 URL(`?redirect=https://...`, 퍼센트 인코딩 포함)은 깊이 3까지 같은 방식으로 검사한다. 더 깊으면 통째로 가린다. 체크리스트·질문·카드 제목과 요약 필드는 `redact`를 거친다. 세션 키는 256자, 제목은 300자가 상한이고, 모든 응답은 마지막에 전체 바이트를 한 번 더 검사한다(`within`).
- **커밋**(`src/git.ts`): `claude`와 같은 방식으로 검증된 절대 경로 `git`(Windows는 `git.exe`만)을 셸 없이 `windowsHide`·5초 타임아웃·출력 1 MiB 상한으로 실행한다. `git log`만 쓰고 fsmonitor·외부 diff·textconv·서명 표시·옵션 잠금·페이저·프롬프트를 끈다. 자식 환경에서 `GIT_DIR`·`GIT_WORK_TREE`·`GIT_COMMON_DIR`·`GIT_INDEX_FILE`·`GIT_OBJECT_DIRECTORY`·`GIT_ALTERNATE_OBJECT_DIRECTORIES`·`GIT_CONFIG_*` 등을 지운다. 워크스페이스 경로에 심볼릭 링크가 없고 `.git`이 링크가 아니며, `git rev-parse --show-toplevel --git-dir`이 그 워크스페이스 자신(워크트리면 `.git` 파일과 관리 폴더가 서로 가리킴)을 가리킬 때만 돌리며, 세션 시작 2분 전부터 (끝난 세션은 마지막 활동 10분 뒤까지) 최대 50개를 읽는다. 파일·커밋은 트랜스크립트 크기·시각이 바뀌거나 20초가 지나기 전까지 캐시한다.
- **응답 예산**: 타임라인 첫 페이지는 턴 352 KiB·Shot 96 KiB·커밋/Attention/진행률/통계 48 KiB로 나눠 512 KiB 안에 넣고, `session.deliverables`는 496 KiB 안에서 `fitItem`으로 줄인다.
- **워크스페이스 소속 검증**: `session.timeline`·`session.summary`·`session.deliverables`·`file.open`·`shots.list`는 요청마다 지금 포커스된 워크스페이스의 세션 목록에 그 키가 있는지 확인하고, 없으면 거부한다(Shot 목록은 그 세션의 트랜스크립트 이미지를 빼고 워크스페이스 것만 준다). 포커스는 요청 시작 때 한 번만 읽고, 세션 확인과 이미지 승인 모두 그 스냅샷을 쓴다. 그래서 요청 도중 포커스가 바뀌어도 A의 트랜스크립트 이미지가 B 소속으로 승인되지 않는다. `agent.tool.after` 훅 이미지는 Orca가 알려 준 `workspaceId`가 `workspace.list`에 있는 경우에만 기록하고, 그 워크스페이스에서만 보인다.
- **봇 격리**: 세션의 기록 폴더가 `~/.orca/bots/<봇>` 아래이면 그 봇 폴더 자체를 포커스했을 때만 보인다. Antigravity 대화는 첫 번째 폴더를 그 대화의 집으로 보고, 봇 대화가 다른 폴더를 함께 신뢰해도 일반 워크스페이스에 섞지 않는다.
- **요약 엔진은 `claude -p --model haiku`로 고정한다.** 사용자가 이미 로그인한 Claude Code를 재사용해 플러그인에 키·네트워크 코드가 없다. 검증된 절대 경로 실행 파일만 쓰고(Windows는 `claude.exe`만, `.cmd` 셸 불가), `windowsHide`, 셸 없이 `execFile`, 프롬프트는 stdin으로 넘긴다. `--no-session-persistence --tools "" --strict-mcp-config`와 임시 작업 폴더로 요약 실행이 도구를 쓰거나 타임라인에 새 세션으로 남지 않게 한다.
- **지연 실행**: 패널이 실제로 보이고(`visibilityState`와 프레임 크기) `Timeline` 탭이 활성일 때만 `allowSummarize: true`를 보내고, 워커는 그때만 자동 실행한다. 숨김·`Deliverables`·`All active` 상태에서 들어온 변경은 모아 두었다가 `Timeline`으로 돌아올 때 한 번 갱신한다. 다만 `Deliverables`가 보이면 Questions/Stuck을 위해 타임라인은(요약 없이) 바로 갱신하고, 숨김 중 세션이 바뀐 채 `Deliverables`로 다시 보이면 그때 한 번 갱신한다. 1분 tick은 타임라인이 아직 없으면 세션 목록의 실행 여부로 판단한다. 수동 새로고침(`force`)은 언제든 실행한다.
  - 처음 한 번, 그리고 마지막 요약 이후 새 사용자 프롬프트가 `summaryEveryPrompts`(기본 3)개 생겼을 때 실행한다. 새 프롬프트는 요약이 본 마지막 프롬프트 시각보다 늦은 프롬프트 수로 센다. 꼬리만 읽는 대용량 파일은 프롬프트 수가 늘지 않아도 시각은 계속 늘기 때문이다. `summaryLanguage`가 바뀌면 바로 다시 요약한다.
  - 결과는 `orca.storage`에 캐시한다. 세션당 동시 실행은 하나이고, 실패하면 새 프롬프트가 생기거나 수동 새로고침 전까지 다시 시도하지 않는다. `deactivate()`는 실행 중인 `claude -p`를 `AbortController`로 즉시 종료한다.
  - 입력은 첫 프롬프트와 최근 10턴 발췌다. 시크릿은 글을 자르기 전에 마스킹한다(파싱 때 턴 미리보기를 만들기 전, 발췌 조각을 자르기 전). `password`·`passwd`·`pwd`·`secret`·`token`·`api_key`·`access_key`·`credential`·`cookie`·`authorization` 같은 키는 단독이든 긴 이름 안이든, 값이 따옴표로 싸였든 아니든 길이와 상관없이 값 전체를 가린다. 따옴표 없는 값은 쉼표·세미콜론·`&`·`[`·`{`를 포함해 공백이나 줄바꿈까지 가리고(값이 `[abc]`, `{abc}`, `abc,def` 모양이어도), 문자열 목록(`["k1", "k2"]`)은 통째로 가린다. 객체나 객체 목록(`{"user": ...}`)은 그대로 두고 그 안의 키를 하나씩 검사해 키 이름을 깨뜨리지 않는다(`src/redact.ts`).
  - Info Card는 제목 300자·요약 필드 400자·링크 40개·라벨과 체크리스트 단계 200자로 자르고(PR/이슈 배지는 없앴다), 2,048자를 넘는 URL은 자르지 않고 뺀다. 그래도 UTF-8 JSON이 192 KiB를 넘으면 링크·최근 턴·체크리스트 단계 순으로 덜어 낸다. 패널은 타임라인과 요약을 따로 받아(`Promise.allSettled`), 요약이 실패해도 타임라인과 Shot은 그대로 보인다.

## 결과

- 에이전트가 트랜스크립트 형식을 바꾸면 파서를 고쳐야 한다. 각 파서는 알 수 없는 줄을 건너뛰고, 실패해도 세션 목록과 규칙 기반 카드는 남는다.
- SSH·WSL 원격 워크스페이스의 트랜스크립트는 이 컴퓨터에 없으므로 타임라인 본문이 비고 "로컬 트랜스크립트 없음"이 표시된다.
- `claude`가 없거나 실패하면 Info Card는 제목·최근 턴·통계·진행률·링크를 그대로 보여 주고 비차단 안내만 덧붙인다. 요약 1회는 사용자의 Claude 사용량을 소모한다.
- `git`이 PATH에 없거나 Git 저장소가 아니면 커밋 칸만 비고 나머지는 그대로다. 체크리스트·질문 감지는 에이전트 도구 이름에 기대므로, 새 도구 이름은 `src/activity.ts`에 더해야 한다.
