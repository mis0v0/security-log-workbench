# Phase 28.1 — axe-core + Playwright 접근성 자동 회귀 pilot

2026-10-20. 시작 `main`과 `origin/main`은 `88169bccc440ab10e3061f04987e541bf65af133`에서 clean, behind/ahead 0/0이었다. 해당 SHA의 [GitHub Actions run 39255398064](https://github.com/misosos/ai-security-log-analyzer/actions/runs/39255398064)는 completed/success다. 변경 전 macOS 전체 회귀는 **2,351 passed, 기존 경고 2개**, UI/Node 관련 pytest는 **17 passed, 같은 경고 2개**였다. 이 문서의 로컬 결과는 새 커밋을 push하기 전의 macOS 측정이다. 새 커밋의 Ubuntu CI 결과는 **NOT_TESTED**다.

## SEC-2 브라우저 공급망

2026-11-18 기준 현재 실행 계약이다. 아래 Phase 28.1 기록은 당시 환경과 결과를 보존한다.

- npm 잠금의 5개 정확한 버전을 OSV에 다시 조회했으며 일치 항목은 0건이었다. Playwright 1.64.1의 기본 Chromium 156.0.8078.4는 Skia 보안 수정 버전 156.0.8078.73보다 이전이다. CI Node는 11월 보안 릴리스인 24.22.3을 고정한다. [Playwright 브라우저 명세](https://github.com/microsoft/playwright/blob/v1.64.1/packages/playwright-core/browsers.json), [CVE-2026-118340](https://nvd.nist.gov/vuln/detail/CVE-2026-118340), [Node 릴리스](https://nodejs.org/en/blog/release/v24.22.3/)
- Ubuntu 24.04 x64 CI는 Google 공식 apt 경로의 Chrome Stable 158.0.8127.36-1 패키지를 사용한다. 전체 deb의 크기와 SHA-256이 맞을 때만 전용 임시 디렉터리에 추출한다. 패키지 설치 스크립트 및 Playwright의 Chromium/FFmpeg 공급 경로는 실행 경로에서 제외한다. 해시와 크기는 Google Packages.gz에서 확인했고, 해당 인덱스의 해시는 InRelease와 일치했다. InRelease 서명은 이번 작업 환경에서 검증하지 못했다. 최초 실행 승인 및 향후 핀 갱신 전에 독립적으로 확인한 Google 키로 서명 → 인덱스 → deb 해시 사슬을 검증한다. 핀 버전이 없어지거나 해시가 어긋나면 작업이 실패한다. [Chrome 보안 릴리스](https://chromereleases.googleblog.com/2026/11/), [Google Linux 저장소 및 키](https://www.google.com/linuxrepositories/)
- macOS arm64는 Google 공식 배포 Chrome Stable 158.0.8127.37 또는 사용 시점의 보안 수정판을 사용한다. 실행 전에 앱의 Info.plist 버전과 실제 arm64 실행 파일을 확인하고, codesign의 서명 검증과 Gatekeeper 평가로 Google 서명자와 배포 무결성을 확인한다. 검증한 앱의 Contents/MacOS/Google Chrome 절대 경로를 ASLA_TEST_CHROME에 지정한다. 테스트 코드는 이 경로를 신뢰하므로 로컬 서명·버전 검증은 운영자 책임이다. [Google 공식 다운로드](https://www.google.com/chrome/), [Chrome 보안 릴리스](https://chromereleases.googleblog.com/2026/11/)
- 두 접근성 진입점은 명시된 실행 파일과 chromiumSandbox: true로 실행한다. Ubuntu 24.04의 AppArmor 사용자 네임스페이스 제한은 설치 경로에 의존할 수 있어 runner.temp에 추출한 Chrome의 샌드박스 시작은 별도 검증이 필요하다. 제한이 걸리면 승인된 격리 러너와 해당 경로용 프로필을 검토한다. 워크플로에서 시스템 전역 정책을 완화하거나 샌드박스를 끄는 대체 경로는 없다. [Ubuntu AppArmor 제한](https://github.com/ubuntu/ubuntu-release-notes/blob/main/docs/24.04/index.md), [Playwright 실행 옵션](https://playwright.dev/docs/api/class-browsertype#browser-type-launch)

이번 단계는 정적 검증만 수행했다. 실제 패키지 바이트, macOS 서명, Ubuntu 샌드박스, Playwright와 Chrome 간 호환성, 접근성·CSP·외부 요청 차단·민감정보 회귀는 실행으로 확인해야 한다. INSTALL_HOLD를 유지한다.

### SEC-4-R6 시작 실패 진단

[Ubuntu CI 44504146659](https://github.com/mis0v0/ai-security-log-analyzer/actions/runs/44504146659)는 Chrome 패키지 전체 해시 검사와 추출 후 접근성 테스트의 브라우저 시작에서 실패했다. 해당 로그에는 Chrome의 실패 원인이 기록되지 않았다. Ubuntu의 문서상 Google Chrome AppArmor 프로필은 `/opt/google/chrome/chrome`에 적용되며 CI의 임시 추출 경로는 다르다. 실제 러너의 정책 적용과 namespace 거부는 미확인이다. [Ubuntu 24.04 정책](https://documentation.ubuntu.com/release-notes/24.04/)

시작 실패는 확인 가능한 메시지에 따라 `SANDBOX_DENIED`, `MISSING_LIBRARY`, `EXECUTION_PERMISSION`, `BROWSER_CRASH`, `OTHER_UNRESOLVED` 중 하나로 표시한다. `SANDBOX_DENIED`는 샌드박스 사용 불가의 증거이며 AppArmor가 원인이라는 단정은 아니다. 시작 오류의 원문, stderr, 원래 오류 스택과 원인 객체는 공개 로그나 아티팩트로 내보내지 않는다.

별도 승인 후 같은 Ubuntu 이미지에서 검증된 패키지와 동일한 실행기 옵션을 사용해 앱·페이지 없이 Chrome 시작 및 종료만 검사한다. 실패 범주와 함께 유효한 AppArmor 프로필의 실행 경로, namespace 정책, 공유 라이브러리 해석, Chrome 및 샌드박스 보조 파일의 존재·소유권·실행 권한, 마운트 실행 정책을 필요한 범위에서 확인한다. 권한 변경이 필요하다면 승인된 격리 러너에서 검증된 고정 경로에만 적용하는 정책을 별도로 검토한다. `chromiumSandbox: true`와 호스트의 전역 제한을 유지하며 브라우저 검증은 HOLD다.

### SEC-4-R7 시작 전용 실험 계획

실패한 CI의 기준 이미지는 Ubuntu 24.04.5 x86_64, `20261116.133.1`이다. 별도 승인된 일회용 러너에서 실제 이미지 리비전과 후보 커밋을 기록한다. 리비전이 다르면 동일 환경 재현으로 취급하지 않는다. 기존 PR 브랜치에 push하면 전체 PR workflow가 실행된다. 시작 전용 실험은 해당 workflow를 재사용하지 않으며 새 workflow나 trigger를 추가하려면 먼저 별도 검토와 승인이 필요하다.

1. 승인된 러너에서 기존 CI의 Chrome `158.0.8127.36-1` 고정 URL·크기·전체 SHA-256 및 추출 절차를 그대로 적용한다. 패키지의 서명된 출처 검증도 완료한 뒤 실행을 승인한다. 파일 종류·실행 가능 여부와 실행 파일 SHA-256을 기록하고, `$RUNNER_TEMP/asla-chrome/opt/google/chrome/chrome`을 `ASLA_TEST_CHROME`으로 지정한다. CI와 동일한 잠금 Playwright를 사용한다.
2. 비특권 계정과 일회용 임시 홈에서 `launchTestChrome()`만 호출한다. 연결에 성공하면 page나 context를 만들지 않고 즉시 `browser.close()`를 호출한다. 전체 시작·정리에는 러너의 유한한 시간 한도를 적용한다. 실험 전후 전용 프로세스 범위에서 Chrome과 helper 잔류 여부를 확인한다. 앱과 HTTP 서버는 시작하지 않는다.
3. 실패 시 고정 범주만 출력한다. 확인이 필요한 호스트 사실은 실행 경로의 유효 AppArmor 프로필 및 namespace 정책, 검증된 바이너리의 누락 라이브러리 수, 마운트의 `noexec` 여부, sandbox helper 존재·소유권·권한으로 제한한다. 승인된 경우에만 같은 프로세스에 해당하는 정책 거부 기록을 조회해 범주형 요약을 남긴다. 관련 커널 기록 또는 프로필에 접근할 수 없으면 해당 항목은 NOT_TESTED다. 로그 원문과 환경 변수는 공개하지 않는다.

샌드박스 시작·종료와 잔류 프로세스 없음은 실제 실행에서 확인해야 한다. 호스트 증거와 실패가 직접 연결될 때만 원인을 확정한다. 경로별 정책이 필요하면 별도 승인된 격리 러너에서 검증된 파일을 교체 불가능한 고정 경로에 두고 그 경로의 프로필만 검토한다. 이 계획은 브라우저 실행이나 러너 설정 변경을 승인하지 않는다.

### SEC-4-R8 경로 한정 AppArmor 프로필

[Ubuntu CI 47846370514](https://github.com/mis0v0/ai-security-log-analyzer/actions/runs/47846370514)의 고정 범주는 `SANDBOX_DENIED`였다. 샌드박스를 끄지 않고, 사용자 승인에 따라 CI에 특권 명령 하나를 예외로 허용했다. Ubuntu가 `/opt/google/chrome/chrome`에 제공하는 프로필과 같은 형태(`flags=(unconfined)`, `userns,`)를 해시 검증 후 추출한 Chrome의 정확한 경로에만 `sudo apparmor_parser --add`로 적재한다. 적재 전 다음을 모두 확인하며 하나라도 실패하면 단계가 실패한다: `RUNNER_ENVIRONMENT=github-hosted`, 허용 문자만 쓰는 절대 경로, 실행 파일이 심볼릭 링크가 아니고 일반 파일이며 `realpath -e` 결과가 같은 경로(상위 디렉터리 링크 없음), 추출 파일의 SHA-256이 해시 검증된 `.deb` 안의 같은 파일과 일치. `--add`는 같은 이름의 기존 프로필을 덮어쓰지 않고 실패한다. Ubuntu 기본 `chrome` 프로필은 다른 경로에 붙으므로 대상이 겹치지 않는다. wildcard를 쓰지 않는다. 남은 위험: 적재 후 Chrome 실행 전까지 같은 러너 사용자가 그 경로의 파일을 바꾸면 바뀐 파일도 `userns`를 받는다. GitHub 문서상 hosted 러너 사용자는 이미 암호 없는 sudo를 가지므로 이로 인한 추가 권한은 없다고 판단했다(이 성질은 이번 단계에서 재확인하지 않음). 호스트 전역의 `apparmor_restrict_unprivileged_userns`, setuid sandbox helper, `--no-sandbox`는 바꾸거나 쓰지 않는다. `tests/test_ci_workflow.py`는 이 명령 하나만 `sudo` 금지의 예외로 고정하고 프로필 범위를 검사한다. 프로필은 일회용 러너에만 적용되며 개발자 호스트 설정이 아니다.

## 범위와 실행 계약

Node가 없던 저장소에 `package.json`과 `package-lock.json`을 **UI 테스트 전용**으로 추가했다. 두 최상위 패키지는 `devDependencies`에 정확한 버전으로 고정한다. `npm ci --ignore-scripts --no-audit --no-fund`로 재현하고, 고정 Chromium headless shell만 `playwright install chromium --only-shell`로 설치한다. 브라우저는 `PLAYWRIGHT_BROWSERS_PATH`의 임시 위치에 둔다. `frontend/`, production Python dependency와 `uv.lock`, API/SSE schema, 탐지·관계·위험도·사례의 의미는 바꾸지 않았다. Production JS/CSS에 axe/Playwright import나 번들 과정은 없다. GOV.UK Frontend, Lucide, Chart.js, uPlot, Web Awesome은 설치하지 않았다.

테스트는 임시 `HOME`/`XDG_CONFIG_HOME`과 loopback `uvicorn`에서 **실제 배포 HTML/JS/CSS/CSP**를 연다. Live status 및 EventSource의 합성 상태만 테스트에서 주입한다. 실제 사용자 로그·기본 monitor config·checkpoint·사용자 홈 자료는 입력으로 쓰지 않는다. 테스트 브라우저는 loopback 외 page 요청을 거부하고, 외부 proxy를 무효 loopback으로 지정하며 DNS resolver를 제한한다. Chromium background networking도 끈다. 검사된 page 요청의 외부 origin 수는 0이었다. 이는 호스트 전체 네트워크 패킷의 완전한 증명이 아니다. 패키지/브라우저 설치 때의 npm·Playwright CDN 다운로드는 별도 공급망 단계다. Runtime telemetry나 version-check 호출은 테스트 page에서 관찰되지 않았고 production 실행 경로에는 Node 패키지가 없다.

테스트 중에만 `AxeBuilder`가 page에 주입된다. Production CSP(`default-src 'none'`, `script-src 'self'`, `style-src 'self'`, `connect-src 'self'`, `img-src/font-src/worker-src 'none'`)의 완화, `unsafe-inline`, `unsafe-eval`, CDN, 원격 font, runtime fetch는 없다. Production 정적 asset allowlist, `nosniff`, 128 KiB 상한도 그대로다.

## 공급망 고정 및 배포물 검증

2026-10-19~20 npm registry metadata와 실제 tarball 바이트의 SHA-512를 대조했다. Lockfile의 직접/전이 그래프는 정확히 아래 다섯 패키지다. 표의 integrity는 npm registry `dist.integrity`의 SHA-512 base64이며 tarball 재계산과 일치했다. [공식 axe wrapper manifest](https://github.com/dequelabs/axe-core-npm/blob/v4.14.0/packages/playwright/package.json), [Playwright 1.64.1 manifests](https://github.com/microsoft/playwright/tree/v1.64.1/packages), [npm lifecycle 문서](https://docs.npmjs.com/cli/v11/using-npm/scripts/)와 배포 metadata를 비교했다.

| 패키지 | 사용 관계 / 라이선스 | npm SHA-512 integrity |
| --- | --- | --- |
| `@axe-core/playwright@4.14.0` | 직접 dev, MPL-2.0; `axe-core ~4.14.0`, peer `playwright-core >=1` | `SGUhG5PIHd2eMdpgBF2PyQLOhX+qyDR2PT4cmoS4Qk2ak+jX/rrSvst9l0PGv5WTHolKpUMvVmoHpr4cZgf1RQ==` |
| `axe-core@4.14.0` | 전이, MPL-2.0 | `9WTZxEjsZ7b13TH8JPmbV2z8CHbl80/2hm3XPEG4JgNdQLK81IBRXmSxHfMAOkSqQeRxT/0dwNDz2GOm3zzpcQ==` |
| `@playwright/test@1.64.1` | 직접 dev, Apache-2.0; `playwright =1.64.1` | `IaYGml/nSOiZWROfPtuIL7neuu9qDOZ3TNvNljUIrhDMxiGTgPjzj/g9p9RxpS2tSepPDRY+UwAaEeiKtUvIAg==` |
| `playwright@1.64.1` | 전이, Apache-2.0; `playwright-core =1.64.1` | `HCrVhHr5QQuwYoswEUGTb7gGp522yflbv/ST8nF4sFWGuLjQCt17Q/EubpGGSNKYn1tsTCPZxqHhHCfVURu7UA==` |
| `playwright-core@1.64.1` | 전이/peer, Apache-2.0 | `BC4s8y6SEVA6Q1rSxZTto8hI1KUI3xXlHGZgvGqP4IqPdI/a6FX9H29IDNz7vKo9l21b6LfYosScPL6M3xxyDQ==` |

배포 tarball 다섯 개 모두 preinstall/install/postinstall script와 `.node`/`.dylib`/`.so`/`.dll` native addon이 없다. `@axe-core/playwright`의 `prepare`는 `pnpm exec playwright install && pnpm run build`이므로 **모든 npm lifecycle script를 `--ignore-scripts`로 막는다**. `playwright-core`에는 `webp_codec.wasm`이 있으며 이를 native addon 부재와 구분한다. 브라우저와 FFmpeg는 별도 native 실행물이다. npm lock integrity 검증과 별개로 브라우저 실행 파일 SHA-512를 CI에서 검사한다.

[Playwright 1.64.1 browser registry](https://github.com/microsoft/playwright/blob/v1.64.1/packages/playwright-core/browsers.json)와 [공식 설치 문서](https://playwright.dev/docs/browsers)에 따라 Chromium headless shell **156.0.8078.4, revision 1248**, FFmpeg revision **1013**만 설치한다. macOS arm64와 Ubuntu 24.04 x64의 Chromium archive는 `cdn.playwright.dev/builds/cft/156.0.8078.4/{mac-arm64,linux64}/chrome-headless-shell-*.zip`에서 Chrome for Testing GCS로 redirect된다. FFmpeg archive는 `cdn.playwright.dev/dbazure/download/playwright/builds/ffmpeg/1013/ffmpeg-*.zip`에서 Microsoft host로 redirect된다. Redirect와 최종 bytes를 확인했고 archive ZIP 검사 및 제공된 MD5와 계산값이 일치했다. FFmpeg archive는 LGPLv2.1 notice를 포함한다. 다른 브라우저 binary는 설치하지 않는다.

| 플랫폼 / 실행물 | 다운로드 archive 크기 | archive SHA-512 (hex) | 실행 파일 SHA-512 (hex) |
| --- | ---: | --- | --- |
| macOS arm64 Chromium shell | 103,778,487 B | `cb3b57c574152797ea41b806bf8579fd92982f71ae24adc88d85cf6e96fbb33c55d52935fea83dbd0cb77d7d2dd19e98bea1379ce5fd9c82303e0fcad49f4a58` | `140216da1077912c91e0764364ddd320d5b899fa2651da058fde5cec81bd53a45602ae8dd332f3fd369a84b51518be27ff427ab34ba241d4c367e2c32c288e5d` |
| Ubuntu x64 Chromium shell | 125,797,539 B | `f728498b50898cd538690e7bcc505d13d8bb7c51454e720752f235fcccf995a1aee867612890d0d9f558646e5cf074de81cb8f240d9d1750015ce9c6b5436830` | `2b1a87b7d808c989193887d24c2e7cfc74fc775629443eda629b72687585b95423f85ac180209d95ff3b562805c26a8b63afabb068dfa92b715da1246c0426b8` |
| macOS arm64 FFmpeg | 1,430,308 B | `bbd6b061f6a44380c6f4bef71d4bef235323ea43002cb439cfed36b3e5a9d634cbc4560da2002da5bc7f7a299957f2d0522701c8e74e2d0639add38f26b3049d` | `f580f0fa9ba978b71203966ccb4e7803688c4c68ac845000d5ac7442ef3daf61bb2a8efd57e33e5787663fd42947453e42695f5f6b35a4cd764a136f0786f003` |
| Ubuntu x64 FFmpeg | 2,302,701 B | `25b1b27e363e764bdb2aa9883bb6041d4a8e6ddd7125b26f74d401ba2043a56cb55e12e994de6e54e596b843c884eaf7929cd2d568f734edbc7193d0054d953f` | `7d5a4bd12741d3a62137f7702a5c754aad7ce24df2e3ca2e6af3cff67e2a59424d497353e6e8989d544b5a5f3d3213c0dcc0cab74bae89a0ef3f3cf2fb365217` |

CI는 `actions/setup-node` commit `949feb2413d6458794dcd2491c4babbbce0c15c1`(v7.1.0), Node **24.10.0**, npm lock과 Ubuntu 실행 파일 hash를 고정한다. 브라우저 설치는 네트워크를 필요로 하며 registry/CDN 가용성과 OS 라이브러리에 의존한다. 실제 새 커밋의 Ubuntu 실행 결과와 CI 증가 시간은 push 전이라 아직 측정하지 못했다.

## 검사 상태와 실패 처리

`tests/ui_accessibility_axe_pilot_28_1.mjs`는 다음 13개 독립 page를 검사한다: live 비활성 기본, 빈 live 초기 연결, 새 결과 대기, 관찰·관계·위험도·사례 적용, 일시 정지, `NO_LONGER_MATCHES`와 위험도 하향, private field 거부, `DEGRADED`, `FAILED`, replay gap, 합성 checkpoint reset 설명, 기존 3파일 form 오류, Linux Audit form 오류. **Checkpoint reset은 v0.3에서 CLI 절차다.** 해당 page section은 테스트에서만 붙인 동등한 합성 설명이며 제품 UI가 제공하는 기능으로 기록하지 않는다.

각 상태에서 DOM 안정 후 axe를 실행한다. 모든 rule을 활성화하고 serious/critical 위반·axe 실패·예상 상태 실패를 실패로 처리한다. 현재 예외 rule은 **0개**다. 출력 adapter는 상태 이름, impact, rule ID, 해당 rule의 node 수만 출력한다. Moderate/minor 위반이 생기면 출력·검토 대상이며 현재는 전 상태에서 위반 **0건**이다. `incomplete`는 자동 통과 증거가 아니며 별도 수동 판단이 필요하다. 수정 전 실제 production 접근성 결함은 발견되지 않았으므로 frontend 수정이나 사전 실패 회귀 테스트는 추가하지 않았다.

추가 계약은 문서 title/단일 h1, visible form label, 버튼 이름, `header`/`main`/`footer`, 중복 ID 부재, status/alert/aria-live, 숨겨진 live의 접근성 트리 배제, 오류 요약과 필드 연결, 대기 중 자동 적용 금지, SSE focus/scroll 유지, `NO_LONGER_MATCHES`/위험도 하향을 해결·안전으로 해석하지 않기, terminal/replay gap의 명시적 복구다. 색 대비와 상태 비색상 구분은 axe와 텍스트 계약의 자동 범위에서 검사된다. 실제 표시 조건 전체의 대비와 문구 적절성은 수동 검수다.

합성 canary가 포함된 **허용되지 않은 private SSE field**를 보내 rejection과 DOM 비노출을 확인한다. Production은 안전 projection만 노출한다. 이 검사는 trusted 내부 event/history의 보존·내용 검사와 다르다. 출력·오류에는 DOM text, HTML, selector, canary, 계정/IP/username/hostname, raw line, filename, config/log/checkpoint path, query, 내부 exception을 실지 않는다. Raw axe JSON, trace, HAR, video, screenshot과 CI artifact 업로드를 기본 생성하지 않는다. 실패 시에도 고정 오류 코드만 stdout/stderr로 내보낸다. Browser/context, 서버 SIGINT, listener, 임시 HOME은 종료 시 정리하고 실패도 별도 코드로 알린다. Secure erase는 주장하지 않는다.

## 비용, 결과, 남은 수동 gate

macOS arm64 개발 측정: `node_modules` 디스크 사용량 **22,680 KiB**, 브라우저 설치 디렉터리(Chromium shell+FFmpeg) **224,888 KiB**, lockfile **4 KiB**. `npm ci --ignore-scripts` 초기 설치는 약 **5초**, 기존 npm cache를 사용한 재설치는 **0.51초**였다. Browser download/설치 및 Ubuntu CI 전체 증가 시간은 아직 같은 조건으로 계측하지 못했다. 13상태 suite의 최초 실행은 **29.234초**, 후속 UTC **29.351초**, Asia/Seoul **17.748초**였다. 최종 코드 3회는 UTC **14.167초**, Asia/Seoul **14.445초**, UTC **14.523초**로 상태별 rule ID·위반 수가 동일하게 모두 0이었다. 워밍·시스템 부하·코드 수정에 따른 차이가 있어 운영 SLA나 CI 추정치가 아니다.

axe는 모든 접근성 문제를 찾지 못한다. Chromium 자동 검사는 실제 Safari와 동일하지 않다. Keyboard-only, 실제 Safari, 200% 확대/최소 폭, VoiceOver, 문구 이해도와 의미 적절성은 별도 수동 gate다. 자동 통과를 WCAG 2.2 A/AA 준수 선언으로 사용하지 않는다. 색 대비 자동 판정도 모든 상태와 실제 디스플레이 조건을 증명하지 않는다. 현재 pilot은 Mac에서 Chromium만 실행했으며 Ubuntu는 새 CI가 실행되기 전까지 **NOT_TESTED**다.

## 로컬 검증 기록

- 잠긴 Node 재설치 `npm ci --ignore-scripts --no-audit --no-fund` PASS. Python `uv lock --check` PASS; production runtime 의존성 집합과 `uv.lock`은 변경하지 않았다.
- Mac Chromium 13상태 접근성 suite 3회 반복 PASS, serious/critical **0건**, 다른 impact의 위반도 **0건**, 예외 rule **0개**, 외부 page 요청 **0건**. 합성 private field는 거부되고 DOM에서 발견되지 않았다. Canary 문자열은 stdout/stderr에 출력되지 않았고 pytest failure/CI summary용 raw axe report는 생성하지 않는다.
- 문서·CI 계약 focused **16 passed**, UI/Node·API/SSE·개인정보를 포함한 focused **60 passed, 기존 경고 2개**. 전체 `uv run pytest -q` **2,354 passed, 기존 경고 2개**. 중간 전체 실행에서 기존 CI action 목록, 단계별 env, Node manifest 부재를 전제로 한 계약 테스트 3건이 실패했고, 의도된 dev-only Node 도입에 맞춰 계약을 좁혀 고친 후 위 최종 결과로 재검증했다.
- `uv run python -m app.evaluation --format text`: 합성 인증·웹 **79/79**, Linux Audit **21/21**, risk **70/70**, case **70/70**. 이는 운영 탐지율이 아니다. Python `compileall`, 새 Node 파일 `node --check`, `git diff --check`, 새 파일의 민감 경로·secret 문자열 검사 PASS.
- 실제 loopback 서버 health, 제품 asset/CSP 응답, 격리 HOME, 종료 후 listener 부재와 임시 HOME 삭제는 browser suite에서 검사한다. Browser/context·server 종료 실패는 고정 `CLEANUP_FAILED`로 실패한다. Mac 실행 PASS. Ubuntu 새 커밋 CI, 실제 Safari/keyboard/zoom/VoiceOver는 **NOT_TESTED**다.
