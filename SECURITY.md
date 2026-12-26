# Security Policy

## Supported Versions

Security updates are provided for the latest release of the AVATEAM Community Edition `1.x` line:

| Version | Supported |
| --- | --- |
| `1.x` (latest) | Yes |
| `< 1.0.0` | No |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, pull requests, or discussions.**

Instead, report vulnerabilities privately through **GitHub Security Advisories** (**Security** tab -> **Advisories** -> **Report a vulnerability** in this repository).

Please include as much of the following as possible:

- Affected component, endpoint, or MCP tool
- Exact version or commit SHA
- Step-by-step reproduction instructions or a minimal proof of concept
- Expected security impact (e.g., cross-tenant leak, auth bypass, privilege escalation, SSRF, XSS, RCE)
- Suggested remediation (optional)

### Response Targets

- **Acknowledgement:** within 48 hours
- **Initial triage & severity assessment:** within 5 business days
- **Coordinated disclosure:** we work with reporters to ship a fix and publish a Security Advisory with credit (if desired) before public details are released

## Built-In Security Architecture

AVATEAM is designed with defense-in-depth and fail-closed defaults for production deployments:

- **PostgreSQL 16 Row-Level Security (RLS):** Application queries run through the non-superuser, `NOBYPASSRLS` role `avateam_app`. Every HTTP request and background job binds `app.current_account` via `AsyncLocalStorage` (`runWithAccount`). Outside an explicit account context in production, checkout fails closed to account `0` (zero rows visible). The elevated pool (`DATABASE_URL`) is reserved strictly for migrations and pre-authentication login lookup.
- **Fail-Closed Production Startup:** When `NODE_ENV=production`, the server refuses to boot if `DATABASE_URL`, `APP_DATABASE_URL`, or `APP_ENCRYPTION_KEY` are unset (default development credentials are rejected). Inbound webhook endpoints return `503 Service Unavailable` when `INBOUND_WEBHOOK_SECRET` (or provider-specific signing tokens) are not configured.
- **Encryption at Rest (AES-256-GCM):** Stored external credentials (such as IMAP/SMTP mailbox passwords and OAuth tokens) are encrypted using authenticated AES-256-GCM (`enc:v1:<iv>:<tag>:<ciphertext>`) keyed by `APP_ENCRYPTION_KEY` (32-byte hex key or `scrypt`-derived key).
- **Password Hashing & 2FA:** Passwords are hashed with Node.js `crypto.scrypt` (`N=65536`, `r=8`, `p=1`), verified with `timingSafeEqual`, and transparently re-hashed on login when parameters upgrade. Personal TOTP two-factor authentication (RFC 6238) is included in Community Edition.
- **SSRF Protection:** Outbound HTTP requests (webhooks, user-configured mail/CalDAV hosts) validate hostnames against IPv4 and IPv6 private, loopback, link-local, and multicast blocklists (`apps/api/src/security/outbound-http.ts`), pin the resolved public IP at connect time to prevent DNS rebinding, and disable automatic redirects.
- **Input & Output Hardening:**
  - All API and MCP inputs are validated with Zod schemas and bounded array limits (`bounded-array.ts`).
  - All SQL queries use parameterized bindings (`$1`, `$2`, ...).
  - Rich HTML content (wiki pages, record descriptions, emails) is sanitized server-side with `sanitize-html` and client-side with `DOMPurify`.
  - Wiki pages include automatic secret detection that hides pages if an API token or private key is accidentally pasted.
  - Content-addressed file storage (`FILES_DIR`) hashes uploads with SHA-256 and enforces strict path-containment checks against directory traversal.
- **MCP Agent Guardrails:** Public JSON-RPC (`POST /api/mcp`) is IP rate-limited, requires scoped expiring API keys (never `owner` role), enforces per-key tool allowlists, defaults destructive bulk tools to `dry_run=true`, and supports 24-hour `idempotencyKey` replay protection.
- **HTTP Headers & Log Redaction:** Helmet security headers, `express-rate-limit`, login brute-force guards, and structured Pino log redaction (`log-redact.ts`) prevent tokens, cookies, and passwords from leaking into logs.
- **Patched Node.js Runtime Gate:** Runtime metadata verifies patched Node.js LTS releases (`>=22.23.5`, `>=24.22.3`, or `>=26.13.1`).
