# HTTP request-target 의미 보존 — Phase 3A

확인일: 2026-12-08. 기준 main은 `75c3d3fd5229bb8480fc9d940607f9fa5411d489`이다. 수정 범위는 CLF/Combined Access Parser에서 request-target을 path와 query로 나누는 부분 하나다. 이 문서는 **합성 반례로 확인한 Parser 결함의 수정 기록**이며 운영 탐지 성능을 입증하지 않는다.

## 1. 실제 운영 로그 연구와의 관계

- 실제 운영 로그를 이용한 분석기 신뢰성 조사(Phase 2) 과정에서 관련 코드 경로를 검토했다.
- 코드 조사와 합성 반례를 통해 요청 대상 해석 결함을 확인했다.
- 같은 반례로 수정 전후의 의미 보존과 탐지 결과를 검증했다.

Phase 2에서 사용한 공개 데이터(Online Shop Server Logs v1, DOI `10.5281/zenodo.18895701`, 178,939행, SHA-256 `d60f8cf9…4f59`)에는 선행 `//` target이 **0행** 있었다. 178,939행 모두 단일 `/`로 시작하는 origin-form이었다. 이 데이터를 수정하거나 제품에 넣지 않았으며, 이번 수정의 근거로도 사용하지 않았다.

## 2. 문제 발견과 기존 설계의 전제

Phase 2에서 Access Parser의 입력 경계를 검토하던 중 다음 줄이 눈에 띄었다.

```python
url = urlsplit(request_target)   # 수정 전 app/parser/access_log.py
```

기존 설계는 "로그의 request-target은 일반 URL 문자열이므로 범용 URI 분석 함수로 path와 query를 나눌 수 있다"고 전제한다. 같은 파일의 Nginx JSON 프로파일은 `partition("?")`을 사용하고 선행 `//`를 path로 보존한다. 따라서 같은 요청이라도 로그 형식에 따라 다른 path가 만들어졌다.

## 3. 반례

수정 전 기준 SHA에서 합성 입력으로 독립 재현한 결과다.

| 로그의 request-target | 수정 전 path / query | 수정 전 결과 |
|---|---|---|
| `//.git/config` | `/config` / 없음 | Sensitive Resource Probing 비검출 |
| `//.env` | `''` / 없음 | 비검출. 빈 path는 web helper에서 조용히 제외 |
| `//..//etc/passwd` | `/etc/passwd` / 없음 | Path Traversal 비검출 (`..`가 host로 해석됨) |
| `//wp-login.php` | `''` / 없음 | — |
| `///x/y` | `/x/y` / 없음 | 슬래시 하나 손실 |
| `//?q=1` | `''` / `q=1` | — |
| `//[x` | **레코드 거부** (`Invalid access request target.`) | `/[x`는 허용되므로 슬래시 개수에 따라 수용 여부가 달라짐 |

모든 경우에 내부 `NormalizedEvent.raw`에는 원문이 그대로 남아 있었다. 그럼에도 탐지기는 raw가 아니라 구조화된 `HttpContext.path`를 평가하므로, 원문을 보존해도 관찰이 사라졌다.

## 4. 근본 원인: 두 문법의 충돌

| 근거 | 내용 |
|---|---|
| RFC 9112 §3.2 | `request-target = origin-form / absolute-form / authority-form / asterisk-form` |
| RFC 9112 §3.2.1 | `origin-form = absolute-path [ "?" query ]`. 원 서버에 직접 요청할 때 클라이언트는 path와 query만 보낸다 |
| RFC 9110 §4.1 | `absolute-path = 1*( "/" segment )` |
| RFC 3986 §3.3 | `segment = *pchar`이므로 segment는 비어 있을 수 있다. 따라서 `//.git/config`는 올바른 absolute-path다 |
| RFC 3986 §3, §4.2 | URI reference에서는 "When authority is not present, the path cannot begin with two slash characters". 두 슬래시로 시작하는 relative reference는 network-path reference(authority 포함)다 |
| Python 문서 | `urlsplit()` "recognizes a netloc only if it is properly introduced by '//'" |

`urlsplit()`은 자기 계약대로 정확히 동작한다. 함수의 버그가 아니다. 문제는 호출자가 **HTTP origin-form 문법을 따르는 데이터**를 **URI reference 문법을 기대하는 함수**에 넘긴 데 있다. 두 문법은 단일 `/`로 시작하는 target에서는 같은 결과를 내지만, `//`로 시작하면 서로 다르게 해석한다. 그래서 대부분의 정상 로그와 기존 테스트에서는 차이가 드러나지 않았다.

### 로그가 기록하는 값

| 단계 | 값 |
|---|---|
| 서버가 받은 요청 | request-line의 request-target |
| nginx `combined` | `"$request"`: "full original request line". `$request_uri`는 "full original request URI (with arguments)"이고, `$uri`는 "current URI in request, normalized"로 내부 redirect 등으로 바뀔 수 있다 |
| Apache `%r` | "First line of request. Does not adhere to MergeSlashes". 반면 `%U`는 MergeSlashes를 따른다 |
| 로그 escape | nginx와 Apache 모두 `"`, `\`, 비인쇄 문자를 `\xHH` 등으로 escape한다. Parser는 이를 정확히 한 번 해제한다 |
| Parser | target을 path와 query로 분리만 한다. percent decoding은 하지 않는다 |
| Detector | 자체 경계 안에서 percent decoding을 따로 수행한다 |

따라서 Combined 로그의 `//`는 서버가 **받은** 원문 표현이다. 서버가 최종적으로 어떤 리소스를 처리했는지(`merge_slashes`, `MergeSlashes`, rewrite)는 로그에 나타나지 않는다. 이번 수정은 기록된 값을 보존할 뿐이며 처리된 리소스를 확정하지 않는다.

## 5. 기존 테스트가 결함을 허용한 이유

- `tests/test_nginx_json_real_log_2.py`의 parity 테스트는 CLF와 JSON 결과를 비교했다. 하지만 `//assets/item` 행을 `lines[:-1]`로 **제외**하고 "CLF's existing urlsplit behavior drops a leading // authority"라는 주석을 남겼다. 차이를 보고도 기록만 하고 고치지 않은 것이다.
- CLF용 테스트와 corpus에는 `//` target이 하나도 없었다. 모든 테스트가 통과했지만 이는 "테스트한 입력에서 기대대로 동작함"을 뜻할 뿐, "로그의 의미를 보존함"을 뜻하지 않는다.

## 6. 해결 방법 비교

| 기준 | A. 유지 + 문서화 | B. `//` 시작만 특수 처리 | **C. origin-form 명시 처리 (선택)** | 참고: 모든 target에 `partition` |
|---|---|---|---|---|
| 의미 보존 | 손실 유지 | 보존 | 보존 | 보존 |
| HTTP 문법 적합성 | 불일치 | 증상 기준 분기 | 형식(origin-form) 기준 분기 | absolute-form 의미 붕괴(`http://h/a`가 path가 됨) |
| 기존 호환성 | 완전 | 단일 `/` 동일 | 단일 `/` 동일 (테스트로 증명) | absolute-form, `*` 결과 변경 |
| 탐지·증거 영향 | 비검출 유지 | 복구 | 복구 | 복구 + 기타 형식 변화 |
| 검증 안전성 | — | 유지 | 유지 | 유지 |
| 복잡도·범위 | 0 | 1개 분기 | 1개 helper | 1줄 |
| 반례 위험 | `//` 은닉 | `///` 등 경계 누락 가능 | `/` 접두 전체를 하나의 규칙으로 처리 | 비-origin 형식 |

**C를 선택한 이유.** B와 C의 코드 크기는 비슷하다. 그러나 C는 "어떤 형식인가"를 기준으로 분기하므로 RFC의 정의와 직접 대응한다. 단일 `/` target에서는 기존 `urlsplit` 결과와 같다는 것을 별도 테스트로 증명했다. 비-origin 형식은 지원을 넓히지도 좁히지도 않도록 기존 경로에 그대로 둔다.

## 7. 수정

`app/parser/access_log.py`

```python
# 수정 전
url = urlsplit(request_target)
... path=url.path, query=url.query or None

# 수정 후
def _split_request_target(target):
    if target.startswith("/"):            # origin-form (RFC 9112 3.2.1)
        path, _, query = target.partition("#")[0].partition("?")
        return path, query
    url = urlsplit(target)                # 다른 형식: 기존 처리 유지
    return url.path, url.query
```

- `#` 처리: CLF는 이전에도 fragment를 버렸고 그 처리를 유지한다. 단일 `/` target에서 `urlsplit`이 하던 것과 같다. JSON 프로파일은 `#`을 거부한다. 이 차이는 이번 범위 밖으로 남긴다.
- 그대로 유지되는 것: percent decoding 없음, 로그 escape 1회 해제, 제어문자·잘못된 escape 거부, timestamp·IP·status·size 검증, `raw` 보존.
- 그 밖의 변경: `app/evaluation_snapshot_delivery.py`의 Access Parser source pin 1개를 갱신했다. 평가 corpus와 snapshot payload에는 CLF `//` target이 없어 바뀌지 않았다.

## 8. 검증

### 변경 전후 (합성, 같은 입력)

| 입력 | 변경 전 | 변경 후 |
|---|---|---|
| `/.git/config` (대조군) | `SENSITIVE_VCS_METADATA` 1건, risk MEDIUM | 동일 |
| `//.git/config` | 비검출, LOW, path `/config` | `SENSITIVE_VCS_METADATA` 1건, MEDIUM, path `//.git/config` |
| `//.env` | 비검출, path `''` | `SENSITIVE_ENV_FILE` 1건 |
| `//static/app.css` | 비검출, path `/app.css` | 비검출, path `//static/app.css` |
| `//..//etc/passwd` | Path Traversal 비검출 | `PATH_PARENT_SEGMENT` 관찰 |
| 로컬 텍스트 API, 위 4줄 | 독립 관찰 1건 | 독립 관찰 3건 |
| 실시간 parse, 위 4줄 | path `/.git/config`, `/config`, `''`, `/app.css` | 원문 path 그대로 |
| 공개 API, HTML, 로컬 API 응답 | target 문자열과 IP 노출 없음 | 노출 없음 |

복구된 결과는 "민감 리소스 형태의 요청 경로가 **기록되었다**"는 관찰이다. 리소스 존재, 접근 성공, 정보 노출을 뜻하지 않는다. 위험도 정책은 바꾸지 않았으므로 단일 `/` 대조군과 같은 기존 규칙이 적용된다.

### 회귀 테스트

| 항목 | 결과 |
|---|---|
| 신규 `tests/test_access_request_target_semantics.py` | 수정 전 14 failed / 46 passed. 실패는 모두 `//` 사례였다. 수정 후 60 passed |
| Parity 테스트 강화 | `//assets/item`을 포함한 8행 전체에서 path/query 동일 + 전체 분석 결과 동일. 원래 parser로 되돌려 실행하면 실패함을 확인했다 |
| 전체 `uv run pytest -q` | 기준 4381 passed / 2 warnings → 4441 passed / 2 warnings (+60, 신규 테스트 수와 일치) |
| `uv lock --check`, `git diff --check`, `compileall` | 통과 |
| Linux 전용 restricted report smoke | macOS에서는 platform 단계에서 의도적으로 중단되어 **로컬 미실행**. CI에서 확인 필요 |

신규 테스트는 다음을 다룬다.

- 일반·루트·빈 query·`?` 반복
- 선행 슬래시 여러 개, 내부 연속 슬래시
- 인코딩된 `/`, `?`, `#`
- 로그 escape(정상, 잘못된 것, 제어문자, 공백)
- absolute-form, asterisk-form, authority 형태, 상대 문자열의 기존 처리 유지
- raw 보존
- Detector와 Evidence의 비노출
- 정상 `//` 경로에서 새 관찰이 생기지 않음

## 9. 한계

- 결함은 합성 반례로 확인했고 실제 운영 로그에서는 관측되지 않았다. 운영 미탐률이나 탐지율 개선은 측정하지 않았다.
- 서버의 slash 병합이나 rewrite 이후 실제로 처리된 리소스는 알 수 없다.
- 기록만 하고 고치지 않은 것:
  - authority-form 형태 문자열(`h.example:443`)이 `urlsplit`에서 path `443`이 되는 기존 처리
  - CLF와 JSON의 `#` 처리 차이 (CLF는 버리고 JSON은 거부)
  - absolute-form에서 host 정보 미보존
- `//[x`처럼 이전에 거부되던 레코드는 이제 단일 `/`와 같은 기준으로 수용된다. 이는 의도한 수용 범위 정렬이며, 단일 `/` 입력에 대해 이미 존재하던 수준을 넘어 지원을 확장하지 않는다.

## 10. 일반화할 수 있는 교훈

로그를 파싱하는 일은 문자열을 나누는 일이 아니라, 로그가 기록한 **원래 프로토콜 데이터의 문법**으로 값을 읽는 일이다. 표준 함수가 정확해도 다른 문법의 데이터를 넘기면 결과가 틀릴 수 있다. 이 사례로 다른 시스템에도 같은 결함이 있다고 주장하지는 않는다.

---

## 학습 자료

**HTTP request-target이란.** 요청 첫 줄 `GET //.git/config HTTP/1.1`의 가운데 토큰이다. 형식은 네 가지다.

| 형식 | 예 | 쓰이는 상황 | 이 Parser의 처리 |
|---|---|---|---|
| origin-form | `/a?x` | 원 서버에 직접 보내는 일반 요청 | path와 query로 명시 분리 (이번 수정) |
| absolute-form | `http://h/a?x` | 프록시로 보내는 요청. 서버도 수용해야 함 | 기존 `urlsplit` (host는 보존하지 않음) |
| authority-form | `h:443` | CONNECT 전용 | 기존 `urlsplit`. 의미 있는 지원 없음 |
| asterisk-form | `*` | 서버 전체 OPTIONS 전용 | 기존 `urlsplit`, path `*` |

**origin-form과 URI reference의 차이.** URI reference에서 `//`는 "여기서부터 host"라는 표시다. origin-form에는 host 자리가 없으므로 `//`는 빈 segment가 하나 있다는 뜻일 뿐이다.

**`urlsplit()`의 역할.** URI reference를 scheme, netloc, path, query, fragment로 나눈다. 받은 문자열이 URI reference라고 가정한다.

**원문을 보존했는데도 탐지가 누락된 이유.** 탐지기는 `raw`가 아니라 구조화된 `HttpContext.path`를 본다. 정보가 사라진 곳은 Parser 출력 단계다.

### 질문 (먼저 직접 답해 보기)

1. `GET //..//etc/passwd HTTP/1.1`에서 수정 전 Parser의 path는 무엇이었고, `..`는 어디로 갔는가?
2. 단일 `/` target에서는 `urlsplit`과 `partition` 방식이 같은 결과를 낸다. 왜 그런가? 다른 결과를 내는 단일 `/` 입력이 있는가?
3. `http://h/a?x` 같은 absolute-form에도 `partition`을 적용하지 않은 이유는 무엇인가?
4. 수정 후 `//.git/config`가 탐지되었다. 이 결과로 서버의 `.git/config`가 노출되었다고 말할 수 있는가?
5. 기존 parity 테스트는 통과하고 있었다. 어떤 설계 때문에 이 결함을 잡지 못했는가?

### 해설

1. path는 `/etc/passwd`였다. `urlsplit`이 `//` 뒤의 `..`를 netloc(host)으로 분리했고, path에서 부모 참조가 사라졌기 때문에 Path Traversal이 평가할 대상이 없었다.
2. 단일 `/`로 시작하면 URI reference 문법에서도 authority가 없는 path로 읽힌다. 남는 차이는 fragment와 query 구분자 처리뿐인데, 수정 코드는 `#`을 먼저 잘라내고 첫 `?`에서 나누어 `urlsplit`과 같은 순서로 처리한다. 제어문자와 공백은 그 전에 거부되므로 `urlsplit`의 문자 제거 규칙도 차이를 만들지 않는다. 이를 `test_single_slash_targets_keep_the_previous_urlsplit_result`의 corpus로 확인했다. 다만 이는 모든 문자열에 대한 증명이 아니라 고정 corpus에 대한 검증이다.
3. absolute-form에서 path는 host 뒤에서 시작한다. `partition`을 쓰면 `http:` 등이 path에 섞여 의미가 깨진다. 이번 범위는 지원을 넓히거나 좁히지 않는 것이므로 기존 처리를 유지했다.
4. 말할 수 없다. 로그는 그런 형태의 요청이 기록되었다는 사실만 보여 준다. 상태값, 크기, slash 병합 설정은 리소스 존재나 노출을 입증하지 않는다.
5. 차이가 나는 유일한 행을 비교 대상에서 빼고(`lines[:-1]`) 주석으로 "legacy"라고 기록했다. 그리고 CLF 쪽에는 `//` 입력이 아예 없었다. 테스트는 입력 공간 중 결함이 드러나는 부분을 의도적으로 피하고 있었다.
