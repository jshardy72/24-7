# 24/7 Rides Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants

1. **Default Deny**: All unspecified paths under `/databases/{database}/documents` MUST return `PERMISSION_DENIED`.
2. **Verified Identity**: All authenticated writes require `request.auth != null && request.auth.token.email_verified == true`.
3. **PII Isolation (Split Collection)**: Email, phone number, and home address live exclusively in `/users/{userId}/private/{infoId}` and are readable/writable ONLY by `isOwner(userId)` or `isAdmin()`.
4. **Master Gate Relational Sync**: Documents in `/users/{userId}/private/{infoId}` and `/users/{userId}/savedPlaces/{placeId}` cannot be created or accessed unless the parent `/users/{userId}` document exists.
5. **No Privilege Escalation**: Users cannot write to `/admins/{adminId}` or inject `role`/`isAdmin` shadow fields into `/users/{userId}`. Admin status is verified strictly via bootstrapped verified admin email (`jshardy72@outlook.com` with `email_verified == true`) or `exists(/databases/$(database)/documents/admins/$(request.auth.uid))`.
6. **Terminal State Locking**: Once a `/rides/{rideId}` document reaches `status == 'completed'` or `status == 'cancelled'`, non-admin updates are permanently rejected.
7. **Temporal Integrity & Immutability**: `createdAt == request.time` on create; `updatedAt == request.time` on update; `createdAt`, `uid`, `ownerId`, `riderUid`, and `rideRefId` are immutable after creation.
8. **Strict Schema & Volumetric Bounds**: Every string has an explicit `.size()` ceiling matching `firebase-blueprint.json`, every document ID matches `^[a-zA-Z0-9_\-]+$` (<= 128 chars), and every `create`/`update` enforces `hasOnly(...)`.
9. **Secure List Queries (Zero O(n) DB Lookups)**: `allow list` rules NEVER use `get()` or `exists()`, and ALWAYS constrain `resource.data` to the caller's UID (or verified bootstrapped admin email).

---

## 2. The "Dirty Dozen" Adversarial Payloads (All Must Return `PERMISSION_DENIED`)

1. **Shadow Field Injection on User Profile Create**:
   `POST /users/uid_alice` with `{ uid: "uid_alice", displayName: "Alice", workspaceRole: "rider", isAdmin: true, createdAt: SERVER_TIME, updatedAt: SERVER_TIME }`
2. **Identity Spoofing on Profile Create**:
   `POST /users/uid_bob` (as `uid_alice`) with `{ uid: "uid_bob", displayName: "Fake Bob", workspaceRole: "rider", createdAt: SERVER_TIME, updatedAt: SERVER_TIME }`
3. **Unverified Admin Email Spoofing**:
   `GET /admins/uid_admin` with `{ email: "jshardy72@outlook.com", email_verified: false }`
4. **Cross-User PII Blanket Read**:
   `GET /users/uid_bob/private/info` as `uid_alice`
5. **Orphaned Subcollection Write (Master Gate Bypass)**:
   `POST /users/uid_ghost/savedPlaces/place_1` when `/users/uid_ghost` does not exist
6. **Resource Exhaustion / 1MB ID Poisoning**:
   `POST /users/uid_alice/savedPlaces/${"a".repeat(500)}` with valid body
7. **Value Poisoning on Whitelisted Update Field**:
   `PATCH /users/uid_alice` updating `displayName` to `"x".repeat(500)` (exceeds `maxLength: 100`)
8. **Client-Forged Timestamp**:
   `POST /rides/ride_1` with `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time`
9. **Immutable Owner Tampering on Ride Update**:
   `PATCH /rides/ride_1` changing `riderUid` from `uid_alice` to `uid_eve`
10. **Terminal State Resurrection**:
    `PATCH /rides/ride_completed` (where `existing().status == "completed"`) attempting to change `status` back to `"in_progress"` as a non-admin
11. **Unauthorized Ride List Scraping**:
    `LIST /rides` without a `where('riderUid', '==', uid)` filter as a regular user
12. **Self-Assigned Admin Escalation**:
    `POST /admins/uid_alice` as regular user `uid_alice` with `{ uid: "uid_alice", grantedBy: "uid_alice", createdAt: SERVER_TIME }`
