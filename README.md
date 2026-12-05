# YooCFO Agent

**Мультитенантный AI-казначей и агент защиты от кассовых разрывов для бизнеса на ЮKassa** *(Трек 2 — «Интегратор»)*

> Подключите любого клиента ЮKassa за 60 секунд без разработки — сервис автоматически соберёт ДДС, предскажет кассовый разрыв на 7/14/30 дней, подберёт план возврата выручки (`Cash-Guard` + дожим технических отказов карт на СБП) и безопасно исполнит платежи, счета с чеками 54-ФЗ и возвраты через **MCP ЮKassa** с подтверждением человеком (**HITL**) и **PolicyGuard**.

---

## Архитектура

```mermaid
flowchart LR
    UI["Next.js Dashboard + Live MCP Inspector"] --> API["FastAPI (/api/v1)"]
    API --> PG["PolicyGuard (7 правил HTTP 422) + HMAC HITL (immutable draft_id)"]
    API --> FE["Decimal Finance Engine (ДДС + 3-сценарный Cash Flow)"]
    API --> CG["Cash-Guard Worker (Payment Recovery: 3d_secure_failed/card_expired -> СБП)"]
    API --> PII["PII Masking 152-ФЗ + XML Isolation"] --> LLM["GigaChat LLM"]
    API --> MEM["MemoryProvider (DAGGER MCP / SQLite FTS5 fallback)"]
    PG --> YK["YooKassa MCP Client (9/9 tools, Streamable HTTP + 54-FZ receipt)"]
    API --> DB[("SQLite / PostgreSQL + Fernet Vault")]
```

### Инженерные инварианты
- **Детерминированная финансовая арифметика (`Decimal`):** все суммы, скидки и прогнозы считаются в `Decimal` (`ROUND_HALF_UP`), LLM никогда не выполняет вычисления денег.
- **Граница автономности:** фоновый мониторинг, синк, классификация ДДС, поиск кассовых разрывов/отказов и сборка черновиков — **автономно**; любые денежные операции — строго после **HITL-подтверждения** по неизменяемому `draft_id` и 7 проверок `PolicyGuard`.
- **Защита секретов и 152-ФЗ:** токены тенантов зашифрованы `Fernet`, ПДн маскируются до отправки в LLM (`pii.py`), внешние тексты платежей изолируются от Prompt Injection.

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
| `create_payment` | Дожим отменённой карточной оплаты альтернативной ссылкой СБП + автоплатежи (`save_payment_method`/`payment_method_id`) с `receipt` |
| `create_refund` | Нативный полный/частичный возврат с чеком возврата по HITL + `PolicyGuard` |
| `get_receipts` | Контроль фискализации чеков 54-ФЗ по `payment_id` и `refund_id` |

---

## Подключение нового клиента без разработки (60 секунд)

Новому мерчанту не нужны правки кода — через UI-мастер **«+ Подключить новую кассу»** (`POST /api/v1/tenants`) задаются только настройки:
1. Название магазина, отраслевой пресет и часовой пояс (`Europe/Moscow` и др.).
2. `ShopID`, URL MCP (`https://mcp.yookassa.ru/hackathon` или `https://mcp.yookassa.ru`) и `YOOKASSA_MCP_TOKEN` (проверяется через `probe-mcp`, шифруется `Fernet`).
3. Параметры чеков 54-ФЗ (`send_receipts`, СНО `tax_system_code`, ставка НДС `default_vat_code`, `fallback_receipt_email`).
4. Стартовый остаток на счёте, регулярные обязательства (ФОТ, аренда, налоги), неснижаемый резерв и лимиты `PolicyGuard` (`max_discount_pct`, `max_single_action_amount`).

---

## Быстрый запуск (для жюри — без внешней настройки, `MEMORY_BACKEND=sqlite`)

### 1. Локальный запуск Backend
```bash
cp .env.example .env
# Заполните APP_ENCRYPTION_KEY, OPERATOR_SESSION_SECRET, YOOKASSA_MCP_TOKEN и GIGACHAT_AUTH_KEY
uv venv && uv pip install -e ".[dev]"
uv run uvicorn app.main:app --app-dir backend --reload --port 8000
```

### 2. Локальный запуск Frontend
```bash
cd frontend
npm install
npm run dev
```

### 3. Docker Compose
```bash
docker compose up --build
```

### 4. Проверка качества кода и тестов
```bash
uv run pytest
uv run ruff check .
uv run mypy
```

---

## Безопасность

Подробная модель угроз, политика 152-ФЗ и разделение MVP vs Production описаны в [SECURITY.md](SECURITY.md).
