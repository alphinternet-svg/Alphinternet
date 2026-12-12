# Employee authentication and network deployment

Employee administration uses database-backed employee credentials and opaque server-side sessions. Customer portal sign-in remains separate and is not wired to employee sessions.

## Network layout

Deploy the application in this order:

1. **Firewall:** expose HTTPS at the reverse proxy only. Permit the backend listener only from the reverse proxy and approved private/VPN networks. Permit PostgreSQL only from the backend network; never expose the database listener publicly.
2. **VPN:** provide employee access to the internal application through the company VPN. Add the VPN address ranges to `VPN_NETWORKS`.
3. **Reverse proxy:** terminate TLS, discard client-supplied forwarding headers, and set its own `X-Forwarded-For` and `X-Forwarded-Proto` headers. Configure the proxy's source ranges in `TRUSTED_PROXY_CIDRS`; the backend trusts forwarded client addresses only from those proxies.
4. **Backend network policy:** in production set `NETWORK_ACCESS_ENABLED=true`, configure `TRUSTED_PROXY_CIDRS`, and configure at least one CIDR in `TRUSTED_NETWORKS` or `VPN_NETWORKS`. Production startup rejects missing proxy/network ranges and local development origins. Requests outside the allowed networks are denied and audited. CIDRs are configuration placeholders, not a source of truth for firewall policy.
5. **Application authentication:** configure `AUTH_ALLOWED_ORIGINS` as a comma-separated exact origin allowlist. Browser authentication uses an `HttpOnly`, `SameSite=Lax`, `Secure`-in-production cookie and a session token whose SHA-256 hash is stored in PostgreSQL.
6. **Attendance evidence:** set `ATTENDANCE_OFFICE_IP_CIDRS` to comma-separated office CIDRs for office-IP check-in. IP-based attendance is denied when no configured office range matches; mobile check-in requires latitude and longitude. This setting is an application attendance rule, not a replacement for firewall or general network access policy.

The frontend and API should use the same site (for example, separate `app.example` and `api.example` subdomains) so the `SameSite=Lax` employee session cookie is sent with API requests. Production builds default to the same-origin `/api/v1` path; set the build-time `VITE_API_BASE_URL` to an API URL ending in `/api/v1` when the API is hosted on another origin. Development defaults to `http://localhost:4000/api/v1`.

Do not configure broad proxy trust such as `*`, `0.0.0.0/0`, or `::/0`. The reverse proxy must overwrite forwarded headers rather than append untrusted client values.

## Provision the initial employee administrator

Apply the additive migration and generate Prisma Client before provisioning:

```powershell
cd backend
npx prisma migrate deploy
npx prisma generate
npm run auth:bootstrap-admin
```

Run the bootstrap command interactively. It requests an existing active employee business ID and a password (masked on input), creates or synchronizes the `SYSTEM_ADMIN` role and API permission catalog, sets the employee password hash, revokes any old sessions, and writes an audit record. Passwords are not accepted as command-line arguments or stored in environment files. Do not seed demo identities into production.

The bootstrap command rejects employees that are inactive, terminated, revoked, or linked to a disabled user. It does not activate an employee or clear access revocations. Ordinary employee accounts require an administrator to provision their credential securely; no default password is created.

## API and frontend boundaries

Employee, customer, lead, ticket, communication, inventory, billing, website, and audit APIs require an employee session and the matching effective permission. The backend checks permissions on every request; hiding navigation entries in the admin UI is only a convenience and is not an authorization boundary.

`/login` remains the separate customer-facing mock sign-in. Employee administration uses `/employee-login`; it sends credentials only to the employee authentication API. The NOC, selected employee, billing, customer, ticket, website campaign/offer, procurement, fiber plant, and customer self-service screens use database-backed APIs. The live operations snapshot reports current API counts and is not a historical analytics or financial forecasting system. Other admin workspaces without a production data source remain explicitly unavailable in production; development-only mock workspaces are labeled as demo data.

## Operational notes

- Keep `DATABASE_URL` and production network ranges in the deployment secret/configuration system.
- Use a high-entropy, unique employee password of at least 12 characters. The bcrypt implementation accepts at most 72 UTF-8 bytes.
- Set `SESSION_TTL_HOURS` between 1 and 24 and `BCRYPT_ROUNDS` between 10 and 15 according to measured production capacity.
- Employee deactivation and termination revoke current sessions and disable operational access. Logout revokes the current server-side session; logout-all revokes every session for that employee.
- MFA, employee password recovery, VPN provisioning, corporate firewall administration, and production identity federation remain separate work. Employee password reset and MFA email delivery are not enabled by this deployment. Configure an approved corporate identity provider before treating employee login as federated SSO.
