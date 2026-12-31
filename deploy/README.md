# 배포

두 가지 방법을 제공합니다.

| 방법 | 대상 | Postgres/Keycloak |
|---|---|---|
| **docker-compose** (`docker-compose.prod.yml`) | 단일 호스트 셀프호스트 | 함께 번들(한 번에 기동) |
| **Helm** (`deploy/helm/simple-wiki`) | Kubernetes | 외부(관리형/기존) 사용 |

빌드되는 이미지: `simple-wiki`(앱), `simple-wiki-mcp`(원격 MCP), `simple-wiki-eval-runner`(답변 측정 실행기, 선택).

---

## 1) docker-compose (올인원)

앱 + Postgres + Keycloak + MCP 를 한 번에 띄웁니다.

**사전 준비**
- Docker / Docker Compose
- 브라우저 로그인 리다이렉트를 위해 호스트 `/etc/hosts` 에 한 줄 추가(issuer 호스트 공유):
  ```
  127.0.0.1 keycloak
  ```
  (앱 컨테이너는 도커 DNS로 `keycloak`을, 브라우저는 이 hosts 항목으로 찾습니다.)

**실행**
```bash
cp .env.prod.example .env.prod        # AUTH_SECRET 등 채우기 (openssl rand -base64 32)
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build
```

- 앱: http://localhost:3000
- Keycloak: http://localhost:8080 (admin / .env.prod 값). 테스트 계정은 realm-export 시드(alice/bob/wiki-admin)
- MCP: http://localhost:3333/mcp  (`Authorization: Bearer <PAT>`)

`migrate` 서비스가 부팅 시 `prisma migrate deploy`를 1회 실행하고 종료합니다. 첨부파일과 DB는
named volume(`attachments`, `pgdata`)에 저장됩니다.

> 참고: 번들 Keycloak은 `start-dev` 모드(데모/셀프호스트용)입니다. 대규모 운영은 아래 Helm +
> 외부 Keycloak(프로덕션 모드)을 권장합니다.

---

## 2) Helm (Kubernetes, 외부 Postgres·Keycloak)

**사전 준비**
- 외부 PostgreSQL 16 (DATABASE_URL)
- 외부 Keycloak: realm `simple-wiki`, client `simple-wiki-app`(confidential), redirectUris에 앱 공개 URL 등록
  - Keycloak이 내부/사설 CA 인증서를 쓰면 CA 체인(PEM)을 `config.keycloakCA` 값으로 전달 (앱 파드에 마운트되어 `NODE_EXTRA_CA_CERTS`로 등록됨)
- 이미지 레지스트리에 `simple-wiki`, `simple-wiki-mcp` 푸시

**이미지 빌드·푸시**
```bash
docker build -t <registry>/simple-wiki:1.0.0 .
docker build -t <registry>/simple-wiki-mcp:1.0.0 ./mcp-server
docker push <registry>/simple-wiki:1.0.0
docker push <registry>/simple-wiki-mcp:1.0.0
```

**설치**
```bash
helm install wiki deploy/helm/simple-wiki \
  --namespace wiki --create-namespace \
  --set image.repository=<registry>/simple-wiki --set image.tag=1.0.0 \
  --set mcp.image.repository=<registry>/simple-wiki-mcp --set mcp.image.tag=1.0.0 \
  --set config.authUrl=https://wiki.example.com \
  --set config.keycloakIssuer=https://auth.example.com/realms/simple-wiki \
  --set ingress.enabled=true --set ingress.host=wiki.example.com \
  --set-string secrets.authSecret="$(openssl rand -base64 32)" \
  --set-string secrets.databaseUrl="postgresql://user:pass@pg-host:5432/wiki" \
  --set-string secrets.keycloakSecret="<keycloak client secret>"
```

운영에서는 비밀값을 values로 넘기지 말고 **기존 Secret**을 참조하세요:
```bash
--set secrets.create=false --set secrets.existingSecret=simple-wiki-secrets
# Secret은 키 AUTH_SECRET / DATABASE_URL / AUTH_KEYCLOAK_SECRET 를 가져야 함
```

**동작 방식**
- 마이그레이션: 앱 파드의 initContainer가 `prisma migrate deploy`를 실행(멱등적, Secret 존재 후 실행).
- 첨부파일: PVC(`persistence`). 기본 `ReadWriteOnce` + `replicaCount: 1`.
  스케일아웃(replicas>1 / HPA) 시 `persistence.accessMode=ReadWriteMany` 볼륨이 필요합니다(디스크 저장 한계).
- 업그레이드: 첨부파일 PVC가 `ReadWriteMany`가 아니면(기본값) 옛 파드를 내린 뒤 새 파드를 띄웁니다(`Recreate`).
  그동안(마이그레이션 시간 포함) 위키가 열리지 않습니다. `storage.driver=s3`나 `ReadWriteMany`면 끊기지 않고 바뀝니다.
  서버 쪽 적용(`kubectl apply --server-side`, 이를 쓰는 배포 도구)에서 `spec.strategy.rollingUpdate: Forbidden`으로 거절되면 한 번만 실행하고 다시 올립니다:
  `kubectl -n wiki patch deployment wiki-simple-wiki-app --type=merge -p '{"spec":{"strategy":{"type":"Recreate","rollingUpdate":null}}}'`
- MCP: `mcp.enabled=true`(기본). 클러스터 내부에서 앱 서비스로 연결되며, 원격 노출은
  `mcp.ingress.enabled=true` + `mcp.ingress.host` 로 설정. 각 LLM이 자기 PAT를 헤더로 붙여 인증합니다
  (브라우저 로그인은 아래 "MCP Keycloak 로그인"). 공개 노출 시 `mcp.allowedHosts` 로 DNS 리바인딩 보호 권장.

주요 values는 `deploy/helm/simple-wiki/values.yaml` 참고.

## MCP Keycloak 로그인 (사내 Keycloak, 권장)

사용자가 PAT를 복사하지 않고 Claude Code에서 사내 Keycloak으로 로그인해 MCP를 쓰게 합니다. 기본은 꺼져 있고,
아래 세 가지를 모두 해야 켜집니다: ① Keycloak client 생성 ② 위키 앱 `config.oauth.*` ③ MCP `mcp.oauth.*`.

### ① 사내 Keycloak client 체크리스트

realm에 client `simple-wiki-mcp`를 만듭니다(로컬 dev는 `keycloak/realm-export.json`에 같은 값이 들어 있음).

- **타입**: public client(secret 없음), PKCE `S256` 강제(Advanced → Proof Key for Code Exchange Code Challenge Method).
- **Flow**: standard flow만 on. implicit / direct access grants / service accounts는 **off**.
- **Valid redirect URIs**: `http://localhost:29187/callback`, `http://127.0.0.1:29187/callback` (콜백 포트 29187 고정).
- **Audience**: **이 client에만** Audience mapper 추가 — Included Custom Audience `simple-wiki-api`, Add to access token **on**,
  Add to ID token off. optional client scope로 만들지 않고(authorize 요청에 scope를 덧붙이면 누구나 받게 됨),
  웹 로그인 client `simple-wiki-app`에도 붙이지 않습니다.
- **Client scopes**: `basic`(`sub` 클레임), `profile`, `email`을 default로 둡니다. `basic`이 빠지면 `sub`가 없어 위키가 거부합니다.
  `offline_access`는 default·optional **모두 미할당**(refresh token이 사내 SSO 세션에 묶이고, 차단된 사용자가 오래 남지 않음).
- **Advanced → 토큰 수명**: Access Token Lifespan **5분**, Client Session Max **8시간**(위키 웹 세션 `maxAge`와 동일),
  Client Session Idle은 realm 기본.

> **신뢰 전제**: 위키 API는 realm이 서명한 토큰의 `aud` / `azp` / `sub`를 믿습니다. 따라서 **사내 realm의 client와
> protocol mapper는 realm 관리자만 만들 수 있어야** 합니다. 일반 사용자가 자기 client에 hardcoded claim mapper를 붙여
> 이 값들을 위조할 수 있다면 이 방식은 성립하지 않습니다(그 경우 introspection 기반으로 재설계 필요).

### ② 운영 env

| 대상 | 변수 | helm values | 설명 |
|---|---|---|---|
| 위키 앱 | `WIKI_OAUTH_AUDIENCE` | `config.oauth.audience` | 토큰 `aud`에 있어야 하는 값 (`simple-wiki-api`) |
| 위키 앱 | `WIKI_OAUTH_ALLOWED_AZP` | `config.oauth.allowedAzp` | 허용 client(`azp`) 쉼표구분 (`simple-wiki-mcp`). **비면 Keycloak 토큰 전부 401** |
| 위키 앱 | `WIKI_OAUTH_ISSUER` | `config.oauth.issuer` | 선택. 기본 `AUTH_KEYCLOAK_ISSUER` |
| 위키 앱 | `WIKI_OAUTH_CLIENT_LABELS` | `config.oauth.clientLabels` | 선택. 편집 기록 표시이름 `azp=이름,…` (기본 "Claude Code (MCP)") |
| MCP | `MCP_PUBLIC_URL` | `mcp.oauth.publicUrl` (+ `mcp.oauth.enabled=true`) | 외부에서 보이는 MCP 엔드포인트 전체 URL |
| MCP | `MCP_OAUTH_ISSUER` | `mcp.oauth.issuer` | Keycloak realm issuer. 차트는 비우면 `config.keycloakIssuer` 사용(차트 외 배포에선 필수) |

```bash
helm upgrade --install wiki deploy/helm/simple-wiki ... \
  --set config.oauth.audience=simple-wiki-api \
  --set config.oauth.allowedAzp=simple-wiki-mcp \
  --set mcp.ingress.enabled=true --set mcp.ingress.host=mcp.example.com \
  --set mcp.oauth.enabled=true --set mcp.oauth.publicUrl=https://mcp.example.com/mcp
```

설치 후 `helm status`/`NOTES.txt`에 사용자용 설치 명령(`claude mcp add-json ...`)이 실제 값으로 출력됩니다.

**확인 사항**
- `MCP_PUBLIC_URL`의 경로는 `MCP_PATH`(기본 `/mcp`)와 같아야 합니다. 이 차트의 MCP ingress는 MCP 호스트를 `/`로 서빙하므로
  `https://<mcp 호스트>/mcp`면 맞습니다. 경로 접두사를 붙이는 리버스 프록시 뒤에서는 `MCP_PUBLIC_URL`의 경로와 `MCP_PATH`가 같아야 합니다.
- 위키 앱이 issuer(`.../protocol/openid-connect/certs`)에서 서명 키를 받아 검증하므로, 앱 파드에서 issuer에 닿고 사내 CA를
  신뢰해야 합니다(`config.keycloakCA`가 웹 로그인과 같이 적용됨). `iss`는 `WIKI_OAUTH_ISSUER`(없으면 `AUTH_KEYCLOAK_ISSUER`)와 정확히 일치해야 합니다.
- `WIKI_API_TOKEN` 폴백 토큰은 설정하지 마세요. 헤더 없는 요청이 폴백으로 처리돼 로그인이 시작되지 않습니다.
- 거부 사유(iss/aud/azp/exp/서명)는 앱 로그에 `[api-auth] oauth 거부: ...`로 남습니다(토큰 본문은 기록하지 않음).

**docker-compose.prod.yml에서는 동작하지 않습니다.** 번들 Keycloak의 issuer가 `http://keycloak:8080`(hosts 트릭)이라
Claude Code가 토큰 엔드포인트를 거부합니다(https 또는 localhost만 허용). 그래서 compose에는 env를 주석 예시로만 두었습니다.
OAuth 로그인은 사내 https Keycloak + Helm 구성에서 쓰고, 로컬 시험은 `docker-compose.yml`(Keycloak `localhost:8080`)로 합니다 —
[`mcp-server/README.md`](../mcp-server/README.md#keycloak-로그인-원격-http-권장) 참고.

## 답변 측정 실행기

정해진 시간에 위키의 답변 측정을 돌리는 상주 프로세스(`node scripts/wiki-eval/eval.mjs serve`)입니다. 기본은 꺼져 있고,
포트를 열지 않으며(위키에 일감을 물어 보는 쪽), **반드시 한 개만** 띄웁니다. 둘 이상 띄우면 같은 측정을 두 번 돌릴 수 있습니다
(차트는 복제본을 1로 고정하고 자동 확장 리소스를 만들지 않습니다). 시간대·스페이스별 일정은 위키의 `/eval/settings`에서 정하고,
시각의 기준은 위키 앱의 `EVAL_TIME_ZONE`(기본 `Asia/Seoul`; helm `config.evalTimeZone`)입니다.

실행기는 **전체 관리자의 읽기 전용 토큰**으로 위키 API와 MCP(읽기 도구)만 부릅니다. 위키 DB에 닿지 않고 문서를 고칠 수 없습니다.
LLM 서버는 OpenAI 호환 주소(`EVAL_LLM_BASE_URL`)이며, 모델 이름은 위키가 정해 준 값을 씁니다. 토큰과 키는 파일로만 읽습니다.

**이미지 빌드·푸시** (빌드 맥락은 저장소 루트)
```bash
docker build -f Dockerfile.eval-runner -t <registry>/simple-wiki-eval-runner:1.0.0 .
docker push <registry>/simple-wiki-eval-runner:1.0.0
```

**Helm으로 켜기**
```bash
# Secret: 키 wiki-token(전체 관리자의 읽기 전용 토큰), 선택으로 LLM API 키(키 이름은 evalRunner.secretKeys.llmKey)
kubectl -n wiki create secret generic eval-secrets --from-file=wiki-token=./wiki-token --from-file=llm-key=./llm-key

helm upgrade wiki deploy/helm/simple-wiki --reset-then-reuse-values \
  --set evalRunner.enabled=true \
  --set evalRunner.image.repository=<registry>/simple-wiki-eval-runner --set evalRunner.image.tag=1.0.0 \
  --set evalRunner.llmBaseUrl=http://llm.internal:4000 \
  --set evalRunner.existingSecret=eval-secrets \
  --set evalRunner.secretKeys.llmKey=llm-key
```
- 옛 배포를 올릴 때는 `--reuse-values` 대신 `--reset-then-reuse-values`(Helm 3.14 이상)를 씁니다. `--reuse-values`는 새 차트에
  생긴 값을 채우지 않아 `nil pointer evaluating` 오류로 멈춥니다.
- `evalRunner.llmBaseUrl`, `evalRunner.existingSecret`은 켰을 때 필수입니다(비우면 렌더가 실패).
- 위키·MCP 주소(`evalRunner.wikiUrl`, `evalRunner.mcpUrl`)는 비우면 클러스터 안의 서비스로 연결됩니다.
- 실행 폴더는 기본 `emptyDir`(파드가 바뀌면 사라짐). 그래서 파드가 다시 뜨면 덜 풀린 실행은 이어 돌리지 못해 `중단됨`이 되고,
  그 조합은 처음부터 다시 돕니다. 이어 돌리게 하려면 `evalRunner.persistence.enabled=true`.
- 종료 유예는 15분입니다(풀던 쌍을 마무리). 업그레이드는 `Recreate`로 기존 파드를 내린 뒤 새로 띄웁니다.

**docker-compose로 켜기** (프로필 `eval`, 기본으로는 뜨지 않음)
```bash
# 비밀 폴더를 만들고 전체 관리자의 읽기 전용 토큰(wiki-token)과, 있으면 LLM 키(llm-key)를 넣는다.
# 파일 이름은 Helm Secret의 키 이름과 같다.
# 컨테이너는 node 사용자(uid 1000)로 돌므로 그 사용자가 읽을 수 있어야 한다.
mkdir -p .eval-secrets
cp ./wiki-token .eval-secrets/wiki-token
cp ./llm-key .eval-secrets/llm-key   # LLM 키가 있을 때만
# LLM 키를 넣었으면 .env.prod에 한 줄 더한다(비워 두면 키 없이 돈다):
#   EVAL_LLM_KEY_FILE=/secrets/llm-key
EVAL_LLM_BASE_URL=http://llm.internal:4000 \
  docker compose --env-file .env.prod -f docker-compose.prod.yml --profile eval up -d --build eval-runner
```
폴더 `.eval-secrets`는 컨테이너의 `/secrets`에 읽기 전용으로 붙고, git과 이미지 빌드에서 제외됩니다.
저장소 밖에 두려면 `.env.prod`에 `EVAL_SECRETS_DIR=/경로/eval-secrets`를 적습니다.
실행 폴더는 이름 붙은 볼륨 `eval-runs`에 남습니다. 여러 개로 늘리지 마세요(`--scale` 금지).

## 백업과 복구

위키의 내용은 두 곳에 있습니다. **둘 다** 백업해야 합니다.

| 곳 | 들어 있는 것 |
|---|---|
| PostgreSQL | 문서, 모든 이력, LLM Wiki, 권한, 댓글, 첨부파일 목록 |
| 첨부 저장소(PVC 또는 S3) | 첨부파일의 내용 |

- **DB를 먼저, 첨부를 나중에** 백업합니다. 순서가 반대면 그 사이에 올린 파일이 DB에는 있는데 백업에는 없습니다.
- 백업 파일은 클러스터와 다른 곳에 둡니다. 비공개 문서도 들어 있으니 접근을 제한합니다.
- 매일 백업하고, **업그레이드하기 전에도** 한 번 합니다(마이그레이션은 되돌리는 기능이 없습니다).
- 사용자는 Keycloak의 사용자 ID(`sub`)로 구분합니다. realm을 새로 만들어 ID가 바뀌면 개인에게 준 권한과 작성자가 이어지지 않으므로
  Keycloak도 따로 백업합니다.

아래 명령은 릴리스 이름 `wiki`, 네임스페이스 `wiki` 기준입니다. `pg_dump`와 `pg_restore`는 **DB 서버와 같은 주 버전(16)**을
씁니다. 17로 하면 16 서버에 복구할 때 `transaction_timeout` 오류로 멈춥니다.

### 백업 (Helm)

```bash
# Secret의 접속 주소에서 ? 뒤를 뗀다. pg_dump는 connection_limit 같은 Prisma 옵션을 만나면 오류로 멈춘다.
# secrets.existingSecret을 쓰면 Secret 이름을 그 값으로 바꾼다.
PGURL=$(kubectl -n wiki get secret wiki-simple-wiki -o jsonpath='{.data.DATABASE_URL}' | base64 -d | cut -d'?' -f1)

pg_dump -Fc --no-owner --no-acl -d "$PGURL" -f wiki-db.dump
kubectl -n wiki exec deploy/wiki-simple-wiki-app -c app -- tar czf - -C /data/attachments . > wiki-attachments.tgz
```

`storage.driver=s3`이면 두 번째 명령 대신 S3의 버킷 백업이나 복제 기능을 씁니다.

### 복구 (Helm)

쓰던 DB를 덮어쓰지 않고 **새 빈 DB에 복구한 뒤 위키의 접속 주소를 바꿉니다.** 잘못돼도 원래 DB로 돌아갈 수 있습니다.

```bash
# 1. 새 DB를 만든다. 소유자는 위키가 쓰는 DB 계정으로 한다(관리자 계정으로 실행).
psql "<관리자 접속 주소>" -c 'CREATE DATABASE wiki_restore OWNER <위키 DB 계정>'

# 2. DB를 복구한다. NEW_PGURL은 새 DB의 주소(? 뒤 없이)
pg_restore --no-owner --no-acl --exit-on-error -d "$NEW_PGURL" wiki-db.dump

# 3. 첨부를 복구한다(PVC를 쓸 때). 이미 있는 다른 파일은 지우지 않는다.
kubectl -n wiki exec -i deploy/wiki-simple-wiki-app -c app -- tar xzf - -C /data/attachments < wiki-attachments.tgz

# 4. 위키의 접속 주소를 새 DB로 바꾸고(? 뒤 옵션은 원래대로) 다시 띄운다.
helm upgrade wiki deploy/helm/simple-wiki -n wiki --reset-then-reuse-values \
  --set-string secrets.databaseUrl="<새 DB 주소>"
kubectl -n wiki rollout restart deploy/wiki-simple-wiki-app
```

- 차트가 만든 Secret은 `kubectl`로 직접 고치지 않습니다. 다음 `helm upgrade` 때 옛 주소로 돌아가 위키가 옛 DB에 붙습니다.
- `secrets.existingSecret`을 쓰면 `helm upgrade` 대신 그 Secret의 `DATABASE_URL`을 고치고 다시 띄웁니다.

백업보다 새 버전의 위키를 띄워도 됩니다. 파드가 뜰 때 마이그레이션이 모자란 부분을 채웁니다.

### 복구 연습

백업은 복구해 봐야 믿을 수 있습니다. 운영을 시작하기 전에 한 번, 그 뒤로는 분기마다 위의 1, 2번을 하고 두 DB의 개수를 견줍니다.
백업한 뒤에 쓴 만큼만 달라야 합니다. 확인이 끝나면 연습용 DB를 지웁니다.

```bash
for url in "$PGURL" "$NEW_PGURL"; do
  psql "$url" -Atc 'SELECT (SELECT count(*) FROM "Space"), (SELECT count(*) FROM "Page"), (SELECT count(*) FROM "PageRevision"), (SELECT count(*) FROM "Attachment")'
done
tar tzf wiki-attachments.tgz | grep -vc '/$'   # 첨부파일 수
```

### docker-compose

`.env.prod`에서 `POSTGRES_USER`나 `POSTGRES_DB`를 바꿨으면 아래의 `wiki`도 그 값으로 바꿉니다.

```bash
dc() { docker compose --env-file .env.prod -f docker-compose.prod.yml "$@"; }

# 백업
dc exec -T postgres pg_dump -U wiki -Fc --no-owner --no-acl wiki > wiki-db.dump
dc exec -T app tar czf - -C /data/attachments . > wiki-attachments.tgz

# 복구: 새 DB에 넣고, .env.prod의 POSTGRES_DB를 wiki_restore로 바꾼 뒤 다시 띄운다
dc exec -T postgres createdb -U wiki wiki_restore
dc exec -T postgres pg_restore -U wiki --no-owner --no-acl --exit-on-error -d wiki_restore < wiki-db.dump
dc exec -T app tar xzf - -C /data/attachments < wiki-attachments.tgz
dc up -d
```

## DB 커넥션 사이징 (스케일링)

수평 확장(HPA) 시 각 app/mcp 파드가 Prisma 커넥션 풀을 연다. Postgres `max_connections` 를
소진하지 않도록 두 값을 함께 잡는다.

- **replica당 상한**: `DATABASE_URL` 끝에 `?connection_limit=5` (예)를 붙인다. 코드 변경 없이
  접속 문자열로 제어된다.
- **Postgres 사이징**: `max_connections ≥ autoscaling.maxReplicas × connection_limit + 여유`.
  여유는 마이그레이션 initContainer, 관리/모니터링 커넥션 몫이다.
  예) maxReplicas 10 × connection_limit 5 = 50, 여유 포함 `max_connections=150~200`.
- 읽기 캐싱으로 대부분의 읽기가 DB에 닿지 않으므로 활성 커넥션은 위 상한보다 훨씬 낮게 유지된다.

**PgBouncer 재검토 임계치**: HPA `maxReplicas` 를 20~30 이상으로 키우거나 서버리스/엣지를
도입해 커넥션이 빠르게 생성·소멸하면, 그때 PgBouncer(transaction pooling, `pgbouncer=true`)를
도입한다. 그 전까지는 위 설정으로 충분하다.

## 3) 에어갭 빌드 (Prisma 엔진)

폐쇄망 안에서 이미지를 빌드할 때, `prisma generate` / `prisma migrate` 는 엔진 바이너리를
`binaries.prisma.sh`(CDN)에서 받으려다 실패한다(사내 미러 없음 전제). 엔진을 연결된 머신에서
미리 받아 소스와 함께 반입하면, `Dockerfile` 이 그 엔진을 `PRISMA_QUERY_ENGINE_LIBRARY` /
`PRISMA_SCHEMA_ENGINE_BINARY` 로 가리켜 오프라인에서 빌드된다.

**전제**: 폐쇄망에 베이스 이미지(`node:22-alpine`, `postgres`, `keycloak`)와 npm 패키지가
이미 있거나 함께 반입된다(이 절은 그 미러가 잡아주지 못하는 Prisma 엔진만 다룬다). 런타임
컨테이너가 `node:*-alpine`(musl)이므로 엔진 플랫폼은 `linux-musl-openssl-3.0.x` 이다.

**A. 연결된 머신에서 (Prisma 버전당 1회)**

```bash
npm install                          # @prisma/engines-version 이 있어야 함
./scripts/vendor-prisma-engines.sh   # prisma/engines/ 에 엔진 2개 생성
```

생성물:
- `prisma/engines/libquery_engine-linux-musl-openssl-3.0.x.so.node`
- `prisma/engines/schema-engine-linux-musl-openssl-3.0.x`

이 두 파일은 대용량이라 git 에 커밋하지 않는다(`.gitignore` 처리). `prisma/engines/`
디렉터리를 소스와 함께 반입 매체(USB 등)에 담는다.

**B. 폐쇄망에서**

```bash
# 소스 + prisma/engines/ 를 함께 배치한 뒤
docker build -t simple-wiki:offline .
```

`Dockerfile` 이 `npm ci --ignore-scripts`(엔진 다운로드 시도 차단) 후, vendored 엔진을
env 로 지정해 `prisma generate` 를 오프라인으로 수행한다. 런타임 `migrate deploy` 도 같은
vendored `schema-engine` 을 쓴다.

**버전 업 시**: `package.json` 의 `prisma` 버전을 바꾸면 엔진 커밋 해시가 바뀌므로 A 를
다시 수행해 새 엔진을 반입한다.

**검증(폐쇄망)**: `docker build` 가 성공하고, 컨테이너 기동 시 initContainer 의
`prisma migrate deploy` 가 통과하면 정상이다.
