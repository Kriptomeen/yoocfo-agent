# YooCFO Agent

**Мультитенантный AI-казначей и агент защиты от кассовых разрывов для бизнеса на ЮKassa** *(Трек 2 — «Интегратор»)*

> Подключите любого клиента ЮKassa за 60 секунд без разработки — сервис автоматически соберёт ДДС, предскажет кассовый разрыв на 7/14/30 дней, подберёт план возврата выручки (`Cash-Guard` + дожим технических отказов карт на СБП) и безопасно исполнит платежи, счета с чеками 54-ФЗ и возвраты через **MCP ЮKassa** с подтверждением человеком (**HITL**) и **PolicyGuard**.

- **Live Demo:** `https://yoocfo.dagger.su/` *(без login-wall, Swagger API: `https://yoocfo.dagger.su/docs`)*
- **Стек:** Python 3.12+ / FastAPI / SQLAlchemy 2 / `Decimal` Engine / Next.js 15 + React 19 + Tailwind + Recharts / MCP ЮKassa (`Streamable HTTP`) / GigaChat API / `MemoryProvider` (`SQLite FTS5` по умолчанию + опциональный `DAGGER MCP`).

---

## Архитектура

```mermaid
flowchart LR
    UI["Next.js 15 Dashboard + Live MCP Inspector"] --> API["FastAPI (/api/v1)"]
    API --> PG["PolicyGuard (10 правил HTTP 422) + HMAC HITL (immutable draft_id)"]
    API --> FE["Decimal Finance Engine (ДДС + 3-сценарный Cash Flow + CashGapDetector)"]
    API --> CG["Cash-Guard Worker (Payment Recovery: 3d_secure_failed/card_expired -> СБП)"]
    API --> PII["PII Masking 152-ФЗ + XML Isolation"] --> LLM["GigaChat LLM"]
    API --> MEM["MemoryProvider (SQLite FTS5 default / DAGGER MCP stdio)"]
    PG --> YK["YooKassa MCP Client (9/9 tools, Streamable HTTP + 54-FZ receipt)"]
    API --> DB[("SQLite / PostgreSQL + Fernet Vault")]
```

### Ключевые инженерные инварианты
- **Детерминированная финансовая арифметика (`Decimal`):** все суммы, скидки, остатки возвратов и 3-сценарные прогнозы (`Pessimistic / Base / Optimistic`) считаются строго в `Decimal` (`ROUND_HALF_UP`). LLM никогда не считает деньги.
- **Честная граница автономности (Proactive Agent + HITL):** фоновый мониторинг, курсорный синк, классификация ДДС, детекция кассовых разрывов/технических отказов (`3d_secure_failed`, `card_expired`; `insufficient_funds` строго исключён из автодожима) и сборка черновиков — **автономно**; любые денежные операции (`create_invoice`, `create_payment`, `create_refund`) — строго после **HITL-подтверждения** по серверной HMAC-сессии (`X-Operator-Session`), атомарного лока БД (`queued -> executing`) и проверок `PolicyGuard`.
- **Защита секретов и 152-ФЗ:** токены тенантов зашифрованы `Fernet`, ПДн (`<EMAIL>`, `<PHONE>`, `<CARD>`, `<INN>`) маскируются до отправки в LLM (`backend/app/security/pii.py`), внешние тексты платежей изолируются в XML-тегах против Prompt Injection.
- **Строгая мультитенантность:** каждый клиент изолирован по `tenant_id` (БД, память, HMAC-сессии, аудит-логи, политики и лимиты); второй магазин подключается за 60 секунд без правки кода.

---

## Задействованные инструменты MCP ЮKassa (`9/9`)

| Инструмент MCP | Назначение в YooCFO Agent |
| :--- | :--- |
| `get_payments` / `get_payments_list` | Курсорная синхронизация истории платежей, сумм, способов оплаты и причин отмены |
| `get_payment` | Точечная проверка статуса платежа (обход лага индексации списка) и `payment_method_id` |
| `get_refunds` / `get_refunds_list` | Синхронизация возвратов и расчёт доступного остатка к возврату |
| `get_refund` | Точечная проверка статуса оформленного возврата |
| `create_invoice` | Выставление счёта с корзиной, точечной скидкой и чеком 54-ФЗ (`receipt`) по HITL |
| `get_invoice` | Отслеживание оплаты выставленного счёта (`pending → succeeded`) |
| `create_payment` | Дожим технического отказа карты альтернативной ссылкой СБП + fallback на обычных магазинах с `receipt` |
| `create_refund` | Нативный полный/частичный возврат с чеком возврата по HITL + `PolicyGuard` (+ REST `/v3/refunds` fallback) |
| `get_receipts` | Контроль фискализации чеков 54-ФЗ по `payment_id` и `refund_id` |

---

## Подключение нового клиента за 60 секунд без разработки

Через UI-мастер **«+ Подключить кассу»** (`POST /api/v1/tenants`) интегратор задаёт только бизнес-настройки:
1. Название магазина, отраслевой пресет (`edtech`, `saas`, `agency`, `b2b_wholesale`, `custom`) и часовой пояс.
2. URL MCP (`https://mcp.yookassa.ru/hackathon` или `https://mcp.yookassa.ru`) и `YOOKASSA_MCP_TOKEN` — live-проверка прав (`POST /api/v1/tenants/probe-mcp`) и шифрование через `Fernet`.
3. Настройки фискализации 54-ФЗ (`send_receipts`, СНО `tax_system_code`, НДС `default_vat_code`, `fallback_receipt_email`).
4. Стартовый остаток, календарь обязательств (ФОТ, аренда, налоги), неснижаемый резерв, лимиты `PolicyGuard` и стартовые правила `CFO_Constitution`.

---

## Быстрый запуск (для жюри — без внешней настройки, `MEMORY_BACKEND=sqlite`)

### 1. Локальный запуск Backend
```bash
cp .env.example .env
# Заполните APP_ENCRYPTION_KEY, OPERATOR_SESSION_SECRET, YOOKASSA_MCP_TOKEN (и опционально GIGACHAT_AUTH_KEY)
uv venv
uv pip install -e ".[dev]"
uv run uvicorn app.main:app --app-dir backend --reload --port 8000
```
API и Swagger UI будут доступны по адресу `http://127.0.0.1:8000/docs`, healthcheck: `GET http://127.0.0.1:8000/api/v1/health`.

### 2. Локальный запуск Frontend
```bash
cd frontend
npm install
npm run dev
```
Интерфейс откроется на `http://localhost:3000`.

### 3. Docker Compose
```bash
cp .env.example .env
docker compose up --build
```
- Backend: `http://localhost:8000/docs`
- Frontend: `http://localhost:3000`

### 4. Проверка Quality Gate (линтер, строгие типы, автотесты, сборка UI)
```bash
uv run ruff check .
uv run mypy
uv run pytest -v
cd frontend && npm run typecheck && npm run build
```

### 5. Single-Origin Production Deploy (`https://yoocfo.dagger.su/`)
- Фронтенд собирается статически (`NEXT_PUBLIC_API_BASE="" npm run build` → `frontend/out/`).
- Бэкенд хранит `.env` (`chmod 600`) и SQLite-БД (`WAL` + `busy_timeout=30s`) **вне webroot**, поддерживает запуск как через [backend/passenger_wsgi.py](backend/passenger_wsgi.py), так и через персистентный `uvicorn` на приватном Unix-сокете (`chmod 700`) за single-origin proxy, и использует сертификаты Минцифры (`GIGACHAT_CA_BUNDLE`) для `GigaChat API`.

---

## Структура репозитория

```text
yoocfo-agent/
├── backend/
│   ├── app/
│   │   ├── api/            # FastAPI routers: tenants, analytics, obligations, forecast, actions, counterparties, refunds, chat
│   │   ├── finance_engine/ # Exact Decimal analytics, 3-scenario Cash Flow, CashGapDetector, receivables optimizer
│   │   ├── llm/            # GigaChat OAuth2 client, DDS classifier, AI Treasurer advisor with Tool Trace + HITL draft
│   │   ├── mcp_client/     # Streamable HTTP YooKassa MCP client (9/9 tools), capability probe, 54-FZ receipt builder
│   │   ├── memory/         # MemoryProvider protocol, SQLite FTS5 fallback, DAGGER MCP stdio client
│   │   ├── models/         # 12 SQLAlchemy models (ExactDecimal) + Pydantic v2 schemas
│   │   ├── security/       # Fernet vault, HMAC operator sessions, 152-FZ PII masking, deterministic PolicyGuard
│   │   ├── services/       # Cursor sync worker, proactive Cash-Guard + atomic HITL executor, demo bootstrap
│   │   └── yookassa_rest/  # REST /v3/refunds fallback client with Idempotence-Key
│   ├── tests/              # 35 automated tests (PolicyGuard, Decimal, 152-FZ PII, tenant isolation, SSRF, E2E cash-gap)
│   ├── Dockerfile
│   └── passenger_wsgi.py
├── frontend/               # Next.js 15 + React 19 + Tailwind + Recharts (Overview, Forecast, Operations, Calendar, Invoices, Counterparties, AI Chat, Settings, MCP Inspector)
├── docker-compose.yml
├── pyproject.toml
├── .env.example
└── SECURITY.md
```

---

## Безопасность

Модель угроз, 152-ФЗ, защита от Prompt Injection и дорожная карта MVP → Production описаны в [SECURITY.md](SECURITY.md).
