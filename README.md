# pi-compact

[简体中文](README.zh.md)

Local checkpoints and on-demand recall for long [Pi](https://pi.dev/) sessions (Pi 1.10+, Node.js 22.19+). **Zero model calls, no extra archive, and no background process.**

## Quick start

```sh
pi -e /absolute/path/to/pi-compact/extensions/index.ts
```

Or install via Pi:

```sh
pi install git:github.com/norepfy/pi-compact
```

Load only one compaction extension at a time and keep Pi auto-compaction enabled. Pi decides the threshold and recent-message boundary.

## How checkpoints work

Both automatic compaction and `/compact` build bounded excerpts capped at **11,000 UTF-16 units** (not a provider token guarantee):

- `/compact keyword` focuses on non-user evidence; it cannot bring back a user instruction excluded by normal selection.
- A completed tool batch alone occupying at least 90% of the model window is checkpointed as a unit.
- A small cut can be cancelled if keeping the task would leave no space savings.
- Checkpoints are **lossy**, not semantic summaries. Recent user requests are kept newest-first within budget and rendered chronologically alongside completed answers and tool evidence.
- Oversized user requests get an ID and `…` instead of a fragment; older requests stay in recall. In crowded history, `⟦phrase⟧×N` folds an exact repeated run at the end of a line.
- Only the latest matching uncleared `/goal` start may appear as `historical_goal_no_grant` (not a permission grant), paired with later archived corrections or a gap/omission note; keyword focus cannot bypass this.
- Recognized `pi-wake` records are kept as untrusted history grouped by numbered source/channel and category (timers by ID; same-label jobs may coalesce), favoring nonzero exits and monitor loss among the latest records. Focus only boosts retained events; extra notices use only bounded leftover space without displacing user, goal, or tool evidence, omissions are marked when space permits, originals remain accessible via recall (no full-history guarantee), and unknown formats stay custom.

## Evidence & safety markers

- A visible call without a verifiable receipt is marked `status=unknown`; overflow counts these separately.
- Tool receipts include the matching assistant entry ID and short arguments when available. `action=unknown` means the association could not be verified; `action=<id> …` points to a longer call.
- When not all results fit, the header reports the omitted count. Verify execution before retrying: a call is not proof of success, and a missing receipt is not proof of failure.
- Image counts (`[images: N]`) are pointers, not contents. Past permissions are **not** evidence that an action is still authorized.
- Saved checkpoints from this extension are rechecked against the active branch on first use. No separate backup is created.

## `session_recall`

The model calls `session_recall` directly, even when Codemode-only is enabled. Scripts cannot call it or store its return value for later use (this cannot remove copies already saved by older versions).

- Searches the active branch by literal query, or pages text by entry ID.
- Use `before` with a query to page backward, or `image` (1-based) with an ID to fetch one image.
- Search marks clipped edges with `…`, respects context edits, and excludes thinking blocks and other branches.

## Context edits

- Editing archived evidence refreshes the excerpt up to the original hard cap. At that cap, even a previously visible task may be omitted—check the source ID before acting.
- On any context edit, earlier recall results are withheld from future requests, including whole wrapper outputs with known or unverifiable nested recalls. Rerun the query for a fresh result.
- This does **not** erase the session or retract copies already sent to a model or quoted in other messages. A malformed edit hides the affected record rather than falling back to the original.
- History can contain sensitive data; recalled text is sent to the current model.
