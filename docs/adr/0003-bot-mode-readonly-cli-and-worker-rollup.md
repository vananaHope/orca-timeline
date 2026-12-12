# 0003. 봇 모드: 읽기 전용 orca CLI 조회와 워커 결과물 모으기

- 상태: 채택
- 날짜: 2026-12-12

## 맥락

봇(Orca bot)에게 일을 맡기면 실제 작업은 봇이 띄운 워커가 각자의 워크스페이스에서 한다. 봇 홈(`~/.orca/bots/<봇>`)을 포커스하면 0.2.x 타임라인은 봇 대화 트랜스크립트만 보여 줘서, 어떤 워커가 무엇을 끝냈는지·어떤 PR이 나왔는지·봇이 무엇을 묻는지 알 수 없었다. 봇 항목·대화·워커 정보는 플러그인 API에 없고 `orca` CLI(`orca bot …`)로만 읽을 수 있다. 같은 CLI에는 항목을 바꾸거나 메시지를 보내는 쓰기 명령도 있다.

## 결정

- **모드 자동 판별**: 포커스 워크스페이스에 `bot.json`이 있거나 `~/.orca/bots/<dir>` 아래이면 봇 모드, 아니면 기존 워크스페이스 모드다. `bot.json`은 링크가 아닌 64 KiB 이하 일반 파일이고, 열기 전후(`lstat`/`fstat`) inode가 같아야 읽는다. 패널은 `Bot · <이름>` 칩과 `Bots & Workers` 탭(한 번 클릭)으로 봇 전체를 보여 준다.
- **CLI는 읽기 전용 허용 목록만 실행한다**(`src/orca-cli.ts`). `bot list`·`bot chats`·`bot item list`·`bot item show`·`bot work list` 다섯 개만 허용하고, 값 있는 플래그는 `--bot`·`--id`·`--chat`·`--status`·`--limit`, 스위치는 `--json`·`--all`뿐이다. 값은 `--flag=value` 한 인자로 붙여 다음 인자로 해석될 여지를 없애고, `-`로 시작하거나 제어 문자가 있거나 200자를 넘으면 거부한다. `orchestration send`, `bot item set/comment/done` 같은 쓰기·전송 명령은 만들 수조차 없다(`readOnlyArgs`가 예외를 던진다).
- **실행 방식**: 검증된 절대 경로 `orca`(Windows는 `orca.exe`만, Orca 설치 폴더 먼저, 그다음 PATH; `SESSION_TIMELINE_ORCA`로 지정 가능)를 셸 없이 `execFile`, `windowsHide`, 8초 타임아웃, 출력 2 MiB 상한으로 실행한다. 자식 환경에서 `ORCA_TERMINAL_HANDLE`·`ORCA_AGENT_SESSION_ID`·`ORCA_PAIRING_CODE`·`ORCA_REMOTE_PAIRING`·`ORCA_ENVIRONMENT` 등 이 워커를 다른 세션·원격 서버로 보이게 할 변수를 지운다. 응답은 JSON 객체 봉투(`{ok, result}`)만 받고 배열·`ok:false`·2 MiB 초과는 버린다. 결과는 15초 캐시하고 같은 호출은 합치며 실패는 캐시하지 않는다.
- **로컬 봇만**: `bot list`에서 원격(`on`·`server`·`host` 등이 있는) 봇, 항목의 원격 디스패치(`host`), 원격 서버 워커(`server`)는 뺀다. 원격 워크스페이스의 파일·Shot은 이 컴퓨터에서 확인할 수 없기 때문이다.
- **봇 대화 ↔ 트랜스크립트 매칭**(`matchChats`): 대화 id가 Orca 터미널 핸들이므로 `agents.list`의 터미널로 먼저, 다음은 대화의 마지막 말 앞 60자(8자 이상)가 트랜스크립트의 마지막 턴과 같을 때, 마지막으로 마지막 활동 시각이 2분 안일 때 잇는다. 한 세션은 한 대화에만 쓴다. 세션 목록은 대화 제목으로 보이고, 활성 대화가 자동 선택된다.
- **마일스톤**(`chatMilestones`): 그 대화의 항목(`bot item list --chat=<id> --all --limit=50`)의 디스패치 시작·완료·실패, PR 연결, 항목 완료, 질문을 시간순 행으로 만든다. 같은 사건을 알리는 워커의 `worker_done` 메일 턴은 10분 안에 완료/실패 마일스톤이 있으면 숨긴다. 마일스톤은 최대 80개, 32 KiB 예산 안에 넣는다. 보고 본문은 `redact`를 거친다.
- **워커 결과물 모으기**(`chatRollup`): 그 대화가 디스패치한 로컬 워커(최대 8개)의 워크스페이스 트랜스크립트(워크스페이스당 최근 3개)에서 작성 파일·Shot을, 그 워크스페이스의 `git log`에서 커밋을 모은다. PR(최대 12개)은 `owner/repo#n`·`pr:`·`https://github.com/<o>/<r>/pull/<n>` 꼴만 받고, 등록된 저장소에서 `(#n)`이 든 머지 커밋을 읽기 전용 `git log --all --fixed-strings --grep`으로 찾아 60초 캐시한다. 패널은 `shell.openExternal`로 이 꼴의 PR URL만 연다(클릭 필요).
- **워커 파일 열기 재검증**: 워커 파일은 Deliverables가 보여 준 `(워커, 경로)` 쌍과 장치/inode로만 승인한다. `editor.open` 직전마다 포커스가 같은 봇 홈인지, 새로 읽은 대화의 워커에 그 워커가 아직 있는지, `workspace.list`에 같은 id·같은 경로의 워크스페이스가 있는지, 그 트랜스크립트가 아직 그 파일을 쓰는지, 경로 전 구간에 링크가 없고 inode가 같은지 다시 확인한 뒤 그 워커의 `workspaceId`로 연다.
- **워커 Shot**: 워커 워크스페이스의 규칙 폴더 Shot(워커 실행 시간 창 안)과 트랜스크립트 이미지를 봇 홈 포커스 범위로만 `ShotRegistry`에 승인한다. 포커스가 바뀌면 읽을 수 없다. 비교 파일은 봇 홈의 `.session-timeline/`에만 만든다.
- **Needs you 질문**: 로컬 봇마다 `bot item list --status=needs_you`와 `bot item show --id=<n>`으로 질문·선택지를 읽어(봇 24개, 동시 3개, 30초 캐시) 파란 `Questions (N waiting)` 카드와 상태 표시줄 `? N needs you · M workers`로 보여 준다. 패널은 선택지별 복사·직접 쓴 답 복사·대화로 이동(`terminal.focus`, 없으면 `workspace.open`)만 한다. **주인 대신 보내지 않는다**: `terminal:send`·`agent:launch` 권한이 없고 CLI 쓰기 명령도 허용 목록에 없다.

## 결과

- 권한(capabilities)은 0.2.1과 같은 6개다. 새 권한 없이 CLI를 자식 프로세스로 읽는 것은 `trusted-worker`이기 때문에 가능하고, 이 신뢰 경계는 0001에서 이미 받아들였다.
- `orca`가 없거나 실패하면 봇 모드도 대화 트랜스크립트 타임라인(0.2.x 동작)으로 남고, `Bots & Workers`에는 안내 한 줄만 보인다. 실패는 캐시하지 않으므로 다음 갱신에 다시 시도한다.
- CLI 출력 형식이 바뀌면 `src/bots.ts` 파서를 고쳐야 한다. 파서는 모르는 필드와 형식이 틀린 행을 건너뛴다.
- CLI 호출은 한 번에 약 0.6초라, 개요는 캐시와 동시 실행 제한으로 상태 표시줄 갱신(1분)에 맞춘다.
