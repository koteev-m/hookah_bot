# Staging: простой install/update и исторические release-контракты

## HT70 — простой STAGING: install и последующие обновления

Решение владельца от 2026-10-20: для staging без реальных клиентов обязательными
условиями больше не являются HDC/1, HDC/2, независимые Authority/CAS/custody,
external GitHub anchor, отдельные verifier/custodian keys, privileged HDC executor,
CR-1 и историческая V125→V126 cutover-цепочка. Это решение имеет приоритет над
противоречащими staging-рекомендациями ниже и в связанных исторических документах.
История HT46–HT69, исходники и evidence сохраняются. Строгие контракты production
не выполнены этим решением; будущая production-установка требует отдельного допуска.
Нельзя применять этот путь к старой БД V125, существующей CR-1 registration или
переносить сюда незавершённые операции старого окружения.

Текущий entrypoint для **нового простого staging** — `scripts/simple_staging.py`.
Исторический `deploy-staging.sh` / Controller не меняет своего назначения.
Новый entrypoint не устанавливает ОС, не вызывает SSH, не настраивает Caddy/DNS,
не восстанавливает production/MarketTap/AI Bot и не выполняет cleanup/DB restore.

Согласованная топология нового AEZA: только `hookah-bot` и `clubs-bot-stage`.
Системный Caddy: `staging.hookahtootah.club → 127.0.0.1:8080`,
`stage.nightconcierge.help → 127.0.0.1:8081`. Hookah создаёт только Compose services
`postgres`/`backend`, volume `hookah-bot_pgdata`, network `hookah-bot_default`.
PostgreSQL 17 не публикует host port; credentials/config/volumes/networks раздельные.
Общий lock `/run/lock/shared-staging-docker.lock` удерживается от проверки до
результата операции. Ожидание по умолчанию 30 секунд, `--lock-wait` допускает 0–60.
Доверенный оператор заранее создаёт обычный файл с владельцем root (UID 0),
ограниченной группой развёртывания Clubs (GID выбирает оператор) и точным режимом
`0660`. Hookah запускается от root и только открывает существующий файл: отсутствующий
файл, symlink, другой владелец/режим, несколько hard links или extended attributes
приводят к отказу. Inode, права, число ссылок и отсутствие xattr сверяются при
ожидании, после захвата lock и перед успешным выходом из операции; невозможность
проверить xattr также означает отказ. Автоматического создания, chmod, удаления
xattr или замены нет. Каталог должен исключать подмену файла участниками.
Это кооперативный `flock`, не защита от другого root или прямого доступа к Docker.
Clubs должен использовать **тот же inode/path и `flock(LOCK_EX)` на всё время операции**;
lock нельзя удалять/заменять после освобождения. Общий Coordinator не требуется.

Все Docker-команды на VPS выполняет доверенный системный оператор (Linux root).
Обычному пользователю деплоя не выдаются docker group, socket, произвольный sudo
или доступ на запись к скрипту/конфигурации. Root на общем daemon уже имеет полные
полномочия: раздельные Compose projects не являются границей привилегий root.
Код фиксирует `hookah-bot`, порт 8080 и локальный `/var/run/docker.sock`, отвергает
ambient DOCKER_/COMPOSE_ overrides; чужих Compose resources он не изменяет.

### Подготовка образа после зелёного CI

#### Два CI на изменение

В локально подготовленном `.github/workflows/ci.yml` остаются только `pull_request`
в `main` и `push` в `main`. Push обычной feature-ветки не запускает третий CI.
Этот порядок станет действующим только после отдельного merge изменения workflow;
локальная правка сама по себе не меняет GitHub Actions.

Порядок: **Codex реализует → один отдельно разрешённый commit/push → подтверждение
точного remote SHA и STOP → ChatGPT/GitHub создаёт PR отдельным действием → PR CI →
пользователь делает merge → main CI → отдельно разрешённый штатный HT70 deploy**.
Для создания PR не нужен второй запуск Codex. Имена jobs, тесты, main-only GHCR
publication и release admission сохраняются. Изменение triggers не разрешает
пропускать CI для точного release SHA или следить за CI после push из Codex.

Проверка GitHub для `HT-UNIFIED-THEME-INLINE-MEDIA-CI-01`: metadata `branches/main`
возвращает `protected: false`, required status checks выключены; rulesets с
`includes_parents=true` — пустой список. CLI protection endpoint подтверждает
`Branch not protected` (404); connector того же endpoint не имеет administration
доступа (403). Все 16 checks опубликованного CI для `b3496fe1` успешны. Это snapshot,
не изменение защиты: перед публикацией отдельно сверить актуальные правила, если
они появились. Все существующие 16 jobs workflow и их имена остаются неизменными.

Основной путь: **GitHub main → CI → GHCR → candidate.json → отдельно разрешённый
install/deploy**. Job `publish-ghcr` в `.github/workflows/ci.yml` запускается только
на `push` в `refs/heads/main` репозитория `koteev-m/hookah_bot`, после success всех
15 обязательных backend, Compose, Docker, Mini App и browser-smoke jobs. На PR,
других branches, failed/skipped/cancelled обязательных jobs публикации нет.
Существующие required checks сохраняются.

GitHub-hosted runner использует автоматически предоставленный `secrets.GITHUB_TOKEN`
через официальный `docker/login-action`; `packages: write` есть только у publishing
job, `contents: read` сохраняется. Личный PAT и дополнительные repository secrets
для публикации не нужны. Actions закреплены полными commit SHA.
Образ собирается из checkout точного `github.sha`, `backend/Dockerfile`,
для `linux/amd64`, с same-origin Mini App и OCI source/revision labels.
API origin не является build argument: auth/API/media используют origin открытой страницы.
Это сохраняет HT70 URL и main-only publication; production runtime/bot/domain/secrets требуют
отдельной подготовки и допуска. Имя: `ghcr.io/koteev-m/hookah_bot/backend:<полный-SHA>`.

После push job читает manifest из registry, сверяет его digest с output сборки,
затем читает config по immutable digest и проверяет platform/source/revision.
Только после этих проверок сохраняет artifact
`ghcr-candidate-<полный-SHA>-<run_attempt>` на 30 дней:

- `candidate.json`: ровно `{"image":"ghcr.io/koteev-m/hookah_bot/backend@sha256:…",
  "revision":"<полный-SHA>","ci_run":123}`; `ci_run` — числовой ID текущего run.
- `build-metadata.json`: те же поля, platform, source, registry manifest digest,
  media type и run attempt. Полные build records, environment и credentials
  в artifact не выгружаются.

Artifact скачивается из **Actions → нужный CI run → Artifacts** или существующим
`gh` с доступом чтения Actions. Выбирать только завершённый успешный main push-run
нужного SHA; номер попытки берётся из этого run:

```bash
gh run download "$CI_RUN_ID" --repo koteev-m/hookah_bot \
  --name "ghcr-candidate-${RELEASE_SHA}-${RUN_ATTEMPT}" --dir "$ARTIFACT_DIR"
chmod 0600 "$ARTIFACT_DIR/candidate.json" "$ARTIFACT_DIR/build-metadata.json"
python3 -B scripts/simple_staging.py verify-ci --revision "$RELEASE_SHA" --ci-run "$CI_RUN_ID"
```

`ARTIFACT_DIR` — отдельный новый каталог вне checkout. Download не сохраняет mode
0600, поэтому `chmod` обязателен перед чтением installer. Наличие artifact ещё не
означает успешное завершение всего run. Publishing job не вызывает `verify-ci` для
самого себя: run ещё выполняется. После завершения run installer по-прежнему требует
полный успешный CI, включая publishing job; ошибка upload/verification блокирует допуск.
GitHub Actions не содержит SSH/deployment credentials и ничего не развёртывает на AEZA.

`candidate.json` содержит **registry manifest digest**, а не Docker image ID. Deploy использует
только `ghcr.io/koteev-m/hookah_bot/backend@sha256:…`; tag не является selector.
Повторная сборка того же SHA может дать другой digest — это другой кандидат.
`latest` не создаётся. Независимая криптографическая provenance здесь не заявляется.

Если GHCR отказывает в доступе к уже существующему package, публикация завершается
ошибкой без candidate. Владелец отдельно проверяет связь package с репозиторием и
Actions access; PAT не используется как обход. Первый push из Actions должен
подтвердить фактические права. Новый package по
умолчанию private; доступ будущего VPS для pull — отдельное условие install, его
не обеспечивает краткоживущий publishing `GITHUB_TOKEN`.
См. [официальный контракт GHCR/GITHUB_TOKEN](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).

Ручной `scripts/build-simple-staging-image.sh` сохранён как резервный, отдельно
разрешаемый путь для доверенной build-машины с уже настроенным GHCR auth, Docker
Buildx, Python 3.9+ и `gh`. Он не является обязательным этапом:
`bash scripts/build-simple-staging-image.sh "$RELEASE_SHA" "$CI_RUN_ID" "$ARTIFACT_DIR"`.
Он требует чистый checkout точного SHA и завершённый успешный CI. Для первого
install packaged PostgreSQL manifest по-прежнему обязан содержать ровно V1–V126.

На VPS перед каждым install/deploy ещё раз читается завершённый CI run, выполняется
pull точного digest и inspect platform/source/revision. Из never-started контейнера
читается packaged JAR; проверяются V1–V126, SQL SHA-256 и Flyway checksums.
Нельзя обойти проверки флагом `ci_success=true` или ручным manifest в candidate.

Чтение CI публичного `koteev-m/hookah_bot` в `verify-ci` и install/deploy идёт напрямую
по HTTPS через GitHub REST API, без `gh`-аутентификации и без GitHub-токена на AEZA.
GitHub разрешает анонимные [Get a workflow run](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run)
и [List jobs for a workflow run](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run).
Точный SHA/run ID, репозиторий, workflow, событие `push` и полный успешный CI остаются
обязательными. Недоступность API, rate limit (HTTP 403/429), timeout или неполный ответ
останавливают проверку; после восстановления доступа/лимита нужно повторить проверку CI.
Обхода или автоматического перехода на токен нет. Это относится к чтению CI;
скачивание artifact и доступ к GHCR остаются отдельными условиями, описанными выше.

`inspect` позволяет получить проверенный manifest до изменения приложения:

```bash
umask 077
python3 -B /opt/hookah-bot/simple_staging.py inspect --directory /opt/hookah-bot \
  --candidate /opt/hookah-bot/candidate.json > /opt/hookah-bot/candidate-inspected.json
```

### Текущий строгий SSH/SCP-профиль Hookah (HT70)

Согласованный endpoint — `178.20.209.5:22`, hostname — `afraid-amber.ptr.network`.
Заранее проверенный публичный host-key pin: `ssh-ed25519`, fingerprint
`SHA256:zpgtCw+yuSj+kjxAzuBb6TYMuEarfKtsLTg0g6htgTk`.
Источник: завершённая диагностика и успешные UX03/UX04 deploy, сообщённые пользователем
в HT-VENUE-TEAM-ACCESS-UX05. Это фиксация принятого контракта, не новое подключение
или проверка сервера сегодня. Причина прежнего SSH banner timeout осталась неизвестной;
исправление sshd или снятие блокировки не установлено.

SSH и SCP используют один строгий набор параметров: exact endpoint/port, проверенный
публичный ключ в отдельном заранее подготовленном pin-файле, `ssh-ed25519` only,
`StrictHostKeyChecking=yes`, `UpdateHostKeys=no`, `VerifyHostKeyDNS=no`, `CheckHostIP=no`
(проверяется точный закреплённый alias, без автоматического добавления IP-записей) и отсутствие
других trust sources/fallback. Fingerprint сам по себе не позволяет восстановить
публичный ключ. Если проверенного key material нет, остановиться, не получать его
через `keyscan`, `accept-new` или непроверенный fallback и не обновлять trust автоматически.
Proxy и multiplexing запрещены: `ProxyCommand=none`, `ProxyJump=none`,
`ControlMaster=no`, `ControlPath=none`, `ControlPersist=no`. Клиентский config исключается
через `-F /dev/null`; `GlobalKnownHostsFile=/dev/null`, `UserKnownHostsFile` указывает
только на проверенный pin. Hookah identity/credentials и полномочия остаются отдельно
от Clubs; общий сервер и Docker lock не дают права использовать чужой client key.

Ниже `$HOOKAH_PINNED_KNOWN_HOSTS` и `$HOOKAH_IDENTITY_FILE` — уже проверенные оператором
абсолютные пути Hookah, `$SSH_TARGET` — отдельно разрешённый principal этого endpoint.
Это пример для будущего отдельно разрешённого действия, не разрешение создать/изменить
SSH config, known_hosts, ключи или подключиться:

```bash
HOOKAH_SSH_OPTIONS=(
  -F /dev/null -o HostName=178.20.209.5 -o Port=22
  -o HostKeyAlias=afraid-amber.ptr.network -o HostKeyAlgorithms=ssh-ed25519
  -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o VerifyHostKeyDNS=no -o CheckHostIP=no
  -o "UserKnownHostsFile=$HOOKAH_PINNED_KNOWN_HOSTS" -o GlobalKnownHostsFile=/dev/null
  -o ProxyCommand=none -o ProxyJump=none
  -o ControlMaster=no -o ControlPath=none -o ControlPersist=no
  -o IdentitiesOnly=yes -o "IdentityFile=$HOOKAH_IDENTITY_FILE" -o BatchMode=yes
)
```

Те же параметры обязательны для обеих команд. Shared Docker lock остаётся
`/run/lock/shared-staging-docker.lock` с контрактом выше. Исторический ControlMaster
workaround из `STAGING_DEPLOYMENT.md` к текущему HT70-профилю не применяется.

### Первый запуск на чистом AEZA

Все пути `/opt/hookah-bot` ниже — **новый предлагаемый каталог**, который оператор
создаёт этими командами; его существование на AEZA не утверждается. Сначала оператор
проверяет выбранный сервер/SSH host key, архитектуру (published image: linux/amd64),
устанавливает Docker Engine 28+, Compose v2+ и Python 3.9+ по официальной
инструкции ОС. Системный Caddy устанавливается/настраивается отдельно.
Нужно заранее обеспечить доступ Docker к приватному GHCR.
Для чтения Actions функция `verify_ci()` использует публичный GitHub HTTPS API
без GitHub-токена; установка и авторизация `gh` на сервере не требуются.
Не переносить прежние credentials или чужие volumes. Не запускать команды на старом
сервере как способ «починить» незавершённый CR-1/HDC.

```bash
# На выбранном новом VPS, доверенный root-оператор:
install -d -m 0700 /opt/hookah-bot
hostname
uname -m
docker version
docker compose version
python3 --version
```

После отдельного разрешения оператор доставляет проверенный `scripts/simple_staging.py`
и `candidate.json` по SSH/SCP в этот каталог (имя SSH target берётся из его реальной
конфигурации). Оба файла должны принадлежать root, mode 0600; каталог mode 0700.
Пример доставки с машины оператора: `$SSH_TARGET` — явно выбранный root/admin target
с заранее проверенным host key; если вход не root, установку файлов выполняет
доверенный оператор отдельно, без выдачи deploy-пользователю произвольного sudo:

```bash
scp "${HOOKAH_SSH_OPTIONS[@]}" scripts/simple_staging.py \
  "$ARTIFACT_DIR/candidate.json" "$SSH_TARGET:/opt/hookah-bot/"
ssh "${HOOKAH_SSH_OPTIONS[@]}" "$SSH_TARGET"
```

`POSTGRES_DIGEST_REF` — независимо выбранный immutable `postgres@sha256:…`
**PostgreSQL 17** для архитектуры сервера; скрипт проверяет PG_MAJOR и platform.
`EXPECTED_HOST` — ожидаемый hostname именно нового сервера, сверенный оператором.

```bash
chmod 0600 /opt/hookah-bot/simple_staging.py /opt/hookah-bot/candidate.json
python3 -B /opt/hookah-bot/simple_staging.py init-config \
  --directory /opt/hookah-bot --host "$EXPECTED_HOST" \
  --architecture amd64 --postgres-image "$POSTGRES_DIGEST_REF"
python3 -B /opt/hookah-bot/simple_staging.py install --directory /opt/hookah-bot \
  --candidate /opt/hookah-bot/candidate.json
```

`init-config` создаёт случайные DB/JWT/pepper secrets в private `config.json`,
не печатает их, не перезаписывает существующий config. Telegram token пустой,
polling выключен. `install` отказывает при уже существующих неуправляемых ресурсах
`hookah-bot`; создаёт отдельную пустую БД, backend применяет реальный Flyway V1–V126.
Проверяются `/health`, `/db/health` (DB readiness; отдельного `/ready` в backend нет),
`/version`, защищённый `/api/guest/catalog` (401 без токена), HTML и assets `/miniapp/`.
Это технический smoke, не полный authenticated product/Telegram smoke.
`SUCCESS` сохраняется в `result.json` и `operation-<id>.json`; исходный кандидат,
manifest и DB binding входят в результат. `compose.json` генерируется скриптом,
содержит secrets, mode 0600; вручную его не редактируют.
Повторный `install` того же image проверяет runtime и возвращает `unchanged: true`.

### Одно штатное обновление

Скачать новый candidate из artifact завершённого успешного main CI точного SHA,
доставить новый candidate на VPS по согласованному SSH-каналу, mode 0600. Затем:

```bash
python3 -B /opt/hookah-bot/simple_staging.py deploy --directory /opt/hookah-bot \
  --candidate /opt/hookah-bot/candidate.json
```

Для неизменного SQL manifest выполняется только
`compose up -d --no-build --pull never --no-deps --force-recreate backend`.
PostgreSQL не перезапускается/не пересоздаётся. Проверяется прежний container ID,
volume, network ID, PostgreSQL system identifier и конфигурация. Никаких `down -v`,
`prune`, общего cleanup или операций с 8081/Caddy нет.

Forward migration допускается только append-only с неизменными старыми SQL bytes и
checksums. Оператор/reviewer обязан проверить совместимость SQL и приложения;
скрипт не выдаёт наличие `ADD` за доказательство безопасности произвольного SQL.
Для `--compatibility-review /opt/hookah-bot/compatibility.json` (mode 0600) нужны:
`from_manifest` = digest manifest текущего result, `to_manifest` = digest manifest
из `inspect`, `backward_compatible: true`, `reason` = содержательное объяснение.
Digest вычисляется функцией `digest()` из доставленного `simple_staging.py`:
SHA-256 JSON с `sort_keys=True, separators=(',', ':')`. Проверить пару можно так:

```bash
cd /opt/hookah-bot
python3 -B - <<'PY'
import json
from simple_staging import digest
for filename, key in [('result.json', 'target'), ('candidate-inspected.json', None)]:
    value = json.load(open(filename))
    print(filename, digest((value[key] if key else value)['manifest']))
PY
python3 -B /opt/hookah-bot/simple_staging.py deploy --directory /opt/hookah-bot \
  --candidate /opt/hookah-bot/candidate.json \
  --compatibility-review /opt/hookah-bot/compatibility.json
```

Перед новой схемой останавливается **только Hookah backend**, создаётся `pg_dump -Fc`,
проверяется `pg_restore --list`, сохраняются SHA-256 и metadata, затем запускается
candidate. Ошибка backup блокирует миграцию. Автоматического DB rollback нет.
Backup и result следует скопировать в защищённое хранилище вне VPS по принятой
политике; локальный dump не защищает от потери сервера. PostgreSQL major upgrades
и изменение DB credentials/binding не входят в обычный app update.

### UX08 Staff Photos: optional R2 runtime в HT70

Старые `config.json` без `STAFF_PHOTOS_*` остаются валидными: R2 выключен backend
по умолчанию, executor не добавляет поля и не меняет прежние runtime/Compose hashes.
Допустимы отдельный `STAFF_PHOTOS_R2_ENABLED="false"` и необязательный
`STAFF_PHOTOS_MAX_INPUT_BYTES` — десятичная строка от 1024 до 5242880 включительно.
Неизвестные runtime keys запрещены. Лимит можно уменьшить, но не поднять выше 5 MiB.

Для `STAFF_PHOTOS_R2_ENABLED="true"` нужны все шесть connection keys:

| Runtime key | Проверяемое значение |
| --- | --- |
| `STAFF_PHOTOS_R2_ENDPOINT` | `https://<32 lowercase hex account id>.r2.cloudflarestorage.com` для `default` либо `https://<account>.eu.r2.cloudflarestorage.com` для `eu`; без path, trailing slash, port, userinfo, query и fragment |
| `STAFF_PHOTOS_R2_BUCKET` | Только `hookah-tootah-media-staging-eu` |
| `STAFF_PHOTOS_R2_REGION` | Только `auto` |
| `STAFF_PHOTOS_R2_JURISDICTION` | Явно проверенный оператором `default` или `eu`; имя bucket не является доказательством |
| `STAFF_PHOTOS_R2_ACCESS_KEY` | 16–128 символов `A–Z a–z 0–9 _ -` |
| `STAFF_PHOTOS_R2_SECRET_KEY` | 32–256 символов `A–Z a–z 0–9 / + = _ -` |

Если присутствует хотя бы один connection key, обязательны полный набор и явный
`ENABLED`, даже при `false`. Полный блок можно оставить с `false` или удалить весь
R2-блок для отключения; частичные/некорректные значения отвергаются до deployment.
Формат credentials не доказывает их действительность или bucket-only permissions.
Строки с `$`, CR/LF и недопустимыми символами не интерполируются и не принимаются.

После отдельного разрешения оператор доставляет проверенный release tool и меняет
только `runtime` в root-owned private `config.json` (0600, каталог 0700), используя
согласованный server-only secret channel. Реальные credentials не передаются в
Git, candidate, compatibility review, CI, чат, диагностический вывод или браузер.
Новый tool совместим с прежним установленным HT70 состоянием; сохраняются
`result.json`, история операций, DB binding и доверенные hashes. Старый tool,
не допускающий R2 keys, использовать для этого перехода нельзя.

Executor переносит допустимые поля только в backend environment своего generated
`compose.json` (0600). HT70 не загружает legacy `.env`/`docker-compose.yml` для R2;
ручное редактирование generated Compose запрещено. При `--apply-config` старый
runtime извлекается по фактически сохранённым полям старого Compose, сверяется с
его `compose_hash` и прежним `runtime_hash`, затем проверяется работающий backend
и PostgreSQL binding. Новые значения не подставляются в эту проверку. Обычный
`deploy` без флага отказывает при любом runtime drift. Отсутствующие R2 keys также
не должны неожиданно появляться в environment старого backend.

Для единого выпуска UX08 с существующего **HT70 V126** оператор сначала проверяет
Cloudflare privacy/Standard/jurisdiction/endpoint, bucket-only Object Read & Write,
точный main CI/candidate, реальные manifests, compatibility review и backup с
проверенной копией вне VPS. Затем, только после разрешения на config/deploy/V127:

```bash
python3 -B /opt/hookah-bot/simple_staging.py deploy --directory /opt/hookah-bot \
  --candidate /opt/hookah-bot/candidate.json \
  --compatibility-review /opt/hookah-bot/compatibility.json --apply-config
```

Проверенный backup следует подготовить до изменения desired runtime: отдельная
команда `backup` отказывает при runtime drift. Сам forward deploy после остановки
backend создаёт ещё один проверенный dump перед миграцией. Он не ждёт off-VPS copy
этого нового dump: заранее согласуйте RPO внешней копии; если нужен именно последний
остановленный снимок вне VPS до миграции, требуется отдельное reviewed решение.

V126 bootstrap, append-only V127 review, backup, UNKNOWN/APPLYING и rollback guards
не ослаблены. После V127 rollback к V126 image/schema запрещён; recovery — отдельно
reviewed совместимый forward fix. Технический SUCCESS не доказывает работу R2:
нужен отдельно разрешённый real R2/iPhone smoke upload/consent/publish/revoke/delete,
сохранность после restart и подтверждённый cleanup по
[media acceptance](MEDIA_STORAGE_UPLOAD.md#separate-staging-configuration-and-acceptance-checklist).

### Отдельный зашифрованный backup HT70

Утверждённый профиль использует отдельный защищённый каталог HT70 на
внешнем диске TOSHIBA EXT. Перед записью сверяются точка монтирования
и UUID с приватным операторским профилем, шифрование тома, доступность
и назначение каталога.

Создайте дамп и квитанцию штатным контроллером HT70. На VPS упакуйте дамп
и чувствительный манифест, включая исходный SQL-манифест, DB binding и
контрольную сумму дампа, и зашифруйте их `age` отдельным получателем HT70.
Закрытая identity находится в Связке ключей владельца. На VPS передаётся
только публичный получатель. Передача с VPS выполняется по закреплённому
SSH/SCP-профилю Hookah после завершения шифрования. Сверьте размер и SHA-256
шифротекста на VPS и диске до публикации внешней копии.

Для проверки восстановите архив в изолированной PostgreSQL 17 и сверяйте
шифротекст, внутреннюю сумму, SQL-манифест и DB binding с исходным HT70.
Расшифровку направляйте в `pg_restore` потоком. Изолированная БД размещается
на одноразовом зашифрованном образе, PostgreSQL слушает только частный Unix
socket. После проверки остановите её и удалите только созданный образ.
Репетиция на синтетических данных подтверждает совместимость миграции.
Восстановление внешней копии проверяет читаемость фактического архива.

Резервирование применяется перед миграциями и по отдельному разрешению
владельца. Автоматического расписания нет. Production использует свои ключи,
каталоги, журналы и допуск. При непроверенном UUID, недоступном хранилище,
неподтверждённом архиве или отказе средств безопасности остановитесь до
переключения writer. Cold backup штатного forward deploy также сохраните
зашифрованным на внешнем диске.

### Статус, логи, backup и восстановление

```bash
python3 -B /opt/hookah-bot/simple_staging.py status --directory /opt/hookah-bot
python3 -B /opt/hookah-bot/simple_staging.py backup --directory /opt/hookah-bot
# Только чтение логов своих сервисов; вывод может содержать операционные данные.
docker compose -p hookah-bot --project-directory /opt/hookah-bot \
  --env-file /dev/null -f /opt/hookah-bot/compose.json logs --tail 100 backend postgres
```

`APPLYING` после прерывания или `UNKNOWN` после ошибки не разрешают следующий deploy.
Не удалять `result.json`, lock, volume и историю, не повторять install для обхода.
`status` показывает записанный intent и наблюдаемые контейнеры; не объявляет intent
фактическим успешным deployment. Сначала проверить status/логи/свободное место.
Если candidate сам завершил запуск после потери ответа, следующая команда только
проверяет точные image/config/DB/history/HTTP и подтверждает текущий результат:

```bash
python3 -B /opt/hookah-bot/simple_staging.py reconcile --directory /opt/hookah-bot
```

При неработающем новом приложении и **том же полном SQL manifest и runtime config**:

```bash
python3 -B /opt/hookah-bot/simple_staging.py rollback --directory /opt/hookah-bot
```

Rollback заново проверяет CI/digest предыдущего image и точную DB history, меняет
только backend и повторяет smoke. При любом schema/config drift он отказывает;
после forward migration нужен совместимый forward fix с отдельным решением, а не
schema downgrade. Неизвестная/частично созданная DB без сохранённого binding,
ошибка Flyway, отсутствующая БД или невозможность доказать history требуют ручной
диагностики оператора; автоматического reinstall/reset нет. Recovery не закрывается
одним успешным освобождением lock. Восстановление данных из dump — отдельная
опасная операция с согласованной потерей записей, проверкой restore в изолированной
БД и разрешением владельца; entrypoint не содержит destructive restore-команды.

### Доставка статики Mini App

Штатная production-сборка Mini App упаковывает исходные версионные JS/CSS,
варианты gzip/Brotli и внутреннюю опись в тот же каталог `dist`. Dockerfile
копирует каталог целиком. Backend выбирает представление по `Accept-Encoding`,
отдаёт тип исходного файла и добавляет `Vary: Accept-Encoding` к действующим
заголовкам. Дополнительные настройки reverse proxy и runtime для этого не нужны.

Только JS/CSS из описи сборки с доступными сжатыми вариантами получают
`public, max-age=31536000, immutable`. HTML, включая fallback поддерживаемых
маршрутов, отдаётся с `no-cache` и проверяется при навигации. Отсутствующий
ресурс под `/miniapp/assets/` получает `404` с `no-store`. Заголовки
авторизации, API и персональных ответов остаются в их маршрутах.

Техническая проверка после обычной выкладки и допустимого отката: получить
`/miniapp/` полным GET, сверить имена ресурсов с HTML, проверить gzip и Brotli
реальным GET каждого стартового файла. Распакованное содержимое должно совпасть
с вариантом identity. HEAD и условный запрос проверяют длины, тип и валидатор
выбранного представления. Повторное открытие в том же браузере должно запросить
актуальный HTML и переиспользовать уже полученные ресурсы с тем же именем.
Проверить прямой вход и QR в Telegram. Прошлый образ не хранится в новом
контейнере. Уже открытая вкладка может продолжить работу с загруженными модулями.
Если ей потребуется старый, ранее не загруженный файл, он может вернуть `404`.
Закрытие и повторное открытие подхватит актуальный HTML и его комплект файлов.

### HTTPS и Telegram после smoke

После локального технического и нужного product smoke оператор отдельно подключает
Caddy/DNS только для `staging.hookahtootah.club → 127.0.0.1:8080`; проверяет HTTPS
health/DB health/Mini App в браузере. Hookah script не редактирует общий Caddy и не
затрагивает маршрут Clubs на 8081. При согласованном включении Telegram оператор
редактирует **только** `runtime` в private `config.json`: реальные bot token/username,
owner Telegram ID, `TELEGRAM_BOT_ENABLED="true"`. Затем тем же проверенным candidate:

```bash
python3 -B /opt/hookah-bot/simple_staging.py deploy --directory /opt/hookah-bot \
  --candidate /opt/hookah-bot/candidate.json --apply-config
```

Флаг явно разрешает замену runtime config; DB/host binding изменить им нельзя.
PRODUCT/RBAC остаются серверными проверками, maintenance OFF, static lists пустые.
До включения polling оператор исключает другой активный poller того же бота.
После включения нужен реальный Telegram/Mini App и соответствующий изменению smoke
по QA strategy. `SUCCESS` технической установки не объявляет production readiness.

Для выдачи коротких ссылок на корневом домене через этот же экземпляр HT70
действует отдельный [чеклист подключения домена](VENUE_PUBLIC_LINK_ORIGIN_CHECKLIST.md).

Для прямых Telegram-ссылок допускается необязательный runtime-параметр
`TELEGRAM_MAIN_MINI_APP_CONFIGURED` со строковым значением `"true"` или `"false"`.
Отсутствующий ключ не добавляется автоматически: старые config/state/runtime hashes
сохраняют совместимость. Включение, отключение и удаление ключа требуют обычного
`deploy --apply-config`; проверка фактического предыдущего runtime остаётся обязательной.
Только после ручного подтверждения Main Mini App существующего бота в BotFather и
iPhone smoke можно поставить `"true"`. Menu Button не подтверждает эту настройку.
Проверка «Микс» от 04.11.2026 относилась к прежнему боту. Для текущего staging
сверьте `@h_t_stage_bot`, URL Main Mini App и привязку staging-БД по
[инструкции активации](VENUE_PUBLIC_LINK_ORIGIN_CHECKLIST.md#direct-main-mini-app-links-for-telegram).
После активации единственная кнопка копирует прямую ссылку выбранного заведения,
когда для него открыт гостевой доступ.
При отсутствии/false API не выдаёт прямую `startapp`-ссылку как доступную, а HTTPS
и `/start` fallback сохраняются. BotFather URL, APP_ENV, CORS, QR, origin/format ссылок,
PostgreSQL и другие runtime-параметры этим флагом не изменяются. Порядок ручной
проверки — в разделе «Direct Main Mini App links for Telegram» того же чеклиста.

---

## Исторические V125 / CR-1 / HDC процедуры

Следующие разделы сохранены как история и контракты прежних targets. Их требования
не блокируют новый простой staging HT70 и не предоставляют ему автоматический
production-допуск.


**Текущий статус (2026-10-14): ordinary V125 controller установлен и работает.**
Первоначальные `initialize/status` дали `ACCEPTED`; QR-релиз source
`1a2011ed27b0ea13d24bc6c88e48a0c7e9dcb5ff` с image
`sha256:888e4d41e9a713873328aed4f542569a5089ce968c8f29aa481377a7c0b29c23`
завершился `SUCCESS / ACCEPTED`. Ручной Mix QR smoke — 7/7 PASS; Alpha Hookah и
прямой доступ к чужому заведению вручную не проверены. Последняя подтверждённая
staging schema — V125 (`V126=0`, `failed=0`). [Разовый переход](STAGING_PROTOCOL_TRANSITION.md)
сохранён как история. Единственный ordinary entrypoint — `scripts/deploy-staging.sh`;
`deploy-staging-controlmaster.sh` только передаёт ему аргументы. Controller не
является механизмом V126 migration и не разрешает V126 cutover.

Локальное изменение `HT-V126-ONE-VPS-SAFE-IMPLEMENT-01` сохраняет V125-контракт.
Любая запись `.v126-target-operations` (включая partial/UNKNOWN, файл или symlink)
блокирует controller под существующим `deployment.lock`; её нельзя удалять для
возобновления ordinary release. Genesis перед созданием registry удерживает тот же
существующий ordinary lock. Неполный/неизвестный ordinary result не становится
завершённым после освобождения lock. Применение обновлённых исполнителей на VPS
не выполнено и требует отдельного разрешения; старый установленный код этим diff
не изменён.

`postgresql_head=126`, даже вместе с `handoff_approved_and_applied=true`, не разрешает
новые V126 ordinary images: `V126_ORDINARY_AUTHORITY_TRANSFER_REQUIRED`.
Существующий `v126-ordinary-deploy.py` умеет только повторное развёртывание уже
принятого image после полного terminal/applied-handoff/transfer chain. Передача
полномочий от этого контракта новому image-selection controller остаётся
`DECISION_REQUIRED`; подробности — [operational handoff](V126_OPERATIONAL_HANDOFF.md#current-ordinary-controller-boundary).
Обычный релиз не применяет 125→126 и не разрешает rollback V125 поверх V126.

## Подготовка образа и approval

Для новой чистой установки V126 утверждён [CR-1](CLEAN_REINSTALL_CONTRACT.md).
HT33 реализует typed initial acceptance и subsequent releases в локальном API
существующего `Controller`: неизменный manifest либо reviewed compatible forward,
exact CI/image/tool/DDL/history, recovery prerequisites, один lock и независимый
CAS intent/result. FAILED/UNKNOWN блокируют replay, rollback после изменения schema
по умолчанию запрещён. Полные правила, tests и remaining adapter/enrollment decision
находятся в CR-1, а не в дополнительном runbook.
HT34 подключает disposable Docker installer и подписанный local evidence adapter к
тому же CLI (команды и trust matrix — в CR-1). Live worker остаётся V125-only;
production enrollment/provider/custody adapters закрыты: BLOCKED_EXTERNAL_ENROLLMENT.
Примеры V125 ниже не применимы к CR-1 target и не разрешают фиктивный handoff.

Бот, backend и Mini App обновляются одним immutable image. Для V125 весь PostgreSQL
migration manifest должен совпадать с принятым; schema head = 125, V126/failed = 0.
Изменение схемы или migration bytes требует отдельного migration-процесса по
[runbook](DEPLOYMENT_RUNBOOK.md). Текущий main содержит V126 и автоматически не подходит.

1. Завершённый зелёный GitHub CI для точного release SHA; проверки области изменения
   по [QA strategy](TESTING_QA_SMOKE_STRATEGY.md). CI не отслеживается controller.
2. Построить образ **вне VPS** существующим Hookah image build/save tooling.
   Независимо проверить artifact bytes, фактический migration manifest, image ID,
   source/revision и linux/amd64. OCI labels и JSON flags сами по себе этого не доказывают.
   Отдельно разрешённая доставка загружает проверенный образ в daemon; controller не
   выполняет build, pull или load и не удаляет предыдущий образ.
3. Владелец разрешает конкретный candidate ID/SHA и staging target. Действующая
   backup policy должна обеспечивать успешный backup допустимого возраста, принятый
   RPO и периодическую проверку восстановления. Полный restore rehearsal нужен для
   первого подключения и конкретного риска, а не каждого изменения Mini App.

Подготовить JSON record проверенного образа, без секретов (значения ниже — placeholders):

```json
{
  "id": "sha256:<64 hex image ID>", "revision": "<40 hex release SHA>",
  "source": "https://github.com/koteev-m/hookah_bot", "platform": "linux/amd64",
  "ci_sha": "<тот же SHA>", "ci_status": "success", "approved": true,
  "available": true, "postgresql_head": 125,
  "migration_fingerprint": "<64 hex принятого migration manifest>"
}
```

Record фиксирует проверку оператора, а не заменяет её. Controller сверяет доступный
image ID/platform/OCI labels и сохраняет record вместе с точным предыдущим образом.

## Первый и последующие релизы после подключения

`<target>` — явно выбранный SSH alias с проверенным host key и root worker,
совпадающий с единственной серверной регистрацией. Нет default host, произвольного
server path или fixture в качестве live authority. Python 3.9+, Docker CLI/Engine 28+
(inspect по immutable ID с проверкой OS/architecture), Compose v2, curl и PostgreSQL psql проверяются при переходе.
Ни одну команду этого раздела сейчас на VPS выполнять нельзя.

```bash
# Узнать accepted/current image и состояние. Подставить accepted ID в следующую команду.
bash scripts/deploy-staging.sh status --target <target>
bash scripts/deploy-staging.sh deploy --target <target> --candidate candidate.json \
  --expected-current sha256:<accepted image ID> --owner-approved
# SUCCESS / READY_FOR_SMOKE: выполнить ручной smoke Telegram, Mini App и изменённой области.
bash scripts/deploy-staging.sh accept --target <target> --smoke-passed
```

Один серверный `flock` закрывает параллельные операции всех клиентов. Под lock
проверяются Compose project/physical directory/file, staging policy, единственный
backend, credentials и единственный PostgreSQL DNS endpoint, system ID/DB/user,
V125, production/PostgreSQL/общие container identities. Drift блокирует операцию.
Завершённый restart защищённых сервисов при неизменной структурной идентичности не
требует нового baseline: время запуска, счётчик рестартов, runtime endpoint ID и MAC
без достоверного desired value не входят в fingerprint. Остановка, pause/restarting,
изменение container/image/config,
mounts, сетевой привязки или DB binding по-прежнему блокируют операцию.
Порядок `Mounts` с независимыми абсолютными destinations не влияет на fingerprint:
записи сортируются по полному JSON, сохраняя все поля и повторы. Для совпадающих,
вложенных или неопределённых destinations порядок сохраняется и его изменение
остаётся drift. Исходный Docker inspect не изменяется. Upgrade/recreate
требуют отдельной проверки и решения владельца о новом baseline; автоматического
rebaseline/reset нет. `status` проверяет свежий snapshot для определённого состояния;
при UNKNOWN он показывает только intended image, не выдаёт его за фактический.
Сетевой fingerprint сохраняет состав сетей, NetworkID, адреса, aliases/DNSNames,
IPAMConfig и driver options. MAC не классифицируется по наблюдаемому адресу: Docker
может показывать в endpoint как динамический, так и явно заданный MAC. Явный MAC
проверяется по закреплённой staging Compose configuration для конкретного network
attachment или service с единственной сетью; legacy Config.MacAddress при единственной
сети сохраняет MAC в fingerprint. Для production/shared без достоверного desired MAC
его проверка не обещается; неоднозначный service-level MAC при нескольких сетях также
не подтверждается. Container/config/network identity и отдельные проверки фактического
backend → staging PostgreSQL binding остаются обязательными. Статический MAC не требуется.

Controller атомарно сохраняет **только `BACKEND_IMAGE` и `APP_VERSION` в staging `.env`**
(mode 0600), проверяет неизменность остальной effective Compose configuration и
выполняет только `up -d --no-build --pull never --no-deps --force-recreate --scale backend=1 backend`.
Остальные `.env` bytes сохраняются; multiline quoted values требуют предварительного
совместимого оформления в отдельно разрешённом переходе. PostgreSQL/production/общие
сервисы не запускаются и не пересоздаются. Обычный следующий Compose invocation без
shell image overrides и restart сохраняют выбранный image. Ручные изменения image
или запуск legacy Compose writers запрещены; controller обнаруживает их расхождение.

Docker/configuration replacement имеет общий лимит 120 секунд. Readiness — ещё
120 секунд на локальные и публичные `/health`, `/db/health`, GET `/miniapp/` и локальный
`/version`; финальный poststate — до 5 секунд. Raw `.env`, inspect Env, HTTP bodies
и command stderr не выводятся. `SUCCESS / READY_FOR_SMOKE` ещё требует ручного smoke;
`SUCCESS / ACCEPTED` завершает релиз. Следующий deploy использует новый accepted ID:
A → B → C, без перепривязки target или изменения baseline.

## FAILED, UNKNOWN и rollback

- `FAILED` до mutation означает отказ в проверках. Readiness failure с точным
  подтверждённым poststate оставляет `READINESS_FAILED`: владелец выбирает диагностику
  или явный rollback. Повторный deploy до завершения текущей операции запрещён.
- `UNKNOWN` означает незавершённый `APPLYING`, timeout/неуспех/interruption Docker,
  потерю poststate либо SSH result. **Никаких автоматических retry или rollback.**
  Сервер сохраняет текущий intent и безопасную диагностику. При потере SSH result
  оператор сначала получает `status` и подтверждает фактическое состояние; worker
  мог завершиться после обрыва. Серверные `UNKNOWN`/`APPLYING` остаются закрытыми
  для всех mutations; отдельное решение оператора необходимо для reconciliation.
- Rollback разрешён только из известного состояния на сохранённый доступный
  проверенный предыдущий image; после него снова health и ручной smoke:

```bash
bash scripts/deploy-staging.sh rollback --target <target> --owner-approved
bash scripts/deploy-staging.sh accept --target <target> --smoke-passed
```

Rollback также сохраняет image/revision в `.env`. Он не откатывает данные, поэтому
записи candidate должны быть совместимы с предыдущим приложением. DB restore —
отдельное решение с границей потери данных. Один `.staging-release/state.json` и
`deployment.lock` хранят текущую операцию; исторические run724/f782 не изменяются.

## Локальная проверка без VPS

```bash
python3 -B -m unittest discover -s scripts -p test_staging_release.py -v
# Только одноразовые локальные hts02 Compose проекты/volumes/images; нужен Docker.
HT_STAGING_DOCKER_FIXTURE=1 python3 -B -m unittest discover -s scripts \
  -p test_staging_release_docker.py -v
```

Docker fixture проверяет настоящий subprocess → Docker/Compose → PostgreSQL/HTTP/TLS
путь, сохранение выбора при свежем Compose invocation, readiness failure, rollback
и потерю результата реальной Docker-операции. Он не проверяет VPS, SSH transport,
приложение или реальный CI provenance; artifact records и HTTP приложение синтетические.
На macOS можно явно задать `HT_STAGING_FIXTURE_DOCKER_SOCKET=unix:///…/docker.sock`.
Offline `plan`/`simulate --fixture … --state-dir …` остаются доступны с вымышленными
observations; `SIMULATED_ACCEPTED` не является operational evidence.

### Venue information media: optional reuse of staging R2 (HT-VENUE-CARD-R2-DIRECT-UPLOAD-01)

#### Оформление заведения V150

Контроллер HT70 допускает аддитивную V150 после проверки точного артефакта и
совпадения манифеста V1–V149. Для V149 → V150 требуется review с хешами обоих
манифестов, подтверждённой обратной совместимостью до остановки writer и
обоснованием. Backend останавливается перед штатной копией. PostgreSQL сохраняет
binding, после старта проверяется точный Flyway V150. Откат на образ V149 после
применения V150 запрещён.

Оформление по умолчанию выключено. Для включения требуется отдельно разрешённое
`deploy --apply-config`, `VENUE_BRANDING_ENABLED=true`, включённый частный
`VENUE_INFO_MEDIA_R2_ENABLED` и существующая допущенная конфигурация staging R2.
Проверьте прохождение тела до 13 985 112 байт через фактический ingress и выдачу
413 сверх лимита. После выпуска проверьте сохранение, Guest Preview и гостевую
карточку на одноразовом заведении. Проверьте копию по [контракту V150](VENUE_BRANDING_MEDIA_V150.md).

#### Действующая конфигурация медиа информационных разделов

Local direct information-media implementation adds optional `VENUE_INFO_MEDIA_R2_ENABLED`
(`true`/`false`, absent means disabled). It reuses the complete validated existing
`STAFF_PHOTOS_R2_*` connection block and staging bucket, with separate `venue-info/` keys;
`STAFF_PHOTOS_R2_ENABLED` must be explicit when a connection block is supplied and may remain
false. Existing configs remain byte-for-byte unchanged; do not inject a default into old runtime.
Observe the new flag exactly like the other optional R2 runtime fields; drift fails closed.

Enabling/configuration delivery still requires separately authorized `deploy --apply-config`;
this local task does not configure the VPS, credentials, bucket or Caddy. Confirm existing keys
already cover PUT/GET/HEAD/DELETE in `venue-info/`; expanded permissions require a new decision.
Backend independently disables this slice for production or incomplete/unapproved connections.

PostgreSQL V128 appends information-media metadata and the durable cleanup journal to V127;
H2 counterpart V129. Historical migration contents/checksums are unchanged. A later release
requires exact V127→V128 manifest compatibility review and existing backup/admission checks.
No old-schema rollback; once R2 rows exist, rollback needs a media-aware compatible binary.
Fresh install remains under the existing exact-V126 contract, followed by admitted migration;
this addition does not relax release evidence, drift, PRODUCT, database or transport guards.
Production admission, backup/restore and actual R2/device/deletion acceptance remain open.


### PDF worker: exact opt-in HT70 topology (HT-VENUE-PDF-ISOLATED-WORKER-01)

`VENUE_INFO_PDF_WORKER_ENABLED` is optional boolean text, absent/false disables new PDF admission.
Absence preserves the historical two-service document and hashes exactly; no default is inserted
into existing runtime. JPEG/PNG and existing Telegram/R2 delivery keep their existing contracts.
True allows exactly one additional service `pdf-worker` and one `pdf_ipc` local tmpfs volume,
not arbitrary services/mounts/networks. See `MEDIA_STORAGE_UPLOAD.md` for protocol and numeric limits.
The worker runs the **same immutable image ID** as backend, with packaged `HTPDF1` capability
marker and exact image-default environment hash; the entrypoint clears environment before Java.
It receives no runtime secrets, networks, ports or Docker access. Backend's only admitted new mount
is that exact project-owned volume at `/run/hookah-pdf` read-only; worker's mount is read-write.
Both Docker representations (named-volume Binds or structured Mounts) are checked exactly; foreign
volumes, path/mode/subpath changes, extra mounts, secrets or missing/drifted limits refuse observation.

Future separately authorized admission must:

1. Admit the compatible controller and exact CI-green immutable image with worker capability and
   mandatory isolated Docker proof; verify real Linux cgroup v2, default seccomp and UID 10001.
2. Verify historical managed state, unchanged Compose/runtime hashes and PostgreSQL binding under
   the existing shared Docker lock. Confirm no pre-existing project `pdf_ipc` resource or foreign
   container, and review the 384 MiB memory / one CPU / 64 PIDs host capacity alongside other apps.
3. Review V127→V128 compatibility and backup/restore exactly as before if the release includes that
   migration. Worker topology adds no schema migration and never restarts/recreates PostgreSQL.
   Existing pre-migration backend quiescence, backup, no schema downgrade and DB binding remain.
4. Explicitly set the flag and use `deploy --apply-config`. Ordinary implicit deploy refuses the
   runtime/topology change. After durable intent, worker is recreated and health-checked before
   backend; readiness and exact observation must pass before SUCCESS. Failure leaves UNKNOWN,
   blocks blind replay and requires the existing reconcile/manual diagnosis process.
5. Independently verify worker limits, unavailable-PDF/working-image behavior, no orphan parser,
   network/credential isolation, Guest/Preview/Bot and real-device acceptance. Check existing R2
   `venue-info/` permission admission separately; worker has no R2 connection.

Historical two-service state stays observable with its old config. Once enabled, topology removal
is refused pending reviewed decommission; automatic rollback to a non-worker image/config is not
admitted. Same-schema rollback still requires unchanged runtime and a worker-capable matching image.
Existing PostgreSQL, network/port, immutable image, CI/PRODUCT, backup, shared lock and neighbor
scope checks are retained. No ClubsBot config/container is selected by this extension.

Local proof: 65 historical HT70 contracts plus six PDF contracts; disposable real Compose transition
from synthetic current-schema historical state to exactly three services retained PG container,
system ID, configuration, volume/network binding and sentinel row. Implicit transition and CPU drift
were refused. This is not initial V126 enrollment, live CI/provenance, Linux host/SSH admission or a
server deploy. No local task output authorizes staging configuration or deployment.

### PDF worker: persistent zero swap (HT-PDF-WORKER-DURABLE-SWAP-FIX-01)

With runc 1.5.2 / opencontainers/cgroups 0.1.0, equal positive `mem_limit` and
`memswap_limit` set the kernel limit to zero but omit `MemorySwapMax=0` from the
systemd scope. `daemon-reload` can restore infinity
([upstream #74](https://github.com/opencontainers/cgroups/issues/74)). HT70 therefore
adds only to `pdf-worker`:

```yaml
annotations:
  org.systemd.property.MemorySwapMax: "uint64 0"
```

The value uses runc's [typed systemd annotation contract](https://github.com/opencontainers/runc/blob/v1.5.2/docs/systemd.md#auxiliary-properties).
The memory/swap totals stay 384 MiB; CPU/PIDs/UID/seccomp, image, mounts, topology,
runtime and schema stay unchanged. No global Docker configuration, parent slice,
host-wide drop-in, cgroup write or application-isolation exception is introduced.
Direct cgroup writes, `docker update` of the same limits and recreation alone do not
fix the missing systemd property. A drop-in tied to one container ID does not cover
the next container. A shared-runtime upgrade is a separate host-wide decision.

Observation requires the exact declared annotation map, reads the actual worker's
`memory.swap.max` with a bounded, shell-free `docker exec ... /bin/cat`, and checks
`MemorySwapMax=0` for annotated workers on systemd. A cached Docker `healthy` state
cannot conceal a nonzero kernel limit. Missing/unreadable scope data fails closed.
Historical managed Compose without annotations remains observable **only while its
existing health/isolation checks and actual zero swap pass**. Its stored Compose and
runtime hashes are not rewritten by observation. A subsequent ordinary same-runtime
deploy generates the annotation and records the new Compose hash through the existing
durable-intent protocol. No new runtime key or `--apply-config` exception is needed.

Verification boundary (2026-11-04, **HT-PDF-WORKER-SYSTEMD-PROOF-01**): an empty,
temporary Lima 2.2.1 VZ VM passed the real Compose → Docker → OCI → runc → systemd
proof with **Docker 29.9.2, Compose 2.40.3, runc 1.5.2 (29dd3dc2), containerd 2.4.2**,
cgroup v2/systemd driver and Ubuntu systemd **255.4-1ubuntu8.17**. Both kernel
`memory.swap.max` and scope `MemorySwapMax` stayed **0** at creation, after
`daemon-reload`, after worker recreation and after another reload. Each snapshot
passed the native HT70 observer and worker health probe; memory384MiB, CPU1, PIDs64,
UID10001 and other isolation guards held. A separate canary retained its ID, OCI
spec and nonzero 32MiB swap allowance throughout.

This proves the mechanism on **ARM64 / Linux 6.8.0-142**, using a local Hookah test
image. The VPS is amd64 with a different kernel/systemd package revision; it was
not accessed or recovered by this proof. This is not live release/PDF acceptance.
Controller SHA-256: `812cb1bab038baa77c01e7d7e42bb62be26a434e4afecd2fd3ad7ff154474ae5`.
Evidence: `/private/tmp/HT-PDF-WORKER-SYSTEMD-PROOF-01/systemd-proof/{result,snapshots}.json`;
portable checks: 69 HT70 + 17 PDF contract tests passed. Preserve those artifacts
with the future PR handoff; temporary local paths are not CI artifacts. No new
full audit is required; publication and live recovery still need separate authorization.

The same isolated VM also reproduced the legacy failure: unannotated worker had
kernel0/systemd-infinity initially, then kernel-max/unhealthy after reload. One
`systemctl set-property --runtime` on that exact scope restored kernel0/systemd0,
healthy and native HT70 observation without restarting it, changing Compose or
removing IPC. Canary remained unchanged. Evidence: the task's
`bootstrap-evidence/{result,snapshots}.json`. This validates the bootstrap sequence
below in isolation; it does not make that one-ID repair durable across recreation.

Future recovery plan, after publication and separate execution authorization:

1. Pin the released controller and current admitted image/candidate; keep the image,
   runtime and migration manifest unchanged. Under the existing shared Docker lock,
   verify exact old state/config/Compose hashes, worker ID/scope, all other guards,
   PostgreSQL binding/V130, neighbor health and absence of unfinished operations.
   Preserve protected copies of controller/config/Compose/result metadata and follow
   the existing backup gates. Do not hand-edit HT70 result hashes.
2. The currently unhealthy old worker cannot pass ordinary deploy admission. A separately
   authorized bootstrap can set **only its freshly verified active scope** using
   `systemctl set-property --runtime docker-<exact-container-ID>.scope MemorySwapMax=0`.
   This updates the systemd owner of the limit without `daemon-reload`. Observe kernel
   zero, systemd zero and native healthy probes; if not confirmed, stop without retry.
   This current-ID bootstrap alone is **not** durable across recreation/reboot.
3. Run native read-only observation, then one separately authorized ordinary HT70 deploy
   of the **same admitted image**, with unchanged config and the fixed controller.
   Keep one operator process inside native `shared_lock` through bootstrap, observation
   and `Staging.apply('deploy', ...)`; do not start a second locking CLI inside that lock.
   It creates the annotated worker and records Compose/state normally. Current HT70
   also recreates backend: the authorization must explicitly include that brief restart.
   It does not recreate PostgreSQL or Clubs. If a worker-only restart is mandatory,
   stop for an explicitly designed HT70 state transition; do not emulate one by editing
   Compose/result files or bypassing health admission.
4. Confirm new worker ID, annotation in Docker/OCI, kernel/systemd zero, unchanged
   limits, successful health/IPC, exact image/runtime, PG binding/V130 and Hookah/Clubs
   smoke. Test reload/recreate durability only on the isolated VM, never by reloading
   the shared host for acceptance. FAILED/UNKNOWN stops without replay or rollback.
   Do not resume subdomain rollout as part of PDF recovery.

### Guest participation offline cutovers

HT70 refuses ordinary deployments crossing V144–V147 (guest participation),
V151 (billing), V153 (open reservations), V154–V155 (operational visits and
orders), V156 (split bills), V159–V160 (browser access) V161–V162 (accounts and browser visits), V163 (staff duty) or V164 (staff visibility).
Ordinary compatibility attestations do not
override these checks. Compatible additions outside that set keep the
exact-manifest attestation requirement. Ordinary rollback requires identical manifests.

V144 introduces participation generations. V145 adds the Bot preparation and final
checkout outcomes. V146 adds one row per accepted extension key. V147 adds each new key’s confirmed quote revision and preserves unknown historical revisions as NULL. Old HTTP or Bot
writers can bypass the invariants associated with those versions. Fence them before
any crossing, including V143 to V145, V144 to V145, V145 to V146 and V146 to V147.

1. Prepare a separately reviewed maintenance operation for the exact source and candidate
   digests, CI evidence, database binding, Flyway inventories and expected site downtime.
   Check all replicas, pollers, webhook consumers and processes with write access to this DB.
   Verify the release tool in use contains the offline migration set and fence older automation that can
   restart the previous image.
   Include the guest instruction to close and reopen the Mini App after maintenance. The
   shipped checkout screen replaces server preview errors with generic text. The backend
   returns HTTP 428 and an update instruction, and the updated client displays the guidance.
2. Fence incoming writes and Telegram deliveries, drain requests and stop all old writers.
   Verify termination and prevent their supervisors from restarting them. Under the project
   release lock use the existing verified backup procedure. Record its identity, committed
   Flyway history and recovery point. Retain the old image and backup independently.
3. Migrate once with the new backend while traffic remains closed. Verify the expected
   schema and history, health, sole writer and image digest. Use disposable guests to check
   end, rejoin, closed checkout replay, coalesced extension replay and fresh checkout. On a staging iPhone, close the old
   Mini App completely, reopen it from Telegram, verify that the served asset hash matches
   the candidate, and submit one fresh order. Verify exactly one new batch in the chosen bill.
   Record the release and smoke result before reopening traffic.
4. On failed or unknown migration, keep writes fenced. Inspect the actual history and
   application state. Before migration, the original digest may resume against a verified
   untouched database. After an offline migration, use a compatible forward fix. Disaster recovery to the
   pre-cutover point requires a separately authorized restoration into an isolated database,
   data-loss assessment and verified binding before traffic resumes. An old image must never
   write against post-cutover data. The ordinary deployment command cannot perform this
   exceptional transition. Do not bypass its guard or edit its durable state by hand.

#### HT70 maintenance для V143 → V147

Команды ниже относятся к одной паре образов Hookah staging. Контроллер сверяет исходный
`207d5f1f…` / `f82acbf1…`, целевой `581ee73b…` / `6b5e9849…`, полные
манифесты из preflight и успешный main CI 45891729670, attempt 2, включая публикацию.
Контроллер распространяется отдельно от образа. До окна опубликовать и проверить его
ревизию, сверить SHA-256 файла на сервере, сохранить исходный образ и получить отдельное
разрешение на live cutover. Старый контроллер и ранее запланированные задания деплоя
нужно вывести из обращения. Все операторы используют один shared Docker lock. Прямой
root-доступ к Docker и сторонний суперпользователь PostgreSQL остаются границей доверия.

1. Заранее подготовить защищённый `candidate.json` из точного CI artifact, место для
   свежего дампа, независимое место хранения копии и конкретного тестировщика с приватным
   Telegram-чатом. Проверить, что общий staging vhost ведёт только на 127.0.0.1:8080.
   Выбрать для приёмки отдельный свободный TCP-порт `SMOKE_PORT`, согласованный с
   настройками соседних сервисов. Контроллер запрещает общий порт staging и 18080,
   закреплённый за production. Для iPhone заранее обеспечить ограниченный
   операторский маршрут тестировщика к `127.0.0.1:$SMOKE_PORT` с сохранением staging HTTPS origin.
   Обычный staging URL через upstream 8080 во время приёмки будет недоступен. Остановить
   стороннюю автоматизацию, способную восстановить старый Compose или подключиться к БД.
   При невозможности обеспечить эти условия отложить начало окна.
2. Запустить maintenance из доверенного каталога от имени оператора. Указать Telegram ID
   тестировщика в `SMOKE_USER` и передать выбранный порт. `status` показывает ID
   операции, фазу и сохранённый порт.

   ```bash
   cd /opt/hookah-bot
   python3 -B simple_staging.py participation-cutover --directory /opt/hookah-bot \
     --candidate /opt/hookah-bot/candidate.json --smoke-user "$SMOKE_USER" --smoke-port "$SMOKE_PORT"
   python3 -B simple_staging.py status --directory /opt/hookah-bot
   ```

   Под shared lock HT70 проверяет доступность loopback-порта и TCP-публикации Docker
   до записи intent и остановки backend. `CUTOVER_SMOKE_PORT_UNAVAILABLE` означает, что
   порт нельзя использовать. Если intent ещё не записан, выбрать другой свободный порт.
   После записи intent HT70 исключает backend из управляемого Compose, отключает его
   автоматический restart, останавливает процесс и удаляет исходный контейнер. Это
   останавливает HTTP, long polling, outbox и фоновых writers. PostgreSQL остаётся
   работающим. HT70 проверяет binding, историю, отсутствие других клиентов и участников
   сети, затем делает свежий pg_dump с проверкой pg_restore --list и SHA-256.
   Команда останавливается в PREPARE на V143. Сохранить дамп и его sidecar отдельно,
   сверить SHA-256 копии с результатом команды. После проверки продолжить:

   ```bash
   python3 -B simple_staging.py participation-cutover --directory /opt/hookah-bot --operation "$OPERATION"
   ```

   В фазе START мигрирует только
   подготовленный контейнер целевого образа с restart=no. Это обычный Flyway при
   первом запуске приложения. PDF worker работает на целевом образе.
3. Дождаться фазы ACCEPTANCE. Проверить сохранность согласованных данных. В режиме V126_SMOKE
   доступ ограничен согласованным аккаунтом, общедоступный upstream остаётся закрытым.
   На iPhone полностью закрыть Telegram Mini App, открыть через контролируемый маршрут,
   проверить новую сборку, стол, корзину и счёт. Проверить выход/rejoin, повтор уже
   оформленной операции, повтор продления и свежий дозаказ с одной новой партией.
   Сохранить фактический результат приёмки. Работающий Bot использует штатные правила
   maintenance polling/allowlist; окно объявляется заранее.
4. После успешной приёмки оператор отдельно разрешает открытие, указав точный
   `OPERATION` из status. Команда фиксирует решение, переводит целевой backend в PRODUCT,
   проверяет V147, образ, binding, HTTP и worker и записывает SUCCESS. Завершить проверкой
   staging HTTPS, версии и обычного входа через Telegram.

   ```bash
   python3 -B simple_staging.py participation-open --directory /opt/hookah-bot --operation "$OPERATION"
   python3 -B simple_staging.py status --directory /opt/hookah-bot
   ```

**Прерывание.** В фазах FENCE, PREPARE и START повторить `participation-cutover`
с `--directory /opt/hookah-bot --operation "$OPERATION"` без candidate, smoke-user и
smoke-port. Для продолжения используется записанный порт. Если порт занял другой процесс
после сохранения intent, приостановить операцию и согласовать освобождение с владельцем
порта, затем повторить команду с тем же ID. HT70 не останавливает владельца порта.
Если проверенный backup ещё не зафиксирован, возможен новый дамп после повторной проверки
V143 и отсутствия writers. PREPARE использует записанный дамп. В START контроллер
запускает только исходный подготовленный контейнер в состоянии created; для работающего
контейнера проверяет результат. После выхода этого процесса или частичной миграции
остановиться для диагностики. В ACCEPTANCE обычный deploy/reconcile/rollback заблокирован.
В OPENING решение открыть трафик уже зафиксировано: проверить фактический режим, затем
восстановить управление через `participation-open` с тем же ID. При потере ответа после
SUCCESS эта же команда проверяет уже работающий контейнер и завершает запись результата
для исходного ID.

При несовпадении binding, манифеста, Compose или неизвестном состоянии процесса оставить
ограничение трафика и расследовать. Возврат исходного образа до миграции требует отдельного
решения и доказательства неизменной V143. После начала миграции применять совместимое
исправление вперёд либо отдельно разрешённое восстановление проверенного дампа в изолированную
БД с оценкой потери последующих записей. Данные HT70 вручную не исправлять.

Локальная репетиция использует уникальные Compose-проекты, PostgreSQL 17, точные
linux/amd64 образы, тестовые данные и выключенный Telegram. Запуск:
`HT_PARTICIPATION_REHEARSAL=1 python3 -B -m unittest discover -s scripts -p test_participation_cutover.py -v`.
На одноразовой БД V143 от начала команды до готовности закрытого контура прошло
30,5 с, до готовности PRODUCT — 41,6 с. Репетиция с занятым портом подтвердила отказ
до остановки старого backend и продолжение после освобождения записанного порта.
В staging к техническому времени добавляются
копирование и проверка дампа вне хоста и ручная приёмка до открытия трафика.

### Строгий staging-переход V150 → V151

Обычный `deploy` блокирует добавление V151, включая случай, когда проверка
совместимости ошибочно помечена `backward_compatible: true`. Для этой пары
используется существующий HT70 cutover с теми же фазами и журналом операции.
Он допускает точный префикс V1–V150 и точный целевой манифест V1–V151.

После отдельного разрешения установите проверенный `simple_staging.py` и
три файла рядом с ним в приватном каталоге HT70 с правами `0600`:
`participation-inventory.sql`, `billing-corrections-schema.sql` и
`billing-corrections-pristine.sql` из `deploy/production/`. HT70 сверяет
контрольные суммы SQL до закрытия и на возобновлении. Используйте действующую
конфигурацию V150 и одобренный immutable digest. Укажите точную успешную
попытку CI для push в main и согласованные аккаунт и свободный loopback-порт
закрытого smoke.

```bash
python3 -B /opt/hookah-bot/simple_staging.py participation-cutover \
  --directory /opt/hookah-bot --strict-transition 150:151 --attempt "$CI_ATTEMPT" \
  --candidate "$CANDIDATE_JSON" --smoke-user "$SMOKE_TELEGRAM_ID" --smoke-port "$SMOKE_PORT"
```

После PREPARE проверьте записанный ID, binding и холодный дамп V150.
Перенесите и проверьте его вне хоста по действующей процедуре до старта V151.
Продолжите `participation-cutover --directory /opt/hookah-bot --operation "$OPERATION"`
с тем же ID. Пара, образ, порт и попытка CI берутся из журнала. В ACCEPTANCE
проверяйте закрытый контур только операциями чтения без изменения данных.
HT70 сравнивает
исторические строки и Flyway, проверяет ограничения и пустоту журнала исправлений.
Открытие требует отдельного допуска через
`participation-open --directory /opt/hookah-bot --operation "$OPERATION"`.

После SUCCESS подтвердите исходную привязку БД, V151, точные SHA/digest, Mini App,
HTTPS, polling, PDF worker и прежний runtime. Следующие V151 → V151 проходят
обычный `deploy` при неизменном манифесте. При прерывании используйте текущий
журнал. До подтверждения состояния сохраняйте закрытый режим. Бинарный откат
на V150 поверх V151 запрещён.

### Строгий staging-переход V155 → V156

Используйте тот же `participation-cutover` с `--strict-transition 155:156`
и точной успешной попыткой push CI в main. Сохранены строгие пары `152:153`
и `153:155` из операторской ревизии `112bdd75`. Сама эта ревизия не поддерживает
раздельные счета. Обычный deploy блокирует добавление V156 даже с положительной
оценкой обратной совместимости.

1. Сверьте исходную V155, SHA/digest, привязку БД, runtime и отсутствие
   незавершённой операции. Используйте принятый контроллер и файлы из
   `deploy/production/` рядом с ним с правами `0600` в каталоге HT70 —
   `billing-corrections-schema.sql`, `operational-orders-schema.sql`,
   `split-bills-inventory.sql`, `split-bills-schema.sql`, `split-bills-pristine.sql`.
   Это общие проверки SQL. Ключи, копии, профили и журналы двух сред раздельны.
2. Запустите команду из раздела выше с парой `155:156`, исходным кандидатом
   CI, согласованным аккаунтом и свободным loopback-портом. В PREPARE прежний
   writer остановлен. Сохраните и восстановите именно эту холодную V155 по
   [зашифрованному профилю HT70](#отдельный-зашифрованный-backup-ht70).
   Только после PASS продолжайте по тому же ID.

   ```bash
   python3 -B /opt/hookah-bot/simple_staging.py participation-cutover \
     --directory /opt/hookah-bot --operation "$OPERATION" \
     --restored-backup-sha256 "$RESTORED_DUMP_SHA256"
   ```

   Передайте SHA-256 восстановленного дампа. Контроллер сверяет подтверждение
   оператора с записанным дампом. Само восстановление выполняется вне VPS.
3. В закрытой ACCEPTANCE только чтение. Сверьте Flyway, прежние строки,
   ограничения и отсутствие новых расчётов. После отдельного допуска выполните
   `participation-open` с тем же ID. Проверьте SUCCESS, PRODUCT, единственный
   backend, привязку БД, runtime, HTTPS, health, DB health, Mini App, PDF worker
   и polling. При обрыве возобновляйте ту же операцию. В OPENING перед
   запуском созданного PRODUCT контроллер заново проверяет холодный дамп и
   его метаданные. Если PRODUCT уже работает, сверьте его состояние без
   повторного запуска и требования пустых новых таблиц. Запуск V155 поверх V156
   запрещён. После возможных записей сохраняйте их при исправлении вперёд
   или отдельно согласованном восстановлении.

### Строгий staging-переход V158 → V160

Применяйте тот же порядок, что для V155 → V156, с парой `158:160`. Убедитесь,
что исходная версия действительно V158. Рядом с контроллером разместите с
теми же правами `0600` файлы из `BROWSER_SQL` принятой ревизии. Из
`deploy/production/` нужны проверки схем `billing-corrections`, `operational-orders`,
`split-bills`, `tab-transfer`, `staff-sessions`, `user-identity` с суффиксом
`-schema.sql` и три файла `browser-access-{inventory,schema,pristine}.sql`.

До начала в приватный `config.json` добавьте в `runtime` только
`WEB_AUTH_ORIGIN=https://staging.hookahtootah.club` и `WEB_AUTH_SECRET`.
Сгенерируйте отдельный ключ HT70 и проверьте восстановимость его защищённой
копии по [правилам хранения](PRODUCTION_PILOT.md#строгий-переход-v158--v160).
Старый backend сверяется с прежней конфигурацией. Для новой операции пара
фиксируется вместе с остальными настройками. Код приложения отключает
браузерный доступ в закрытом режиме.

После внешнего восстановления холодной V158 продолжайте по ID операции
с подтверждённым SHA-256 дампа. При обрыве START после V159 повторно проверьте
состояние процесса и БД. Контроллер разрешает продолжить только на прежнем
закрытом целевом контейнере с тем же ID, привязкой, точной историей, описью
и физическими проверками. Запрещены параллельный писатель и возврат V158.
После ACCEPTANCE требуется отдельный `participation-open`. Проверьте оба
интерфейса через HTTPS, права, привязку к правильному origin и штатный выход.

### Строгий staging-переход V160 → V162

Пара `160:162` выпускает единый аккаунт и браузерный визит за одну закрытую
операцию. Целевой образ применяет V161 и V162 подряд. Запрещены обычный
`deploy`, отдельный выпуск V161 и запуск прежнего образа после V161.
Старое приложение не понимает разделение идентификаторов и признак `guest_only`.
Начинайте только с подтверждённой V160, прежней привязки PostgreSQL, точной
истории Flyway и завершённой предыдущей операции.

1. Сверьте принятую ревизию контроллера и файлы `UNIFIED_SQL` с правами
   `0600` рядом с ним. В комплект из `deploy/production/` входят
   `billing-corrections`, `operational-orders`, `split-bills`, `tab-transfer`,
   `user-identity`, `browser-access`, `table-browser-visits` с суффиксом `-schema.sql` и
   `unified-account-{source,inventory,schema,pristine}.sql`.
   Сохраните действующие `WEB_AUTH_ORIGIN` и `WEB_AUTH_SECRET` HT70.
   Проверьте восстановление отдельной зашифрованной копии ключа до закрытия.
   Вход через новых поставщиков по умолчанию выключен. Не добавляйте
   значения-заглушки в `runtime`.
2. По команде из раздела V150 → V151 запустите `participation-cutover`
   с `--strict-transition 160:162`, точным кандидатом и номером успешной
   попытки main CI, согласованным пользователем и свободным портом loopback.
   Сохраните ID операции. В PREPARE при остановленных процессах записи
   проверьте исходную опись, SHA-256 холодного дампа и привязку БД.
   Существующие учётные записи, ключи и сессии на V160 допустимы.
   Столбца `guest_only` и таблиц `browser_identities` и `table_browser_visits`
   на V160 быть не должно.
3. По [профилю HT70](#отдельный-зашифрованный-backup-ht70) вынесите копию
   с хоста, восстановите именно этот дамп в изоляции и сравните данные
   с источником. Для сравнения выполните `unified-account-inventory.sql`
   через `psql -XqAtw -v ON_ERROR_STOP=1 -v cutover_from=160`, сравните
   SHA-256 полного успешного вывода без публикации строк. Отдельно проверьте
   физическую схему и историю. Только после успеха продолжайте
   `participation-cutover --directory /opt/hookah-bot --operation "$OPERATION" --restored-backup-sha256 "$RESTORED_DUMP_SHA256"`.
   Здесь передаётся SHA-256 восстановленного дампа. Хеш описи служит для
   сравнения данных.
4. При прерывании установите фазу, фактическую БД и состояние процесса.
   Используйте прежний ID. В START допустим только тот же закрытый контейнер
   целевой версии с прежней привязкой, неизменной проекцией V160 и точной
   историей V160, V161 либо V162. На промежуточной V161 контроллер проверяет
   схему единого аккаунта, отсутствие браузерных визитов и преждевременных
   записей через `unified-account-pristine.sql` с `-v unified_partial_161=1`.
   Не запускайте вторую операцию или ручные миграции. При расхождении
   сохраните закрытый режим и журнал. В закрытой ACCEPTANCE проверьте
   точную V162, прежние строки в проекции V160, ограничения, пустые
   `browser_identities`, `table_browser_visits` и отсутствие гостевых входов.
   В этой фазе допустимо только чтение.
5. Остановитесь до отдельного разрешения на `participation-open` с тем же ID.
   После открытия проверьте через HTTPS `/miniapp/`, `/miniapp/web.html`
   и `/miniapp/table.html` на согласованном тестовом столе, а также polling,
   PDF worker, привязку БД и финальный статус. Для восстановления заполненной
   V162 используйте полную опись с `cutover_from=162`, включая ожидающие
   и подтверждённые визиты и привязки владельцев, и физические проверки схем
   без требования пустоты. При замене обслуживающей БД действуют
   [условия восстановления доступа](PRODUCTION_PILOT.md#строгий-переход-v160--v162).
   Ключи, данные и копии сред остаются раздельными.

### Строгий staging-переход V162 → V163

Старый backend, включая обработчики Telegram, не проверяет доступ по графику.
Переход возможен только с подтверждённой V162 и только через
`participation-cutover --strict-transition 162:163`. Режим по умолчанию
свободный. Запуск прежнего образа на V163 запрещён даже в этом режиме.

1. Сверьте точную попытку main CI и опубликованный образ, контроллер,
   PostgreSQL 17, привязку БД, Flyway V1–V162 и предыдущий SUCCESS. Сохраните
   runtime целиком, включая `WEB_AUTH_ORIGIN`, ключ, настройки доставки
   и поставщиков. Убедитесь, что защищённая копия ключа восстанавливается.
   На хосте нужны файлы из `DUTY_SQL` с правами `0600` рядом с контроллером.
   Это прежние проверки схем billing-corrections, operational-orders,
   split-bills, tab-transfer, unified-account, table-browser-visits и четыре
   файла `deploy/production/personal-duty-{source,inventory,schema,pristine}.sql`.
   В образе обязательны браузерный вход, визиты, контроль прав по графику
   и обработчик персональных уведомлений `DutyDelivery`.
2. Следуйте команде перехода V150 → V151 с парой `162:163`, согласованным
   пользователем, свободным портом loopback и точными параметрами кандидата.
   Сохраните ID. После ограждения писателей в PREPARE вынесите холодную копию
   с хоста, изолированно восстановите именно её и проверьте привязку,
   физическую схему и историю. Сверьте опись исходной БД и восстановления
   с помощью `personal-duty-inventory.sql` через
   `psql -XqAtw -v ON_ERROR_STOP=1 -v cutover_from=162` и SHA-256 полного
   успешного вывода без публикации строк. Продолжайте с тем же ID через
   `participation-cutover --directory /opt/hookah-bot --operation "$OPERATION" --restored-backup-sha256 "$RESTORED_DUMP_SHA256"`.
   Передайте SHA-256 восстановленного дампа, отдельно от хеша описи.
3. При прерывании проверьте сохранённую фазу, реальный контейнер и историю
   базы. В START допускается только тот же закрытый контейнер V163, та же
   привязка и точная V162 либо V163 с неизменными исходными данными. Не
   запускайте второй переход, ручные миграции или rollback. При несовпадении
   сохраняйте закрытое состояние и журнал.
4. В ACCEPTANCE допустимо только чтение. Должны совпасть SHA, digest, V163,
   прежняя опись в проекции V162 и все физические контракты. Контроллер
   проверяет начальное состояние, включая закрепление прежних назначений с
   временем за связанными сотрудниками, отсутствие назначения из ручной
   отметки на сегодня, свободный режим, запас 30/60 и пустую историю новых
   событий. Ключ предупреждения об отсутствии дежурного, адрес личной доставки
   в Telegram и время её подключения должны быть пустыми. Сохраните результат
   проверки health, БД, Mini App, сайта и PDF worker.
   Остановитесь до отдельного разрешения на `participation-open` того же ID.
5. После открытия проверьте PRODUCT, HTTPS, polling, оба интерфейса и
   серверный доступ на синтетическом примере с графиком и без него.
   Для восстановления заполненной V163 применяйте физические контракты
   и полную опись с `cutover_from=163`, без проверки пустоты. Сохраняются
   назначения, остановки доступа, табель, возражения, история решений,
   ключ предупреждения и персональные настройки доставки.
   Для замены обслуживающей БД отдельно сверяйте актуальные права и
   изменения после точки по [порядку V163](DEPLOYMENT_RUNBOOK.md#duty-cutover).

<a id="staff-today-staging"></a>

### Строгий staging-переход V163 → V164

Обычное обновление HT70 с V163 на V164 запрещено. Старый backend берёт
ручной показ из строки смены. После миграции такой образ способен нарушить
решение о скрытии сотрудника. Применяйте только `participation-cutover`
с `--strict-transition 163:164` по процедуре выше и
[регламенту восстановления](DEPLOYMENT_RUNBOOK.md#staff-today-cutover).

1. Сверьте предыдущий SUCCESS V163, привязку PostgreSQL 17, полную историю,
   неизменные конфигурацию и ключи, точную успешную попытку main CI,
   ревизию, артефакт и digest образа. В JAR обязательны прежние компоненты
   и классы `StaffTodayVisibilityKt`, `VenueStaffProfileRepository`.
   Установите проверенный контроллер и все файлы из `VISIBILITY_SQL`
   с правами `0600` рядом с ним. Список включает прежние проверки схем,
   в том числе `personal-duty-schema.sql`, и четыре файла
   `deploy/production/staff-today-{source,inventory,schema,pristine}.sql`.
2. Сохраните ID операции. В PREPARE после полной остановки писателей
   проверьте отсутствие объектов V164, вынесите защищённую холодную точку
   V163 и восстановите именно её в выделенной изолированной VM. Сверьте
   привязку, историю, схемы и SHA-256 полного успешного вывода
   `staff-today-inventory.sql` через
   `psql -XqAtw -v ON_ERROR_STOP=1 -v cutover_from=163` с источником.
   Формат совпадает с полной описью V163. Не публикуйте строки. Продолжайте
   только в рамках этого ID с `--restored-backup-sha256` восстановленного
   дампа. Не подставляйте туда хеш описи.
3. При прерывании START допустим только тот же закрытый контейнер,
   неизменная привязка и точная V163 или V164 с исходными данными.
   При расхождении сохраните журнал, оставьте писателей остановленными.
   Не создавайте вторую операцию, не запускайте прежний образ и ручные SQL.
4. В ACCEPTANCE разрешено только чтение. Проверьте точные SHA, digest,
   PostgreSQL V164, прежнюю опись в проекции V163 и физические контракты.
   Начальная проверка сверяет решения с источником и проверяет все признаки
   `legacy_today_only`. На одной дате могут сосуществовать старая отметка
   без времени и одна рабочая смена. Полная опись V164 учитывает обе строки.
   Неоднозначные состояния не должны стать видимыми. Прежние смены, события
   табеля и правила рабочего доступа сохраняются. Проверьте health, БД,
   Mini App, Web и PDF worker. Остановитесь до отдельного разрешения владельца
   на `participation-open` для того же ID.
5. После отдельного открытия проверьте SUCCESS / PRODUCT, HTTPS, polling,
   оба интерфейса и резервирование. На разрешённых синтетических данных
   проверьте независимость показа, назначения и отмены, а также отсутствие
   показа скрытой карточки. Для заполненной V164 используйте полную опись
   с `cutover_from=164`. Никогда не восстанавливайте текущее решение о показе
   из старой смены или аудита.
