# Security Policy — YooCFO Agent

## 1. Zero Secret Exposure
- All credentials (`YOOKASSA_MCP_TOKEN`, `YOOKASSA_SECRET_KEY`, `GIGACHAT_AUTH_KEY`, `APP_ENCRYPTION_KEY`, `OPERATOR_SESSION_SECRET`) are stored exclusively in local environment variables (`.env`, excluded via `.gitignore`).
- Per-tenant tokens in the database are encrypted at rest with `Fernet` (`cryptography.fernet`) using `APP_ENCRYPTION_KEY`.
- Secrets and `Authorization` headers are strictly stripped from `mcp_audit_log`, REST API responses, LLM prompts, UI views (masked display), and cognitive memory (`DAGGER` / `SQLite FTS`).

## 2. 152-FZ PII Masking & Indirect Prompt Injection Defense
Before any external payment `description` is sent to an LLM (`GigaChat`), 4 barriers apply:
1. **PII Masking (`backend/app/security/pii.py`):** phone numbers, emails, card-like digit sequences, and personal data patterns are replaced with `<PHONE>`, `<EMAIL>`, `<CARD>`.
2. **Control-character sanitization & length cap.**
3. **XML data isolation:** external strings are wrapped in `<untrusted_payment_description id="...">...</untrusted_payment_description>` with system instructions treating them strictly as raw data.
4. **Immutable server-side `draft_id`:** LLM outputs are parsed into strict Pydantic v2 schemas and never directly executed; HITL execution reads parameters strictly from the persisted, `PolicyGuard`-validated `draft_id` and re-validates before calling MCP YooKassa.

## 3. Deterministic PolicyGuard (`HTTP 422`) & Atomic HITL Execution
Every write action (`create_invoice`, `create_payment`, `create_refund`, `recurring_charge`) passes 7 deterministic checks:
- `POLICY_DESC_TOO_LONG` (`1..128` chars)
- `POLICY_EXPIRES_OUT_OF_RANGE` (`+1h .. +29d 23h`)
- `POLICY_MAX_DISCOUNT_EXCEEDED` (`<= tenant.max_discount_pct`)
- `POLICY_AMOUNT_OUT_OF_BOUNDS` (`1.00 .. tenant.max_single_action_amount`)
- `POLICY_DUPLICATE_ACTIVE_ACTION` (`dedup_key` anti-duplicate)
- `POLICY_HITL_APPROVAL_REQUIRED` (verified server-side HMAC session + explicit `confirm=true`)
- `POLICY_REFUND_EXCEEDS_AVAILABLE` (`refund <= paid - already_refunded`)
- Plus `POLICY_RECEIPT_CUSTOMER_REQUIRED` when 54-FZ receipts are enabled and no customer email/phone or fallback is available.

Before executing any MCP write tool, `action_items.execution_status` transitions atomically `queued -> executing` in the database to prevent duplicate execution on retries.

## 4. Honest MVP vs Production Security Roadmap
- **Hackathon MVP:** HMAC-signed operator session (`X-Operator-Session`) deriving `approved_by` server-side with `tenant_id` ownership checks against IDOR, per-tenant rate limiting, `Fernet` vault, and Russian Trusted Root CA bundle (`GIGACHAT_CA_BUNDLE`) in production deployments.
- **Production Integrator Deployment:** OAuth2/OIDC with RBAC (`viewer`, `cfo_approver`, `admin`), 2FA for refunds/recurring charges, and KMS / HashiCorp Vault envelope encryption with key rotation.
