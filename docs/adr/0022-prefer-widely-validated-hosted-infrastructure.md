# Prefer Widely Validated Hosted Infrastructure

Production uses hosted PostgreSQL on Supabase and one Linux VPS for the paired Server, Worker, and Web behind a TLS reverse proxy, and not an operator-owned database host. A database on the same VPS would lose the novel at host loss until StoryOS owned a physical backup chain, and it would make the operator the database administrator. The vendor supplies only the PostgreSQL service: its Auth, Realtime, Storage, and PostgREST products are not part of StoryOS, and it is never a domain authority.

## Considered options

- Production Web on Vercel. Rejected, because a second Web origin moves cookie issuance, CSP, and admission away from the Server, and the exact-dist tests would stop proving the bytes that the Server serves.
