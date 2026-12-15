# Security Specification & Payload-First TDD — Jio Vantage

## 1. Data Invariants
1. **Verified Identity Gate**: Every read and write requires an authenticated user with `request.auth.token.email_verified == true`.
2. **Role-Based & Scope-Scoped Access Control (RBAC)**:
   - Workspace access is governed by bootstrap admins and the email-keyed `/accessGrants/{emailId}` collection (lowercased canonical email document ID).
   - Non-admin users can only `get` their own `/accessGrants/{userEmail}` document and can NEVER `list` `/accessGrants` (strict PII isolation).
   - Only verified Admins can create, update, list, or delete `/accessGrants/{emailId}`, `/harvestScopes`, `/gateRules`, and `/customSources`.
   - Active granted users (`isActive == true`, `canView == true`) can view and query shared workspace scopes, leads, pipeline runs, contacts, gate rules, and custom sources ONLY for `allScopes == true` or `scopeId in allowedScopeIds`.
   - Active granted users with `canRun == true` on an allowed scope can execute pipelines (`create` new `pipelineRuns`, `leads`, and subcollections with `ownerId == request.auth.uid`, and `update` running pipelines or existing leads inside that permitted scope without changing `ownerId` or `scopeId`).
3. **Master Gate Relational Integrity**: Subcollections under `/leads/{leadId}/*` and `/pipelineRuns/{runId}/auditEntries/*` verify parent document existence and scope authorization via `get()`.
4. **No Secret Persistence**: `dailyConfigs` strictly allowlists non-secret fields (`fallbackEnabled`, `fallbackProvider`, `fallbackModel`, etc.) via `hasOnly()`; any shadow API key field is rejected at the rule layer.
5. **Temporal & Terminal Integrity**: `createdAt` must equal `request.time` on creation and is immutable on update; `updatedAt` must equal `request.time` on updates. Once a `pipelineRuns` document reaches a terminal status (`completed`, `failed`, `aborted`), non-admin updates are denied.
6. **Outbound SSRF Defense**: Server-side discovery and crawling routes resolve DNS and reject loopback, link-local, RFC1918 private, CGNAT, multicast, and IPv6 unique-local ranges.

## 2. Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unverified Email Admin Spoof**: `auth.token.email = "adashutosh@gmail.com"`, `email_verified = false` attempting to read `/leads/{leadId}` or `/accessGrants`.
2. **Self-Privilege Escalation**: Non-admin user attempting to create or update `/accessGrants/{theirEmail}` with `role: "admin"` or `canRun: true`.
3. **Grant Directory Scraping (PII Leak)**: Non-admin user attempting to `list` `/accessGrants` or `get` `/accessGrants/{colleagueEmail}`.
4. **Revoked User Access**: User with `/accessGrants/{email}` where `isActive: false` attempting to read `/leads` or `/harvestScopes`.
5. **View-Only Run Attempt**: User with `canView: true, canRun: false` attempting to create `/pipelineRuns/run_1` or `/leads/lead_1`.
6. **Cross-Scope Query Escape**: Scoped user with `allScopes: false, allowedScopeIds: ["scope_a"]` attempting to list `/leads` without a scope filter or with `where('scopeId', '==', 'scope_b')`.
7. **Scope Hijack on Lead Update**: Operator with `canRun: true` on `scope_a` attempting to update `/leads/lead_1` to change `ownerId` or `scopeId`.
8. **Shadow Secret Injection**: Writing `fallbackApiKey: "AIzaSecret"` into `/dailyConfigs/{uid}`.
9. **Path ID Poisoning**: Creating `/leads/../../etc/passwd` or `/accessGrants/not-an-email`.
10. **Orphaned Subcollection Write**: Creating `/leads/nonexistent_lead/contacts/c1` without an existing parent `/leads/nonexistent_lead`.
11. **Terminal Pipeline Run Tampering**: Updating `/pipelineRuns/run_1` when `existing().status == "completed"` as a non-admin.
12. **Denial-of-Wallet Oversized String / Unbounded Array / Forged Timestamp**: Oversized strings, arrays exceeding cap, or `createdAt != request.time`.
