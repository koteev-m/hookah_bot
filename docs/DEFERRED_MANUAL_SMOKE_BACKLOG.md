# Deferred Manual Smoke Backlog

Дата актуализации: 2026-09-17.

Статус: **current product reference / ACTIVE BACKLOG**.

## Purpose

Этот документ — единственный canonical backlog обязательных ручных smoke-проверок, которые
нельзя выполнить сейчас из-за отсутствующего окружения, тестовых данных, внешних интеграций
или физических prerequisites.

Он дополняет общую QA-стратегию из
[`docs/TESTING_QA_SMOKE_STRATEGY.md`](TESTING_QA_SMOKE_STRATEGY.md), но не дублирует её:

- автоматическая локальная проверка не закрывает environment-dependent manual smoke;
- отложенная проверка не считается выполненной без записанного результата;
- открытая запись сохраняет production-readiness gate для своего сценария, но не блокирует
  разработку независимых bounded runtime-блоков;
- подробные шаги хранятся здесь, а audit/roadmap/product docs ссылаются на запись;
- для одной и той же проверки нельзя создавать второй параллельный QA backlog.

## Statuses

| Status | Meaning |
| --- | --- |
| `PLANNED` | Проверка обязательна, но prerequisites ещё не оценены полностью. |
| `BLOCKED_BY_ENVIRONMENT` | Проверка не может быть запущена из-за отсутствующего окружения, данных, интеграции или физического prerequisite. |
| `READY_TO_RUN` | Все prerequisites подтверждены, проверку можно начинать. |
| `IN_PROGRESS` | Ручной прогон начат, но итог ещё не зафиксирован. |
| `PASSED` | Все обязательные сценарии прошли, cleanup выполнен, дата/исполнитель/результат записаны. |
| `FAILED` | Найден дефект или обязательный expected result не подтверждён. |
| `SUPERSEDED` | Проверка заменена другой canonical записью; должна содержать ссылку на замену и причину. |

## Required Entry Shape

Каждая запись хранит:

- ID;
- feature;
- priority;
- current status;
- reason deferred;
- prerequisites;
- automated evidence already available;
- manual steps;
- expected results;
- cleanup/restoration steps;
- result/date/actor placeholders;
- blocking impact;
- related docs.

## Backlog Index

| ID | Feature | Priority | Current status | Blocking impact |
| --- | --- | --- | --- | --- |
| [`HT-BOOKING-REMINDER-ROLLOUT-001`](#ht-booking-reminder-rollout-001) | Напоминания о брони | P1 | `PLANNED` | До допуска отправки нужны проверка ролей и контролируемая проверка M7c. |
| [`HT-AI-CORE-HARDENING-001`](#ht-ai-core-hardening-001) | Помощник в Venue Mode | P2 | `PLANNED` | Реальная приёмка помощника перед его включением остаётся открытой. |
| [`HT-VENUE-HOME-ACTIVITY-UX-001`](#ht-venue-home-activity-ux-001) | Рабочий обзор и история вызовов Venue, PR #321/#323 | P1 для сценария | `PLANNED`, отложено владельцем | Приёмка нового обзора в Telegram и его включение в соответствующий production/pilot scope остаются открыты. |
| [`HT-GUEST-BOOKING-VISIBILITY-001`](#ht-guest-booking-visibility-001) | Актуальная бронь в Guest, PR #322 | P1 для сценария | `PLANNED`, отложено владельцем | Приёмка нового гостевого пути и его включение в соответствующий production/pilot scope остаются открыты. |
| [`PLATFORM-AUDIT-VIEWER-001`](#platform-audit-viewer-001) | История коммерческих операций, PR #324 | P1 для сценария | `PLANNED`, отложено владельцем | Приёмка в Telegram и применимый production/pilot scope открыты. |
| [`NOTIFY-DELIVERY-HISTORY-001`](#notify-delivery-history-001) | Диагностика staff-chat, PR #325 | P1 для сценария | `PLANNED` | Реальная Telegram-проверка и подтверждение прав открыты. |
| [`BILLING-SUSPENSION-PROVENANCE-001`](#billing-suspension-provenance-001) | Причина ограничения гостевого доступа | P1 для сценария | `PLANNED` | Приёмка объяснения и действий по ролям открыта. |
| [`GROWTH-LOYALTY-PRODUCTIZE-001`](#growth-loyalty-productize-001) | Nth Hookah financial cycle | P1 | `PLANNED` | Implementation is in the release line. The remaining live paid cycle and exact-unit correction limit full loyalty financial/device acceptance. |
| [`GUEST-VISIT-COLD-RESTART-MANUAL-001`](#guest-visit-cold-restart-manual-001) | Guest visit after closing Telegram | P1 | `BLOCKED_BY_ENVIRONMENT` | Required on the repaired staging build before closing the reported iPhone regression. |
| [`ORDER-CONTEXT-MANUAL-001`](#order-context-manual-001) | Guest order/tab authorization and monetary isolation | P0 privacy | `BLOCKED_BY_ENVIRONMENT` | Limits live two-account privacy and monetary-isolation acceptance for personal/shared bills and reuse of old visit context. |
| [`REPEAT-MANUAL-001`](#repeat-manual-001) | Repeat as Template Phase 1 | P1 | `BLOCKED_BY_ENVIRONMENT` | Repeat production-readiness remains open for environment-dependent parity/privacy/context scenarios; independent bounded development may continue. |
| [`CATALOG-SEARCH-MANUAL-001`](#catalog-search-manual-001) | Catalog Search and Filter Phase 1 | P2 | `BLOCKED_BY_ENVIRONMENT` | Does not block the current MVP/release; required before catalog pagination, ranking, map/geo or a large pilot rollout. |
| [`STAFF-IDENTITY-MANUAL-001`](#staff-identity-manual-001) | Staff Identity create-from-member free-account scenario | P2 | `BLOCKED_BY_ENVIRONMENT` | Non-blocking coverage gap only; Identity Linking remains `DONE / MVP / STAGING-SMOKE-PASSED`. |
| [`HT-VENUE-SHIFT-SALES-MVP-01`](#ht-venue-shift-sales-mvp-01) | Итоги и история учёта смены | P1 | `PLANNED` | Проверка отчёта на iPhone после допуска кандидата. |

## Reused acceptance and specific remainders

| Path | Reuse | Remaining evidence |
| --- | --- | --- |
| PR #319 и #320 | Основной сценарий очереди бронирований и onboarding приняты владельцем в проверенном объёме. | Регрессия нужна при изменении соответствующего пути. Непроверенные случаи остаются под своими ID. |
| `HT-MENU-ITEM-CARD-UX-01` | Owner confirmed the compact layout works in Telegram on iPhone at staging `c7d6a339963bf37ec75a0c2e1afd00e036dca046`. [Media evidence](MEDIA_STORAGE_UPLOAD.md) | Regress affected behavior on changes. A separate 7/7 protocol is unnecessary for the accepted layout. |
| `HT-GROWTH-FAVORITE-MENU-SECTION-01` / `GROWTH-FAVORITE-MENU-001` | Menu Favorites section in PR #305 and prior browser evidence. Global Favorites and compact item details retain existing coverage. | Real Telegram for the later section where missing: first and last favorite, venue/user isolation, hide/return after stop-list change, and navigation with options and the original visit. |
| `HT-HALLS-SEATING-TABLE-BOOKING-01-UX-FOLLOWUP` / `VENUE-TABLE-CRUD-001` | Owner acceptance of the scheme in the cumulative staging release applies to the flow exercised. [Hall QA](TESTING_QA_SMOKE_STRATEGY.md#halls-seating-and-table-booking--ht-halls-seating-table-booking-01) | Separate targeted evidence for replacement failure preserving the old plan, denied role/venue access and a guest/manual booking overlap, where absent. |
| `SECURITY-TABLE-QR-TG-CONFIRM-001` / `SECURITY-TABLE-QR-AUDIT-001` | Owner acceptance of the exercised QR flow. The existing Bot/PostgreSQL tests cover cancel, repeat/stale confirmation and authority. [Venue tables and QR](VENUE_OPERATIONS.md#tables--qr) | Check a changed bulk or export flow against its own scope and policy. |
| `HT-VISUAL-DESIGN-AND-VENUE-BRANDING-001` | Owner accepted staging V150 branding. [V150 checkpoint](../PROJECT_STATUS.md#ht-production-release-flexibility-001--обычные-выпуски-после-v150) | Physical deletion after the existing R2 lifecycle remains separate. Public Caddy request-body evidence stays in the production checkpoint. |

Накопительный прогон владельца на iPhone, HT70 V152,
`a0c68fa0462f13f94a4cc7a89219b3d802744781`. Подтверждены создание и открытие гостевой брони,
подтверждение владельцем и смена статуса у гостя, две записи в «Мои брони», привязка группы,
отправка позиции из корзины и её появление в группе. После действия в группе владелец увидел
«Оплачено и закрыт», а активный заказ исчез. Это частичные результаты. Приёмка PR №321–326
остаётся открытой.

Повтор на HT70 V152, `9a38b4bac523305daf628f6f013c180df76020cd`: в «Открыть посадку»
для подтверждённой брони №2 были видны общий зал и несвязанные действия. Действия стола
№101 открывались внизу. В форме назначения можно было менять время и число гостей.
В очереди владелец с трудом нашёл «Добавить бронь». Эти наблюдения не закрывают приёмку.

На следующем допущенном билде с iPhone открыть «Назначить стол» из той же брони, выбрать
подходящий стол и вернуться к исходной записи. Сверить начало, согласованное окончание,
число гостей и статус. Повторить с занятым на этот период столом и отменить выбор.
Отдельно открыть «Открыть посадку», действия первого, среднего и последнего столов в зале
и «Добавить бронь» вверху очереди. Новая тестовая бронь должна открыться с чистыми полями.
Для гостя проверить ближайшую бронь и переход к остальным, затем порядок блоков за столом,
доступность корзины, возврат в меню после её восстановления и переход в текущий заказ. История оплаченного заказа и посещений
повторно проверяется в [ORDER-CONTEXT-MANUAL-001](#order-context-manual-001).

## HT-BOOKING-REMINDER-ROLLOUT-001

**Напоминания о брони · P1 · PLANNED**. Локальные проверки с подменой
транспорта не закрывают этот сценарий. После разрешённой выкладки в Telegram
на iPhone проверить два тестовых заведения и роли Owner, Manager, Staff.

1. При выключенной отправке сохранить выбор владельца, заново открыть
   настройки и проверить независимость второго заведения и срока удержания.
   У управляющего только чтение, у сотрудника нет доступа к настройке.
2. Сверить последние планы с конкретными бронями и историей. Проверить
   отмену, перенос, выключение и повторное включение без возврата старых планов.
3. Только с отдельным разрешением на контролируемую отправку тестовому
   получателю проверить одно сообщение в местном окне, отсутствие повторов,
   ответ гостя отдельно от статуса брони и отключение после проверки.
   Назначить ответственного за мониторинг до рабочего включения.

## HT-AI-CORE-HARDENING-001

**Помощник заведения · P2 · PLANNED**. Ожидает разрешённой выкладки на staging
и Telegram на физическом iPhone. Нужны два тестовых заведения, роли владельца,
менеджера и сотрудника, ночная смена с частичной оплатой, акция с расписанием,
согласованные условия проверки с `fake` и с выключенным помощником.
Локальные доказательства — `VenueAssistantPostgresHttpTest`, `AiAssistantServiceTest`
и `venue-assistant.spec.ts` в Chromium/WebKit.

1. В «Ещё → Помощник» сверить дату, смену, документы и остаток с учётом,
   раскрыть источник. Перейти от замечания в рабочий раздел. У менеджера нет
   настроек уведомлений владельца, у сотрудника нет доступа к помощнику.
2. Проверить расписание акции, исправить черновик, скопировать актуальный текст
   или выделить его вручную при отказе буфера. Свернуть и вернуть Telegram,
   открыть черновик в том же контексте. При смене заведения или отзыве роли
   прежние ответы и правки недоступны. Доменной записи и отправки не возникает.
3. При выключенном помощнике проверить прямые переходы к обычным экранам.
   Выйти из раздела, удалить тестовую копию текста из буфера обмена, если была.
   Изменений учёта, публикаций и отправки сообщений для проверки не требуется.

Открыта приёмка этого сценария. Результат, дата и проверяющий пока не указаны.
Границы описаны в [AI_ASSISTANT.md](AI_ASSISTANT.md).

## HT-VENUE-SHIFT-SALES-MVP-01

- **Статус** — `PLANNED`, технические проверки выполняются отдельно от реальной приёмки.
- **На iPhone** — в тестовом заведении открыть смену с ручной продажей и цифровым
  заказом с несколькими отправками. Сверить количество документов, обслуживаемые
  заказы и начисления. Записать комбинированную частичную оплату и исправить один
  компонент. Сверить «Получено», способ, остаток, исходный документ и историю действий.
- **Расчёт заказа** — из завершённого заказа открыть свою продажу. Сверить
  заведение, заказ, стол или «Без стола», сумму и уже записанные оплаты.
  Проверить полную оплату и смешанную частичную с предпросмотром остатка.
  Проверить неверную сумму и отказ без сообщения об успехе, затем корректную
  запись с компонентами и итогом. Убедиться, что стол и посещение сохраняются,
  дозаказы и компоненты не создают вторую продажу, а возврат из исходного
  заказа приводит к той же продаже и списку с прежними фильтрами.
- **Период и доступ** — проверить время заведения через полночь, выбор даты продажи
  и оплаты, возврат из заказа с прежними фильтрами, архив Owner/Manager и отказ
  доступа Staff к закрытой смене и новой истории действий. Проверить изоляцию
  второго заведения. Исправленная запись оплаты остаётся видна, подтверждённый
  возврат не появляется. Зафиксировать SHA, роль, устройство и результат.
  [Учёт смены](VENUE_OPERATIONS.md#учёт-смены--ht-venue-shift-sales-mvp-01-in-main-live-acceptance-open).

## HT-VENUE-BOOKINGS-UX-001

На HT70 владелец подтвердил смену уже назначенного стола у подтверждённой брони.
Первое назначение после подтверждения и назначение до подтверждения проверьте
отдельно на новых бронях. После смены стола заново откройте бронь и сверьте
стол, статус и согласованный период. При конфликте прежнее назначение должно сохраниться.

Открыта ручная приёмка вкладки «Брони» в Telegram на iPhone после отдельной публикации и выкладки.
Проверить список с большим числом записей, фильтры по датам вокруг полуночи, переход заявки
в подтверждённые, историю прибытия при продолжающемся посещении, переписку и Telegram Back.
В совместной приёмке проверить «Свободные», обе ссылки на брони с одинаковым номером в разные даты,
возврат к тому же залу и фильтру после назначения стола и переписки. Проверить расчёт без
автоматического освобождения стола и отдельное действие «Гости ушли».
На iPhone также проверить сохранение открытого выбора даты и времени при обновлении,
включая 00:00 и 02:00, раскрытие броней без стола после возврата и уведомление над нижней панелью.
Локальные браузерные и серверные проверки отмечаются отдельно.

## HT-VENUE-HOME-ACTIVITY-UX-001

- **Сценарий и приоритет** — рабочий обзор и история обработки вызовов Venue, PR #321/#323, P1 для приёмки этого пути.
- **Статус** — `PLANNED`. Владелец перенёс iPhone-проверку на общую приёмку накопительного staging-релиза. Результат пока отсутствует.
- **Переиспользуемые доказательства** — CI `47548746984/1` 16/16, технический smoke V151 на `c92fe17b0dec527d16ff898dd00dfb52a32981df`. Накопительный staging на `8608468bdf469a09ff0fae6ba955fadd76e3d9c9`, CI `47563484381/1` 16/16, технический smoke V151. Профильные проверки PR #321 и #323 переиспользуются в пределах их сценариев.
- **Подготовка** — точный накопительный SHA на HT70, изолированное тестовое заведение, роли Owner/Manager/Staff, два зала, схема хотя бы одного зала и события разных типов, в том числе несколько событий одного стола, заказ и дозаказ.
- **Проверка на iPhone**
  1. Сверить отдельные показатели заказов, дозаказов, броней, вызовов и запросов счёта с исходными записями.
  2. Сверить привязку событий к столам и залам. Для одного зала сравнить состав и состояния событий на схеме и в списке.
  3. Открыть конкретные события из обзора и вернуться. Должны сохраниться выбранный зал и позиция прокрутки.
  4. Как Staff открыть из обзора конкретный вызов и конкретный запрос счёта со связанным заказом. Обработать вызов. При возврате проверить тот же зал, прокрутку, обновление нужного счётчика и согласованность списка со схемой.
  5. Как Owner и Manager открыть «История за 7 дней». Сверить границу периода, ручное завершение и автоматический исход после закрытия тестового заказа, включая отмену. Исполнитель указан только при однозначном совпадении аудита. При отсутствии доказательства исполнитель или время завершения показаны как неизвестные.
  6. Как Staff подтвердить работоспособность активной очереди и точных переходов. История за семь дней этой роли недоступна.
- **Очистка и запись результата** — закрыть или убрать временные данные штатным способом после согласованной проверки. Зафиксировать накопительный SHA, устройство, роль, дату, исполнителя, результат и отклонения. До записи результата приёмка открыта.
- **Условия допуска** — относить остаток к проверяемому Venue-сценарию. Он сохраняет применимые условия production/pilot и допускает независимую разработку. [Операции заведения](VENUE_OPERATIONS.md)

Продолжение PR #334. После выкладки кандидата рабочих заказов откройте в тестовом заведении
«Зал → Гости без брони», отметьте приход и отправьте позиции из меню. Проверьте очередь и
счёт «Без стола», затем посадите ту же компанию. Сделайте ручной дозаказ и QR-дозаказ гостя
с разрешённым счётом. У гостя видны его позиции, у сотрудника обе отправки в одном заказе.
После пересадки сверьте номер заказа, рассчитайте его один раз в смене и завершите посещение.
Отдельно проверьте штатный расчёт без посадки и сохранение контекста при возврате.
Статус добавленного прогона — `PLANNED`. Подтверждённая смена стола у подтверждённой брони
и остальные открытые ручные проверки сохраняют прежние результаты.

### Рабочий кабинет смены

Продолжение оболочки Venue: на iPhone после выкладки кандидата открыть «Главная»,
«Брони», «Заказы» и «Ещё». Сверить компактную шапку, нижние вкладки, видимость
первых записей и последних действий, отдельные счётчики и возврат Telegram Back.
Проверить открытие на медленной сети без вспышки прежней навигации. С включённым
звуком полностью закрыть Mini App, открыть снова, выполнить обычное действие
и проверить слышимость нового обращения. При заблокированном звуке проверить
запасное действие в шапке. Повторить с явным OFF и громкостью 0. Приёмка открыта.

Статус на iPhone — `PLANNED`, после отдельной выкладки кандидата. В тестовом
заведении открыть главную и сверить порядок событий, фильтры и отдельные
подтверждённые брони. Посадить гостей без брони за действующий стол, принять
заказ из его карточки, начать дозаказ, вернуться и убедиться, что позиции
сохранились. Отправить его, пересадить компанию и сверить тот же заказ и обе
отправки. Из стола пройти в расчёт, записать частичную смешанную оплату и остаток.
Сверить возврат к столу, а из исходной продажи — возврат к той же продаже и фильтру. После оплаты проверить, что стол остаётся
занятым до «Гости ушли». В «Ещё» проверить смену заведения и доступность
настроек по ролям. Проверять в Telegram на iPhone, включая его кнопку «Назад».

После выкладки компактной главной дополнительно проверить, что при пустой очереди
первый стол виден на первом экране, а старых плиток внизу нет. Переключить «Занятые»
и «Все столы», открыть стол и сверить возврат с тем же залом и фильтром. Через
«Ещё → Работа» открыть стоп-лист разрешённой ролью. Из «Новая бронь» создать
обычную бронь и проверить раскрытие дополнительных условий при необходимости
согласованного окончания или подтверждения сокращённого времени. Эти результаты
на iPhone ещё открыты.

Для визуальной сверки с утверждённым эталоном после выкладки открыть пустую и
активную очередь. Проверить расположение управления звуком, один фильтр, первые
четыре строки и доступность столов. Включить звук, открыть заказ и вернуться,
затем сменить режим «Гость ↔ Заведение» и проверить, требуется ли активация
в новом документе. В ручной брони отправить пустое имя и проверить, что ошибка
появилась у поля, а «Дополнительные условия» остались закрыты. Отдельно
воспроизвести сокращённый визит, который требует раскрытия условий.
В занятом столе проверить компактный счётчик, раскрыть список и открыть нужную отправку.
После смены режима активировать звук кнопкой в шапке, если она это предлагает. В сокращённом
визите поля должны сразу остаться доступны. При конфликте с другим резервом сначала сверить
актуальные данные, затем повторить сохранение.

**HT-VENUE-HOURS-IOS-PICKER-01** — приёмка открыта. На HT70
`79901a8f48f5e3f1d2880ba93866761061701e43`, Flyway V155, владелец дважды
сообщил о зависании и исчезновении Telegram при выборе 02:00. Локальное
исправление устраняет лишние изменения геометрии и прокрутку при вводе времени.
Причина исчезновения Telegram на устройстве остаётся неподтверждённой. После будущей
выкладки повторить на том же iPhone в «Ещё → Настройки заведения → Часы работы»:
выбрать 00:00 и 02:00 для дня и исключения, закрыть рулетку, проверить
сохранность черновика и сохранить явно. При исчезновении записать время
с часовым поясом, версии iOS и Telegram, состояние после возвращения и наличие
отчёта о завершении процесса. Локальные браузерные проверки эту приёмку не закрывают.

## HT-GUEST-BOOKING-VISIBILITY-001

- **Сценарий и приоритет** — видимость актуальной брони в Guest, PR #322, P1 для приёмки этого пути.
- **Статус** — `PLANNED`. Владелец перенёс iPhone-проверку на общую приёмку накопительного staging-релиза. Результат пока отсутствует.
- **Переиспользуемые доказательства** — исходный релиз PR #321/#322 и накопительный CI и smoke [PR #321/#323](#ht-venue-home-activity-ux-001). Покрытие Ktor и Chromium/WebKit из PR #322 переиспользуется в пределах доказанного.
- **Подготовка** — точный накопительный SHA на HT70, два отдельных гостевых аккаунта, два тестовых заведения и разные актуальные брони. Для проверки местного времени использовать заведение с часовым поясом, отличным от устройства.
- **Проверка на iPhone**
  1. Открыть каталог. Над ним должна быть ближайшая актуальная бронь текущего гостя. В карточке заведения должна быть бронь этого заведения. Сверить местное время и статус.
  2. Открыть конкретную запись и её переписку. Вернуться и проверить исходный экран и выбранное заведение.
  3. Изменить статус тестовой брони штатным путём. Проверить новое состояние после возврата в приложение.
  4. Переключить заведение и гостевой аккаунт. У каждого гостя должны быть видны только его брони в соответствующем контексте.
- **Очистка и запись результата** — закрыть тестовые брони штатным способом. Зафиксировать накопительный SHA, устройство, роли, дату, исполнителя, результат и отклонения. До записи результата приёмка открыта.
- **Условия допуска** — относить остаток к проверяемому Guest-сценарию. Он сохраняет применимые условия production/pilot и допускает независимую разработку. [Жизненный цикл брони](BOOKING_LIFECYCLE.md)

## PLATFORM-AUDIT-VIEWER-001

- **Сценарий и приоритет** — история коммерческих операций выбранного заведения в Platform Mini App, PR #324, P1 для приёмки этого пути.
- **Статус** — `PLANNED`. Владелец отложил проверку на iPhone. Результат пока отсутствует.
- **Переиспользуемые доказательства** — CI и технический smoke [накопительного релиза](#ht-venue-home-activity-ux-001), профильные Ktor/PostgreSQL и Chromium/WebKit PR #324.
- **Подготовка** — точный накопительный SHA на HT70, два тестовых заведения с разными аудит-событиями, Platform Owner и отдельная учётная запись с правами только в Venue. Для второй страницы использовать уже подготовленное заведение с более чем 20 разрешёнными событиями.
- **Проверка на iPhone**
  1. В карточке заведения открыть «История операций». Сверить создание кабинета, назначение, изменение и отзыв доступа владельцев, создание и принятие приглашения по имеющимся событиям, публикацию и другие записанные смены статуса.
  2. Сверить исправление неоплаченного счёта, номер и результат исходного счёта, связь с новым счётом при подтверждённом перевыпуске. Сверить время, исполнителя и затронутого пользователя по разным ролям в операции. При отсутствии подтверждения поле должно отображаться как неизвестное.
  3. Догрузить следующую страницу без дублей, вернуться к обзору и открыть второе заведение. Первая история не должна попадать во вторую карточку.
  4. Под отдельной учётной записью проверить недоступность истории в Venue Mode. Серверное доказательство прямого отказа переиспользуется из PostgreSQL-теста PR #324.
- **Очистка и запись результата** — использовать штатную работу с тестовыми данными, зафиксировать накопительный SHA, устройство, роли, дату, результат и отклонения.
- **Условия допуска** — действующие production/pilot gates для этого пути сохраняются. [Platform Cockpit](PLATFORM_COCKPIT.md#venue-operation-history)

## NOTIFY-DELIVERY-HISTORY-001

- **Статус** — `PLANNED`, PR #325 на HT70 V152, SHA `a0c68fa0462f13f94a4cc7a89219b3d802744781`. Технический smoke пройден, ручной прогон открыт.
- **Подготовка** — отдельная связанная staging-группа, два тестовых заведения,
  владельцы и учётные записи без нужных прав. Использовать тестовые вызовы и запросы счёта.
- **Проверка** — сопоставить реальные сообщения и статусы в истории: постановка в очередь,
  принятие Telegram, ошибка или неопределённый исход. Для callback сверить, что кнопка
  меняет только нужный вызов или запрос счёта, а повтор не дублирует действие.
  Проверить отсутствие доступа без нужной роли, после отзыва прав и к чужому заведению.
  Принятие Telegram означает успешный ответ API, чтение оператором проверяется отдельно.
- **Запись результата** — SHA, устройство, роли, группа, время и отклонения.
  Применимые условия допуска сохраняются. [Staff-chat](TELEGRAM_FALLBACK_STAFF_CHAT.md)

Продолжение того же сценария после уточнения условий бронирования. После допуска нового
кандидата используйте новые тестовые брони. С выключенным выбором столов подтвердите
заявку и отметьте приход без стола. Отдельно назначьте стол, сверив срок и вместимость,
и отметьте физическую посадку. С включённым выбором проверьте конкретный стол и вариант
«Стол подберёт заведение», затем одно действие подтверждения с выбором стола. Проверьте
ночной конечный интервал и открытый период при непрерывном графике 24/7 без лимита.
Для открытой заявки «Стол подберёт заведение» выберите стол при подтверждении и
вернитесь к той же брони. До её начала проверьте свободный конечный интервал с учётом
перерыва, после начала — отказ на пересекающийся период. Используйте новые тестовые
брони только после выкладки кандидата. Предыдущие подтверждения и открытая история
заказа сохраняют прежний статус.

**Текущее обслуживание в зале — `PLANNED` после отдельной выкладки.**
На новых тестовых бронях подтвердить приход без стола, открыть карточку посещения
и либо посадить гостей в той же карточке, либо отметить уход без стола. Для раннего
прихода на занятый зарезервированный стол проверить сохранность резерва. После
поздней посадки и пересадки сверить время прихода, согласованное окончание, заказ
из существующей QR-сессии и возврат к той же карточке. При активном заказе или вызове
проверить ссылку к соответствующему действию. После обработки отметить уход и сверить,
что состояние оплаты осталось прежним. Отдельно остаются ручное создание рабочего
заказа, дозаказы персонала и обслуживание с заказом без стола. Прежняя ручная приёмка
смены стола у подтверждённой брони сохраняется.

## BILLING-SUSPENSION-PROVENANCE-001

- **Статус** — `PLANNED`. PR #326 на HT70 V152, SHA `a0c68fa0462f13f94a4cc7a89219b3d802744781`. Технический smoke пройден, ручной прогон открыт.
- **Подготовка** — тестовые заведения с новой ручной блокировкой, новой биллинговой
  блокировкой и историческим неизвестным источником. Использовать только подтверждённые
  тестовые переходы. Доказательства исходных коммерческих действий и ролей переиспользовать.
- **Проверка** — сопоставить Bot и Mini App. Platform Owner и Venue Owner видят
  подтверждённые источники, обе причины при совместном ограничении и допустимые
  действия в существующих кабинетах. Исторический источник обозначен как неизвестный.
  Manager/Staff видят операционное объяснение без финансовых деталей. Guest
  получает обычное сообщение о недоступности. Историю коммерческих операций
  проверять в существующем сценарии #324 в том же прогоне.
- **Критерий** — `PAST_DUE` сам по себе не блокирует. Оплата, льгота и исправление
  счёта не снимают ручное ограничение. Явное восстановление подписки не обещает
  доступ при действующем ограничении публикации или техработах.
- **Запись результата** — накопительный SHA, устройство, роли, дата и отклонения.
  [Platform Cockpit](PLATFORM_COCKPIT.md#publication-guest-availability-and-billing)

## GUEST-VISIT-COLD-RESTART-MANUAL-001

**HT-MODE-S-SWITCH-001 · открыто.** На iPhone войти по QR в A, выбрать общий счёт,
оставить корзину и проверить свой заказ. Прокрутить корзину вниз, открыть рабочий
кабинет B и прокрутить «Ещё». В обоих режимах проверить выделение текущего режима
и доступность переключателя. Вернуться кнопкой «Гость» и сверить стол, счёт, заказ
и корзину. Не должно быть выхода, дозаказа или изменения расчёта. Повторить
с отозванным доступом B и закрытым выбранным счётом.
Закрыть Mini App и вернуться с сохранённым черновиком. После переименования
и отключения позиции проверить исходное название в предупреждении, номер строки
для старого черновика без названия и удаление только этой позиции. Количество видно
без редактора. Отдельно проверить переход за заменой и удаление с сохранением экрана корзины.

- **Feature / priority:** Guest visit recovery, `HT-GUEST-VISIT-RESTORE-FIX-01`, P1.
- **Status:** `BLOCKED_BY_ENVIRONMENT`. The local candidate awaits independent review and a
  separately authorized release. Real iPhone acceptance is pending.
- **Prerequisites:** iPhone with Telegram, a published disposable staging venue and table, a
  second disposable venue, an ordinary Guest and the controlled Platform Guest actor. Confirm access to the chat menu and
  Main Mini App entry on this bot.
- **Automated coverage:** Chromium/WebKit new contexts and H2/PostgreSQL authority and
  no-write checks. See [QA strategy](TESTING_QA_SMOKE_STRATEGY.md).
- **Manual steps / expected results:** Start with a fresh QR. For an empty visit, a local basket,
  a submitted order, and after closing the order while the table session is active, close the
  Mini App and reopen it. Then fully quit Telegram and repeat through the bot menu and Main
  Mini App. The table and session match. The current account can see its accessible bill and
  its draft if the device retained origin storage. Verify the controlled Platform Guest can
  resume before opening a bill. Keep an older bill at A and confirm B through the bot. Reopen and
  check B. Interrupt connectivity during exact restore with a draft, restore connectivity, use
  «Повторить загрузку стола» and check the same table and draft. End B, confirm the next visit,
  and reopen. Check the new visit and verify a second account sees none of the first guest’s data.
  With two Mini App windows under the same account, interrupt the first window's entry into B.
  In the second, scan A again. Retry B in the first, close both and reopen from the menu.
  Verify A and its draft. On upgrade, start with an unversioned historical draft and check
  the active cart is empty. Add a new item and verify it survives full closure. End the visit,
  rejoin the same table in the Bot, and verify the previous item stays out of the new cart.
  Repeat with Mini App rejoin. Temporarily interrupt the connection during exit and verify the
  next server-confirmed participation shows the corresponding cart. Record the release,
  Telegram and iOS versions, and which operations the server actually confirmed. For REVIEW-06
  also verify two-window cart edits, conflict resolution, a stale checkout after rejoin,
  exit during a storage outage, selection from multiple accessible bills and the old-client
  refusal (HTTP 428). The old preview screen displays its generic error. On the staging iPhone
  fully close and reopen the Mini App, match the loaded assets to the candidate and confirm
  exactly one new batch from a fresh checkout. The V144 cutover needs the separately reviewed
  maintenance procedure. For REVIEW-07, withhold a checkout acknowledgment, close Telegram,
  reopen and check that only explicit retry returns the same order and batch. Make a deliberate
  identical reorder and verify one extra batch. Pause and republish the venue. Reopen an old
  Bot button after rejoin and verify that the new cart survives. Record the observed batch
  counts and visible result for both guest roles. This device check remains pending.
- **Cleanup / result:** End the disposable visits and remove fixtures only under staging
  authorization. Record release, date, device, actor role and each result without QR tokens.
  For REVIEW-09, confirm an original checkout remains closed after menu recovery and a deliberate
  fresh checkout works. On two independent Mini App sessions, repeat coalesced extensions after
  a staff decision. Verify generation checks on table-linked support actions and quick-order
  handoff from an ordinary Mini App visit without a prior Bot binding.
  For REVIEW-08, verify permission loss on a shared bill, retained products and successful submit on a
  different bill. Confirm a newly issued invitation in both clients. Close Telegram after an
  uncertain extension response and verify the original request and current order charge after reopen.
  Check that a late exit message does not replace the menu of a rejoined visit before it reaches Telegram.

  For REVIEW-11 on an authorized staging build, use two bills at one table. At a limit of
  one, concurrently approve both requests and compare the single billed duration with the
  actual change in time. Verify a staff-recorded seating has no paid extension, then check
  its agreed end and release in Venue Mode. In the linked Telegram staff chat, compare a
  quick order and a discounted reorder with the original bill. Record actual delivery
  separately from outbox registration. Keep operational reset tests on disposable local DBs.

## ORDER-CONTEXT-MANUAL-001

**Только для выпуска V155 от 11 декабря 2026 года** владелец разрешил
автоматизированную проверку смены визита за тем же столом на
`19fc9b7f44be434b4082869552375af3670f0a70`. Два авторизованных гостя,
Ktor и PostgreSQL 17 подтвердили разные визиты, счета и заказы по одному QR.
Чтение и запись дали 404 для прежнего визита и 403 для чужого счёта.
Новый заказ не изменился. Это закрыло только данный пункт допуска V155.
Ручная проверка в Telegram с двумя аккаунтами остаётся открытой.

  For REVIEW-10, change the tariff from 50 ₽ for 60 minutes to 100 ₽ for 120 minutes
  while the guest is viewing the old quote. Verify that both Mini App and Bot ask
  for fresh confirmation and the staff decision uses the saved tariff. Repeat an
  approved and a rejected Bot confirmation. For a finalized Bot order with an
  expired visit, verify the recovered receipt and staff notification, with no old
  keyboard or duplicate batch. Record queuing and real Telegram delivery separately.
- **Feature / date:** Guest Order / Session / Tab Isolation Consolidation, 2026-09-16.
- **Priority / status:** P0 privacy / `BLOCKED_BY_ENVIRONMENT`.
- **Reason deferred:** the implementation and historical V126 transition are in the release line.
  The remaining live proof requires Guest A, Guest B, Staff, a disposable venue/table QR,
  clean personal/shared tab context and cleanup authority in the same authorized window.
- **Prerequisites:** separately authorized staging candidate, two Guest accounts, a disposable
  venue/table with QR, clean personal/shared tab contexts and a staff account; confirm test-data
  cleanup authority.
- **Automated evidence:** baseline regressions reproduced exit/read 200 instead of 404,
  cross-tab service charges, order-wide summary promotions and summary access after exit.
  Fresh consolidated H2/PostgreSQL/API and required local checks are recorded in `PROJECT_STATUS.md`.
- **Manual steps / expected results:**
  1. Join both guests to an empty shared tab; A exits, B submits a batch and staff approves a
     service charge. A's old explicit/legacy active-order, bill/new-batch requests and Telegram
     active-order summary must reveal none of that later activity; B retains access.
  2. A explicitly reenters via QR: authorized shared-tab access works again. A cannot read B's
     personal tab or a different session/tab combination.
  3. End/expire the test visit through an authorized lifecycle path, then start another visit
     at the same table: a distinct session/order is used; old context cannot read or append.
  4. Submit distinct concurrent batches and replay an exact submit: one active session order,
     separate new batches, one replayed batch, correct selected-tab totals and staff notifications.
  5. Give personal tabs A/B different charges, manual discounts, promotions/loyalty and excluded
     lines. Each selected bill and Telegram summary exposes only its authorized components;
     the staff full-order view retains the intended aggregate. Check QR re-entry and revoked
     shared membership separately; re-entry must not restore a removed membership.
- **HT-SPLIT-BILLS-001 · 15 декабря 2026 · ручная проверка открыта.** На V156
  владелец принял меню, корзину и отправки на личный и общий счета.
  Стол №100 и отправки №5 и №6 остаются наблюдениями без проверки БД.
  На отдельно разрешённом стенде проверить с iPhone и двумя аккаунтами:
  1. Из главной открыть стол после QR без посадки. Сверить счета и время.
     При позднем дозаказе принять первую отправку и отклонить вторую.
     Проверить, что поздняя не изменилась.
  2. Подтвердить реальную посадку. Изменить число гостей 2 → 4 → 2,
     добавить счёт без Telegram и проверить сохранность доступа и сумм.
  3. Сделать личный счёт общим, вступить по приглашению. Затем объединить
     новый личный с собственным общим, сверить сумму и выбор после повторного
     входа. Проверить отказ для чужого и замороженного счетов.
  4. На новом кандидате после «Подтвердить посадку» вернуться через главную
     и заказ, убедиться, что посадка одна и время верно. Проверить выдачу
     из события, один собственный общий счёт и причину переноса в истории.
  5. Рассчитать один счёт, продолжить обслуживание остальных. Оставить вызов,
     убедиться, что финальная оплата сохраняется без освобождения. Закрыть
     вызов и выбрать «Гости ушли» без нового платежа. На следующем визите
     проверить чистый контекст и завершение без посадки с сохранением истории.
  6. На iPhone после #352 на столе №105 подтверждён путь от QR до оплаты
     наличными 1 000 ₽, освобождения и истории. На новой версии проверить
     смешанную оплату 500 + 500 + 0, два платежа в учёте, сохранение выбора
     при смене способа и уход по умолчанию только при допустимом полном расчёте.
  7. Второй сотрудник принимает QR-заказ до открытия главной и отмечает посадку
     во время работы первого сотрудника. Сверить главную, зал, стол и заказ.
     После возврата доступно принятие только нового дозаказа. До выдачи показан
     следующий шаг, другой готовый счёт можно рассчитать.
- **Наблюдение HT70 V152 / 7 декабря 2026:** после закрытия из группы пропал активный заказ,
  но обе вкладки истории показали пустые списки. Статус конкретного заказа и участие гостя
  в его позициях пока не сверены. На следующем кандидате закрыть заказ с обычного гостевого
  аккаунта через группу, вернуться в уже открытую историю и раздельно проверить «Заказы»
  и «Посещения». Для посещения по брони отдельно подтвердить посадку. Подтверждённая заявка
  без посадки сама по себе не образует посещения.
- **Cleanup:** close only scenario-owned test orders/tabs through normal authorized flows;
  preserve historical rows and unrelated sessions. Record cleanup outcome.
- **Result / date / actor / cleanup:** not run / pending / pending / pending.
- **Blocking impact:** this evidence is required before claiming live privacy and monetary
  isolation of the tested personal/shared bill and old-visit paths. Independent releases
  continue under their own targeted checks.
- **Related docs:** `ORDER_SESSION_TAB_CORE.md`, `TESTING_QA_SMOKE_STRATEGY.md`.

## STAFF-IDENTITY-MANUAL-001

- **Feature:** Staff Identity Linking UX + Duplicate Prevention
- **Priority:** P2 / non-blocking
- **Current status:** `BLOCKED_BY_ENVIRONMENT`
- **Runtime status:** `DONE / MVP / STAGING-SMOKE-PASSED`
- **Reason deferred:** current smoke records do not identify a separate accepted Staff account in
  the venue that had no active linked staff card. Automated create-from-member/concurrency evidence
  and the broader identity-linking manual smoke are complete, but they are not a substitute for this
  exact environment-dependent UI path.
- **Blocking impact:** none for the completed Identity Linking MVP and no downgrade of the completed
  Optional Team/Schedule Module Slice B. Run before a broader staff-directory pilot when a
  disposable free Staff member is available. Do not create a second backlog entry for this case.

### Prerequisites

- one staging venue with Owner access;
- one accepted `STAFF` venue member whose `disabled_at`-active profile link count is zero;
- the member's current safe Telegram `displayName` and nullable username available through normal
  authentication/upsert;
- a cleanup plan that preserves memberships and unrelated schedule/history rows.

### Automated Evidence Already Available

- create-from-member derives current identity server-side and requires explicit subtype;
- the created profile is an active Guest-hidden draft;
- one-active-link enforcement and typed duplicate conflict are transaction-bound;
- PostgreSQL concurrent create/relink tests passed with one winner and winner-only audit;
- Guest DTO/privacy, protected profile and venue/account isolation regressions passed.

### Manual Steps And Expected Results

1. Owner opens `Доступ сотрудников` for the staging venue.
2. Confirm the free Staff member is shown by human `displayName`, `@username` or `Без username`,
   role and `NOT_LINKED` state without a raw-id primary label.
3. Select `Создать карточку`, choose an explicit subtype and save.
4. Confirm exactly one card is created with the server-derived current identity, hidden from Guest;
   the member row changes to `Открыть карточку`, and a second active link is rejected.
5. Confirm no automatic Guest Today publication, no second profile row and no unrelated
   schedule/history mutation.
6. Cleanup by disabling/unlinking only the disposable test card through the normal authorized flow;
   verify the venue membership and unrelated rows remain.

### Result

- **Result:** not run; no qualifying free Staff account is recorded.
- **Date / actor:** pending.
- **Cleanup:** pending with the scenario.
- **Related docs:** `docs/STAFF_PROFILES_SHIFTS_TIPS.md`,
  `docs/TESTING_QA_SMOKE_STRATEGY.md`,
  `docs/audit/MINI_APP_LAUNCH_SMOKE_CHECKLIST.md`.

## REPEAT-MANUAL-001

- **Feature:** Repeat as Template Phase 1
- **Priority:** P1
- **Current status:** `BLOCKED_BY_ENVIRONMENT`
- **Runtime status:** `MVP IMPLEMENTED / LOCAL VALIDATION PASSED / MANUAL ENVIRONMENT-DEPENDENT SMOKE DEFERRED`
- **Reason deferred:** нет второго тестового venue; нет подготовленного набора
  физических/реальных QR-кодов; нельзя полноценно проверить wrong-venue scenario; не
  подготовлены управляемые test items/options для availability и price changes; часть
  Bot ↔ Mini App parity и personal/shared-tab сценариев требует расширенного окружения.
- **Blocking impact:** production-readiness gate для перечисленных Repeat-сценариев остаётся
  открытым. Не использовать `STAGING-SMOKE-PASSED` до закрытия этой записи. Разработка
  следующих независимых bounded блоков разрешена.

### Prerequisites

- Venue A в `PUBLISHED` и guest-available состоянии;
- Venue B в `PUBLISHED` и guest-available состоянии;
- реальный table context в обоих venues;
- Guest A;
- Guest B;
- один completed order в Venue A;
- booking-only `SEATED` visit без order;
- completed order с несколькими позициями;
- позиция с selected option;
- позиция с note/comment;
- возможность временно менять item availability;
- возможность временно менять option availability;
- возможность временно менять item price;
- personal tab Guest A;
- при возможности shared tab с членством;
- доступ к Telegram repeat flow;
- сохранённое исходное состояние цен и availability для восстановления после теста.

### Automated Evidence Already Available

- targeted backend tests passed;
- `compileKotlin` passed;
- `ktlintCheck` passed;
- Mini App build passed;
- Playwright smoke `64/64` passed;
- `git diff --check` passed;
- no migration required.

Это evidence подтверждает локальную реализацию, но не заменяет manual smoke ниже.

### Manual Steps And Expected Results

#### 1. Booking-only visit

**Steps**

1. Guest открывает `Профиль → История`.
2. Guest открывает booking-only `SEATED` visit.

**Expected**

- видно посещение по брони;
- действия `Повторить заказ` нет.

#### 2. No table context

**Steps**

1. Guest выходит из table context.
2. Guest открывает `Профиль → История → completed order`.
3. Guest нажимает `Повторить заказ`.

**Expected**

- показан текст `Чтобы повторить заказ, отсканируйте QR на столе в этом заведении.`;
- cart не меняется;
- order/batch не создаётся;
- staff-chat notification не создаётся.

#### 3. Wrong venue

**Steps**

1. Guest устанавливает table context Venue B.
2. Guest открывает completed order из Venue A.
3. Guest нажимает repeat.

**Expected**

- показан текст `Этот заказ можно повторить только в том же заведении.`;
- cart Venue B не меняется;
- order/batch не создаётся.

#### 4. Correct same-venue context

**Steps**

1. Guest устанавливает table context Venue A.
2. Guest открывает completed order Venue A.
3. Guest нажимает repeat.

**Expected preview**

- показаны eligible lines;
- показаны quantities;
- показаны selected options;
- показан safe note/comment;
- показаны current prices;
- показаны current option price deltas;
- показан current total;
- показаны skipped lines с причинами;
- доступна кнопка `Добавить в корзину`;
- до подтверждения cart не меняется.

#### 5. Cart-only mutation

**Steps**

1. В корректном preview нажать `Добавить в корзину`.

**Expected**

- показан текст `Доступные позиции добавлены в корзину.`;
- появляется `Перейти в корзину`;
- quantity/options/note сохранены;
- order/batch ещё не создан;
- staff-chat notification отсутствует;
- batch создаётся только через обычный cart preview/add-batch flow.

#### 6. Duplicate-click guard

**Steps**

1. Открыть repeat preview.
2. Быстро несколько раз нажать `Добавить в корзину`.

**Expected**

- pending/disabled guard работает;
- одна pending operation не создаёт случайные дубли;
- итоговое количество в cart корректно.

#### 7. Unavailable item

**Steps**

1. Сохранить исходное availability позиции.
2. Временно выключить одну исходную позицию.
3. Повторить заказ.

**Expected**

- позиция находится в skipped;
- показана понятная причина;
- остальные eligible lines остаются доступны;
- после подтверждения добавляются только eligible lines.

**Scenario cleanup**

- вернуть item availability в сохранённое исходное состояние.

#### 8. Unavailable selected option

**Steps**

1. Сохранить исходное availability selected option.
2. Временно выключить selected option исходной строки.
3. Повторить заказ.

**Expected**

- вся строка пропускается;
- option не заменяется молча;
- позиция не добавляется без required historical option;
- видна причина `Выбранный вариант больше недоступен` или безопасный эквивалент.

**Scenario cleanup**

- вернуть option availability в сохранённое исходное состояние.

#### 9. All lines unavailable

**Steps**

1. Сохранить исходное availability всех повторяемых позиций.
2. Временно выключить все повторяемые позиции.
3. Повторить заказ.

**Expected**

- показан текст `Сейчас ни одну позицию из этого заказа повторить нельзя.`;
- cart не меняется.

**Scenario cleanup**

- вернуть availability всех позиций в сохранённое исходное состояние.

#### 10. Current price

**Steps**

1. Сохранить исходную цену позиции.
2. Временно изменить цену позиции.
3. Повторить старый заказ.
4. После появления предложения снова изменить цену или доступность тестовой позиции
   и нажать «Добавить в корзину». Отдельно проверить заморозку выбранного счёта.

**Expected**

- preview использует текущую цену;
- историческая цена не используется как новая цена;
- текущий total пересчитан сервером;
- «Было» и «Сейчас» относятся к двум расчётам одинакового состава в одной валюте.
  При исключении позиции видны причина и новый итог без сравнения с прежним заказом.
- изменившееся предложение требует нового подтверждения. Снятая с продажи позиция
  пропускается с объяснением. При заморозке счёта другой счёт не выбирается автоматически,
  корзина и заказ остаются без изменений.

**Scenario cleanup**

- вернуть исходную цену.

#### 11. Multiple orders in one visit

**Steps**

1. Открыть visit с несколькими completed orders.
2. Последовательно выбрать разные orders для repeat.

**Expected**

- пользователь выбирает конкретный order;
- разные orders не объединяются молча;
- `sourceOrderId` соответствует выбранному order.

#### 12. Personal-tab privacy

**Steps**

1. Guest A повторяет свой заказ в свой personal tab.
2. Guest B пытается получить тот же visit/order.
3. Guest B пытается использовать personal tab Guest A.

**Expected**

- foreign visit/order недоступен;
- Guest B не может использовать personal tab Guest A;
- возвращается безопасный 404/denial в текущем стиле.

#### 13. Shared-tab membership

**Steps**

1. Участник shared tab повторяет свой заказ в shared tab.
2. Пользователь без membership пытается использовать тот же shared tab.

**Expected**

- повтор разрешён только при действующем membership;
- даже единственный общий счёт требует явного выбора. После смены аккаунта и
  возврата в приложение история и избранное прежнего гостя не видны;
- пользователь без membership получает denial.

#### 14. Telegram parity

**Steps**

1. Через Telegram Bot открыть repeat flow для того же completed order.
2. Сравнить preview/outcome с Mini App.
3. Подтвердить добавление в bot draft cart.

**Expected**

- используются те же current prices;
- действуют те же availability rules;
- показаны те же skipped reasons;
- ничего не отправляется автоматически;
- eligible lines добавляются в bot draft cart;
- order/batch не создаётся до обычного подтверждения.

#### 15. Regression

Проверить:

- Guest History list/detail;
- Post-Visit Feedback;
- Guest Favorites;
- Catalog;
- Cart;
- Active Order;
- Chats;
- Help;
- booking-only visit rendering.

**Expected**

- перечисленные закрытые потоки не имеют новых регрессий;
- Repeat не меняет их ownership, navigation или mutation semantics.

### Cleanup / Restoration

После прогона:

1. Восстановить исходные item prices.
2. Восстановить item и option availability.
3. Восстановить временно изменённые venue/status/test settings.
4. Закрыть или пометить тестовые carts/orders/batches по принятой staging-процедуре.
5. Убедиться, что тест не оставил активные staff-chat notifications или некорректный table context.
6. Записать restoration evidence в result block.

### Result Record

- **Result:** `<PASSED | FAILED>`
- **Date:** `<YYYY-MM-DD>`
- **Actor:** `<name/role>`
- **Environment:** `<staging or other production-like environment>`
- **Venue A / Venue B:** `<ids or safe labels>`
- **Guest accounts:** `<safe test-account labels; no tokens or unrelated PII>`
- **Defects:** `<links/IDs or none>`
- **Bot/Mini App parity:** `<confirmed/not confirmed>`
- **Two-account privacy:** `<confirmed/not confirmed>`
- **Cleanup/restoration evidence:** `<summary or link>`
- **Notes:** `<optional>`

### Closure Criteria

`REPEAT-MANUAL-001` можно перевести в `PASSED` только когда:

- все обязательные сценарии выполнены на staging или другом production-like environment;
- восстановлены изменённые prices/availability/statuses;
- записана дата;
- указан исполнитель;
- зафиксированы найденные defects или `none`;
- Bot/Mini App parity подтверждена;
- privacy scenarios подтверждены двумя аккаунтами.

До выполнения всех условий нельзя использовать статус `STAGING-SMOKE-PASSED`.

### Related Docs

- [`docs/GROWTH_RETENTION.md`](GROWTH_RETENTION.md)
- [`docs/UPDATED_PRODUCT_AI_ROADMAP.md`](UPDATED_PRODUCT_AI_ROADMAP.md)
- [`docs/TESTING_QA_SMOKE_STRATEGY.md`](TESTING_QA_SMOKE_STRATEGY.md)
- [`docs/audit/MINI_APP_LAUNCH_SMOKE_CHECKLIST.md`](audit/MINI_APP_LAUNCH_SMOKE_CHECKLIST.md)
- [`docs/ORDER_SESSION_TAB_CORE.md`](ORDER_SESSION_TAB_CORE.md)
- [`docs/MENU_OPTIONS_STOPLIST.md`](MENU_OPTIONS_STOPLIST.md)

## CATALOG-SEARCH-MANUAL-001

- **Feature:** Catalog Search and Filter Phase 1
- **Priority:** P2
- **Current status:** `BLOCKED_BY_ENVIRONMENT`
- **Runtime status:** `CATALOG SEARCH AND FILTER PHASE 1 / DONE / MVP /
  STAGING-SMOKE-PASSED`
- **Deferred scope status:** `EXTENDED MULTI-VENUE CATALOG DATASET REGRESSION /
  NON-BLOCKING DEFERRED MANUAL SMOKE / CATALOG-SEARCH-MANUAL-001`
- **Reason deferred:** недостаточно опубликованных тестовых заведений; недостаточно городов и
  повторяющихся городов; нет подготовленного постоянного QA-каталога; ограничены возможности
  двухаккаунтной проверки favorites/search state.
- **Blocking impact:** не блокирует текущий MVP/release. Проверка обязательна до catalog
  pagination, ranking, map/geo или большого pilot rollout.

### Prerequisites

- минимум 5 `PUBLISHED` guest-available venues;
- минимум 3 разных города;
- минимум 2 venue в одном городе;
- уникальные поисковые слова в `name`;
- уникальные поисковые слова в `address` / `formatted_address`;
- минимум 1 `DRAFT` / `HIDDEN` venue с известными `name` / `city` / `address`;
- Guest A;
- Guest B;
- возможность временно hide/publish тестовое venue;
- сохранённое исходное состояние favorites/statuses для cleanup.

### Automated Evidence Already Available

- `GuestVenueRoutesTest` `23/23`;
- `compileKotlin` PASS;
- `ktlintCheck` PASS;
- Mini App build PASS;
- Playwright `104/104`;
- GitHub Actions green;
- current limited-dataset staging smoke passed.

Это evidence подтверждает закрытие текущего Phase 1 MVP, но не считается выполнением расширенных
manual scenarios ниже.

### Manual Steps And Expected Results

1. City filter возвращает несколько venues одного города.
2. City filter исключает venues остальных городов.
3. Address search находит venue по уникальному слову адреса.
4. `q + city` даёт корректное пересечение.
5. City options не дублируются по регистру.
6. Stable ordering сохраняется при нескольких результатах.
7. Hidden / `DRAFT` venue не находится по точному `name` / `city` / `address`.
8. `%`, `_`, `!`, backslash и SQL-like input не раскрывают весь каталог.
9. Быстрый ввод подтверждает latest-response-wins на большем наборе данных.
10. Favorite add/remove работает внутри выдачи из нескольких результатов.
11. Guest A / Guest B получают собственное `isFavorite`.
12. Hide → publish корректно убирает и возвращает venue в поиск.
13. Reset возвращает полный guarded каталог.
14. Cleanup восстанавливает venue statuses и favorites.

Expected result для каждого шага: наблюдаемое поведение совпадает с описанием, guarded catalog не
раскрывает недоступные venue, а пользовательское search/favorite state не пересекается между Guest
A и Guest B.

### Cleanup / Restoration

1. Восстановить исходные venue statuses.
2. Восстановить исходные favorites Guest A и Guest B.
3. Подтвердить, что временно скрытое venue возвращено в исходное состояние.
4. Сверить итоговое состояние с сохранённым baseline и записать restoration evidence.

### Result Record

- **Result:** `<PASSED | FAILED>`
- **Date:** `<YYYY-MM-DD>`
- **Actor:** `<name/role>`
- **Environment:** `<staging or other production-like environment>`
- **Venue dataset:** `<safe venue labels/count/cities; no unrelated PII>`
- **Guest accounts:** `<Guest A / Guest B safe labels>`
- **Defects:** `<links/IDs or none>`
- **Two-account isolation:** `<confirmed/not confirmed>`
- **Cleanup/restoration evidence:** `<summary or link>`
- **Notes:** `<optional>`

### Closure Criteria

`CATALOG-SEARCH-MANUAL-001` можно перевести в `PASSED` только когда:

- все сценарии выполнены на staging или другом production-like environment;
- записаны дата и исполнитель;
- зафиксированы defects или `none`;
- восстановлены venue statuses/favorites;
- подтверждена двухаккаунтная изоляция.

До выполнения всех условий нельзя утверждать, что extended multi-venue catalog dataset regression
пройдена. Открытая запись не понижает статус текущего Catalog Search and Filter Phase 1 MVP.

### Related Docs

- [`docs/PRODUCT_SPEC.md`](PRODUCT_SPEC.md)
- [`docs/UPDATED_PRODUCT_AI_ROADMAP.md`](UPDATED_PRODUCT_AI_ROADMAP.md)
- [`docs/TESTING_QA_SMOKE_STRATEGY.md`](TESTING_QA_SMOKE_STRATEGY.md)
- [`docs/audit/MINI_APP_LAUNCH_SMOKE_CHECKLIST.md`](audit/MINI_APP_LAUNCH_SMOKE_CHECKLIST.md)
- [`docs/audit/ROLE_GUEST.md`](audit/ROLE_GUEST.md)


## GROWTH-LOYALTY-PRODUCTIZE-001

- Feature/priority/status: existing Nth Hookah earn/redeem/correction cycle; P1; PLANNED.
- Deferred: owner-approved policies from HT-GROWTH-LOYALTY-PRODUCTIZE-002/003 are in main
  through PR #258. The open part is financial/device evidence. Reuse the [implemented
  loyalty contract](GROWTH_RETENTION.md#nth-hookah-productization--ht-growth-loyalty-productize-001--002--003).
- Prerequisites: use applicable exact-release evidence and a separately authorized staging
  window with isolated test venue/accounts and agreed restoration of test state.
- Local automated scope: exact digital-sale settlement, frozen cycles/legacy preservation, reserve/issue/compensation, PG/H2 concurrency, rollback and API/Bot/Chromium. Local results are not live payment/device acceptance.
- Manual steps after approval: record attributed purchases on personal/shared tabs; confirm the
  approved payment event and partial/full settlement; cross thresholds; preview and spend once;
  cancel/exclude/restore only test lines; correct a receipt before/after spend; pause/change terms;
  compare Guest/Venue/History/accounting and repeat after reload/backend restart with two guests;
  correct one paid unit of a closed multi-unit bill, preserve a reserved sponsored promise, issue/cancel
  it, verify unchanged bill/receipts, STAFF confirmation/denial and management expense/correction history.
- Expected: approved policy, ledger and immutable financial snapshots agree; no double earn/spend,
  privacy leak, negative balance or unsupported automatic compensation.
- Cleanup: only approved test data/restoration; preserve receipts/audits/ledger and prior archives;
  never delete financial history as an incidental cleanup.
- Result/date/actor: NOT EXECUTED / — / —. Blocks full financial/device release acceptance.
- Related: GROWTH_RETENTION.md, ORDER_SESSION_TAB_CORE.md, TESTING_QA_SMOKE_STRATEGY.md.
