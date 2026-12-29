<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="assets/pi-compact.svg" width="96" height="96" alt="pi-compact"></a>
</p>

<h1 align="center">pi-compact</h1>

<p align="center">
  <a href="README.zh.md">简体中文</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a>
</p>

Local checkpoints and on-demand branch recall for long [Pi](https://pi.dev/) sessions—**zero model calls, no extra archive, and no background process.**

Requires Pi 1.10+ and Node.js 22.19+.

## Quick start

```sh
pi install git:github.com/norepfy/pi-compact
```

This is the Git source used by `pibuff`. The npm alternative (`pi install npm:pi-buff-compact`) at 0.2.10 does not include preservation of routed corrections across compaction. Use the same source globally and in projects. Before switching sources, remove the old one first in its original scope (`pi remove npm:pi-buff-compact` or `pi remove git:github.com/norepfy/pi-compact`).

Or load a local checkout directly:

```sh
pi -e /absolute/path/to/pi-compact/extensions/index.ts
```

Load only one compaction extension at a time and keep Pi auto-compaction enabled (Pi sets the threshold and recent-message boundary). Run `/compact` manually, or `/compact <keyword>` to focus on non-user evidence.

## Evidence & safety markers

Checkpoints are **lossy**, bounded excerpts capped at **11,000 UTF-16 units** (not a provider token guarantee).

- `status=unknown` — visible call without a verifiable receipt (counted separately on overflow).
- `action=unknown` / `action=<id> …` — receipt whose assistant call link could not be verified, or points to a longer call.
- When space is tight, the summary favors varied result formats without relying on specific status phrases. Omitted tool results are counted in the header. Verify before retrying: a call does not prove success, and a missing receipt does not prove failure.
- `[images: N]` — pointer only. Images in user requests are marked as omitted; check the originals before acting. An attachment alone does not hide the earlier task. Past permissions are **not** evidence an action is still authorized.
- Saved checkpoints from this extension are rechecked against the active branch on first use. No separate backup is created.

## `session_recall`

The model calls `session_recall` directly, even when Codemode-only is enabled. Scripts cannot call it or store its return value (cannot remove copies saved by older versions).

- Search the active branch by literal `query`, ranked whitespace-separated `search` keywords (case-insensitive substrings, partial matches, no cursor), or page text by entry ID.
- Pair `before` with a query to page backward, or `image` (1-based) with an ID to fetch one image.
- `id` + `trace: true` (exclusive): one verified call-result hop, up to 4 pairs as short quotes (does not imply success).
- Marks clipped edges with `…`, respects context edits, and excludes thinking blocks and other branches.

## Context edits

- Editing archived evidence refreshes the excerpt up to the original hard cap; at that cap, even a previously visible task may be omitted—check the source ID before acting.
- Any context edit withholds earlier recall results from future requests (including wrapper outputs with known or unverifiable nested recalls). Rerun the query for fresh text.
- Does **not** erase the session file or retract text already sent to a model or quoted elsewhere. If a replacement is damaged, the checkpoint marks the gap and keeps unrelated evidence. It never restores the original or a superseded version.
- History may contain sensitive data; recalled text is sent to the current model.

<details>
<summary>Checkpoint selection details</summary>

- `/compact <keyword>` focuses on non-user evidence and cannot restore a user instruction excluded by normal selection.
- Recent user requests are kept newest-first within budget and rendered chronologically with completed answers and tool evidence.
- Spare space can hold whole short tool results from earlier retained turns. If they compete for space, the latest actual user request after the cut can change which ones are shown. This local recheck adds no model call, but can increase input tokens and reduce prefix-cache reuse. It never rewrites the saved checkpoint.
- A completed tool batch using ≥90% of the model window is checkpointed as a unit. Small cuts may be cancelled if keeping the task leaves no space savings.
- Oversized user requests keep an ID and `…` instead of a fragment; older requests remain in recall. In crowded history, `⟦phrase⟧×N` folds an exact repeated run at line end.
- Only the latest uncleared objective can appear as `historical_goal_no_grant`. It grants no permission. If later corrections do not fit, the checkpoint omits the objective or shows a gap, even during keyword focus.
- Routed instructions share the chronological user-request budget, including corrections. A missing instruction leaves a gap. Events such as peer reviews and job exits use only bounded spare space. Failures, interrupted or unknown results, and answers outrank routine progress. Focus can boost a current event, not resurrect a superseded one. Check omitted details with recall.

</details>

<details>
<summary>Optional history hints for other extensions</summary>

Write these JSON objects to a custom message's `details.history`. They survive reload without the producer. No event subscription is required and the hints never grant permission.

- `{kind:"request"}`: external user input. `{kind:"control"}`: exclude from the checkpoint, not recall.
- `{kind:"objective", id}`: repeat the same fresh nonempty ID in a preceding custom entry's `data.history` with the same `customType`. Only the latest pair counts. A marker without an ID clears it.
- `{kind:"events", items:[{key,state,start,end,time?}]}`: each item points to a nonempty, ordered, non-overlapping UTF-16 range `[start,end)` of the message string. Use a producer-namespaced grouping key (1–256 units) and state `progress`, `instruction` (routed input, kept in order without deduplication), `request` (event only), `result`, `failure`, `interrupted` or `unknown`. For events, newest per key wins (epoch milliseconds when both known, otherwise delivery order). Use different keys for independent results. Invalid batches and edited event text stay ordinary custom content. No text is read from the hints.

</details>
