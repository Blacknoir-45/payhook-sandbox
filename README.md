# PayHook Sandbox — Full-Stack Payment Gateway & Webhook Simulator

A developer-focused fintech sandbox built with **FastAPI (Python)**, **React (Vite + Tailwind CSS)**, and **SQLAlchemy**.

## Key Engineering Highlights
- **API Key & Secret Provisioning:** Generates hashed test API keys (`SHA-256`) and per-merchant HMAC signing secrets (`whsec_...`).
- **Idempotency Enforcement:** Prevents duplicate charges on network retries via `Idempotency-Key` request headers.
- **HMAC-SHA256 Signed Webhooks:** Dispatches asynchronous payment event payloads with `X-PayHook-Signature` headers and supports manual delivery retries.
- **Built-in Mock Receivers:** Includes `200 OK` and `500 Error` test endpoints for instant webhook verification.
