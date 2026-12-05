# Security Policy — YooCFO Agent

## 1. Zero Secret Exposure
- All credentials (`YOOKASSA_MCP_TOKEN`, `YOOKASSA_SECRET_KEY`, `GIGACHAT_AUTH_KEY`, `APP_ENCRYPTION_KEY`, `OPERATOR_SESSION_SECRET`) are stored exclusively in environment variables (`.env`, strictly excluded via `.gitignore`).
- Per-tenant MCP and REST credentials in SQLite/PostgreSQL are encrypted at rest with `Fernet` (`cryptography.fernet`) using `APP_ENCRYPTION_KEY`.
- Secrets and `Authorization` headers are strictly redacted from `mcp_audit_log`, REST API responses (masked display only), LLM prompts, UI views, and cognitive memory (`SQLite FTS5` / `DAGGER MCP`). Verified automatically by `test_strict_multi_tenant_api_isolation_and_zero_secret_leaks`.

## 2. 152-FZ PII Masking & Indirect Prompt Injection Defense
Before any external payment `description` or user chat message is sent to an LLM (`GigaChat`), 4 barriers apply:
1. **PII Masking (`backend/app/security/pii.py`):** emails, payment card numbers, phone numbers, and INN identifiers are replaced with `<EMAIL>`, `<CARD>`, `<PHONE>`, `<INN>`.
2. **Control-character sanitization & length cap.**
3. **XML data isolation:** external payment strings are HTML-escaped and wrapped in `<untrusted_payment_description id="...">...</untrusted_payment_description>` with system instructions treating them strictly as untrusted data.
4. **Immutable server-side `draft_id`:** LLM outputs are parsed into strict Pydantic v2 schemas and never directly executed; HITL execution reads parameters strictly from the persisted, `PolicyGuard`-validated `ActionItem` (`draft_id`) and re-validates before calling MCP YooKassa.

## 3. Deterministic PolicyGuard (`HTTP 422`) & Atomic HITL Execution
Every write action (`create_invoice`, `create_payment`, `create_refund`, `recurring_charge`) passes deterministic checks before any money-moving MCP call:
- `POLICY_DESC_TOO_LONG` (`1..128` chars)
- `POLICY_EXPIRES_OUT_OF_RANGE` (`+1h .. +29d 23h`)
- `POLICY_MAX_DISCOUNT_EXCEEDED` (`<= tenant.max_discount_pct`)
- `POLICY_AMOUNT_OUT_OF_BOUNDS` (`1.00 .. tenant.max_single_action_amount`)
- `POLICY_DUPLICATE_ACTIVE_ACTION` (`dedup_key` anti-duplicate guard)
- `POLICY_HITL_APPROVAL_REQUIRED` (server-verified HMAC operator session `X-Operator-Session` + explicit `confirm=true`)
- `POLICY_REFUND_EXCEEDS_AVAILABLE` (`refund <= paid - already_refunded`)
- `POLICY_CRITICAL_OBLIGATION_LOCKED` (prevents moving or deleting unpaid critical payroll/tax obligations)
- `POLICY_RECEIPT_CUSTOMER_REQUIRED` (enforces 54-FZ customer email/phone or tenant fallback when receipts are enabled)
- `POLICY_UNRECOVERABLE_CANCEL_REASON` (blocks auto-recovery SBP links for `insufficient_funds` declines)

Before executing any MCP write tool, `action_items.execution_status` transitions atomically `queued -> executing` in the database to prevent double-execution on concurrent clicks or retries.

## 4. Multi-Tenant Isolation, SSRF Allowlist & CORS Hardening
- Every SQL query, memory namespace (`workspace_path`), and mutation route is scoped strictly by `tenant_id`.
- HMAC operator session tokens (`X-Operator-Session`) bind `operator_name` and `tenant_id` fail-closed; presenting Tenant A's token or a wildcard `tid=None` token against Tenant B's HITL endpoint returns `HTTP 401`.
- Outbound `mcp_url` and `gigachat_base_url` endpoints are validated against strict HTTPS host allowlists (`ALLOWED_MCP_HOSTS`, `ALLOWED_GIGACHAT_HOSTS`) with redirects disabled to prevent SSRF and bearer token exfiltration.
- CORS restricts origins explicitly (`CORS_ALLOWED_ORIGINS`, `allow_credentials=False`) and never exposes `Access-Control-Allow-Origin: *` with credentials.
- Cross-tenant resource IDs return `HTTP 404`.

## 5. Honest MVP vs Production Security Roadmap
- **Hackathon MVP:** HMAC-signed operator sessions (`X-Operator-Session`) deriving `approved_by` server-side, strict `tenant_id` scoping against IDOR, `Fernet` credential vault, Russian Trusted Root CA bundle (`GIGACHAT_CA_BUNDLE`) in production deployments (`https://yoocfo.dagger.su/`), and `.env` stored outside webroot (`chmod 600`).
- **Production Integrator Deployment:** OAuth2/OIDC SSO with RBAC (`viewer`, `cfo_approver`, `admin`), 2FA for refunds/recurring charges, Redis distributed rate limiting, and KMS / HashiCorp Vault envelope encryption with automated key rotation.
