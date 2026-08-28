# Moderation Queue

TOS enforcement for user-generated content: fans report, admins triage and
decide, creators are told when their content is taken down, and every action
is auditable. ML auto-moderation is out of scope.

## Roles

| Action | Endpoint | Who |
| --- | --- | --- |
| Report content/user | `POST /v1/moderation/flags` | any authenticated user |
| List / filter the queue | `GET /v1/moderation/flags?status=&content_type=&content_id=&cursor=&limit=` | admin |
| Flag detail (incl. evidence) | `GET /v1/moderation/flags/:id` | admin |
| Decide (and hide/restore) | `PATCH /v1/moderation/flags/:id/review` | admin |
| Per-flag audit trail | `GET /v1/moderation/flags/:id/audit` | admin |
| Queue SLA metrics | `GET /v1/moderation/sla` | admin |

Admin endpoints are gated by `@Roles(ADMIN)` + `RolesGuard`; a non-admin
principal gets `403` and never reaches the service.

## Evidence storage

`createFlag` persists a `moderation_flags.evidence` JSON blob so review and
audit survive later edits or takedown:

- `reporter_urls` / `reporter_note` — supplied by the reporting fan
  (`evidence_urls[]`, `evidence_note` on the create DTO).
- `snapshot` — server-captured copy of the content at report time. For posts
  this is `{ id, title, content, authorId, isPublished, isPremium, createdAt }`
  via `PostsService.getModerationSnapshot` (reads through soft-deletes).
- `captured_at` — ISO timestamp of the snapshot.

A snapshot lookup failure is swallowed — the flag is still created.

## Deciding a flag

`PATCH /flags/:id/review` takes `{ status, admin_notes?, takedown? }`:

- `status` moves the flag through `approved` / `rejected` / `under_review` and
  resets the SLA queue clock. Always writes both the per-flag
  `moderation_audit_logs` row and the global admin audit log
  (`moderation.flag_reviewed`).
- `takedown: true` → hide the reported content and notify the creator.
- `takedown: false` → restore content a previous review of this flag hid.
- `takedown` omitted → content visibility is left untouched.

Only **posts** support takedown today; requesting it for a comment/user flag
returns `400`. The hook point is `ModerationService.applyTakedown`.

### What a post takedown does

1. `PostsService.applyModerationTakedown` sets `moderationStatus = 'hidden'`,
   `moderationHiddenAt`, `moderationFlagId`, and writes a `post_audit_logs`
   row (`moderation_hidden` / `moderation_unhidden`). No author check — it is
   only reachable from the admin flow — and it is reversible.
2. The flag records `takedown_at` / `takedown_by`.
3. Admin audit log entry `moderation.content_takedown` (or
   `moderation.content_restored`).
4. The creator gets a `SYSTEM` notification with `metadata` linking back to
   the flag. A notification failure is logged but does **not** roll back the
   takedown.

Re-hiding an already-hidden post (or restoring a visible one) is a no-op:
no duplicate audit row, no duplicate notification.

### Public visibility of hidden posts

| Path | Behaviour |
| --- | --- |
| `GET /v1/posts/:id` | `410 Gone` |
| `GET /v1/posts` | excluded |
| `GET /v1/posts/author/:id` | excluded |
| `GET /v1/feed` (via `PostsService.findFeed`) | excluded |

## Out of scope

- ML / automated moderation.
- Takedown for comments and users (structure is in place; `applyTakedown`
  currently rejects non-post content).
- Creator-facing appeal workflow (the takedown notification references it).
