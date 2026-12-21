# Security Specification — AIO Calender MK2

## 1. Data Invariants
- Every user workspace document at `/users/{userId}` can only be read, created, updated, or deleted by the authenticated user whose `request.auth.uid == userId`. Collection listing on `/users` is denied.
- Document ID `userId` must match `^[a-zA-Z0-9_\-]+$` and be 1 to 128 characters.
- Permitted top-level keys in `/users/{userId}` are strictly limited to the 9 active workspace and profile fields: `schedules`, `tasks`, `notifSettings`, `email`, `displayName`, `photoURL`, `uid`, `updatedAt`, and `createdAt`. Unused maps (`settings`, `preferences`, `metadata`) and unused scalar fields (`activeSemester`, `theme`, `status`, `lastLogin`, `name`, `id`) are rejected.
- `schedules` (if present) must be a Map with at most 30 keys (semesters).
- `tasks` (if present) must be a List with at most 500 elements.
- **CEL Iteration Limitation & Client Pairing**: Firestore Security Rules CEL cannot iterate over dynamic-length lists (`tasks`) or dynamic map keys (`schedules`) inside a monolithic `/users/{userId}` document. Top-level types and collection bounds are enforced by `firestore.rules`, while per-slot and per-task field validation/sanitization runs client-side in `web/src/App.jsx` on ingestion and render.
- `notifSettings` (if present) must be a Map restricted strictly to the 6 keys:
  - `classNotifs`: `boolean`
  - `classLeadTime`: `string` in `['5', '10', '15', '20', '30', '45', '60']`
  - `taskNotifs`: `boolean`
  - `taskLeadTime`: `string` in `['15', '60', '1440', '10080']`
  - `taskRepeatFrequency`: `string` in `['once', 'daily', 'hourly']`
  - `vibrateEnabled`: `boolean`
- `email` (if present) must be a `string` (`<= 254` chars) equal to `''` or matching `request.auth.token.email`.
- `displayName` (if present) must be a `string` (`<= 100` chars).
- `photoURL` (if present) must be a `string` (`<= 2048` chars) equal to `''` or matching `^https://.*`.
- `uid` (if present on create, 1–128 chars) must match `request.auth.uid`; once present on a document, `uid` is immutable and cannot be stripped or modified on `update` (including full-document `setDoc` overwrites).
- `updatedAt` (if present) must be a `string` (`<= 50` chars).
- `createdAt` (if present) must be a `timestamp` or ISO 8601 `string` (`<= 50` chars) and is immutable on `update` (cannot be modified, stripped, or retroactively injected).

## 2. The "Dirty Dozen" Payloads
1. **Unauthenticated Write**: `{ "schedules": {}, "tasks": [], "notifSettings": {} }` with `auth = null`.
2. **Unauthenticated Read**: Attempting to read `/users/user_1` with `auth = null`.
3. **Cross-User Read/Write (ID Spoofing)**: User `uid_A` attempting `get` or `set` on `/users/uid_B`.
4. **Shadow Field Injection on Create**: `{ "schedules": {}, "tasks": [], "notifSettings": {}, "isAdmin": true }`.
5. **Shadow Field Injection on Update**: Updating `/users/uid_A` with `{ "role": "superuser" }`.
6. **Type Poisoning on `schedules`**: `{ "schedules": "not-a-map", "tasks": [], "notifSettings": {} }`.
7. **Type Poisoning on `tasks`**: `{ "schedules": {}, "tasks": "not-a-list", "notifSettings": {} }`.
8. **Type Poisoning on `notifSettings`**: `{ "schedules": {}, "tasks": [], "notifSettings": [] }`.
9. **Array Exhaustion on `tasks`**: `{ "tasks": [/* 501 items */] }`.
10. **Map Key Exhaustion on `schedules`**: `{ "schedules": { /* 31 keys */ } }`.
11. **Invalid Document ID Poisoning**: Creating `/users/invalid$id!with@spaces`.
12. **Unauthorized Collection Listing**: Listing `/users` collection to scrape other users' documents.
