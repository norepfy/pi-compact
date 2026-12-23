# pi-compact

Local checkpoints for long Pi sessions (Pi 1.10+, Node 22.19+). No model calls, additional archive, or background process.

```sh
pi -e /absolute/path/to/pi-compact/extensions/index.ts
```

Load one compaction extension at a time. Keep Pi auto-compaction enabled. Pi chooses the threshold and recent-message boundary. Both automatic compaction and `/compact` use bounded excerpts (at most 11,000 UTF-16 units, not a provider token guarantee). `/compact keyword` focuses on non-user evidence; it cannot bring back a user instruction excluded by normal selection. A completed tool batch alone using at least 90% of the model window is checkpointed as a unit.

The excerpts are **lossy**, not a semantic summary. They keep recent requests newest-first within budget and display them in chronological order alongside completed answers and tool evidence. A user request too large to fit gets an ID and `…` rather than a fragment; older requests stay in recall. In crowded history `⟦phrase⟧×N` represents an exact run at the end of a line. Tool receipts include the matching assistant entry ID and short arguments when available. `action=unknown` means the association could not be verified; `action=<id> …` points to a longer call. When results do not all fit, the header counts missing tool results. Verify execution before retrying: a call is not proof of success, and a missing receipt is not proof of failure. Image counts are pointers, not the contents. This is heuristic: a past permission is not evidence that an action is still authorized. Preserve the Pi session: `session_recall` searches its active branch by literal query or returns paged text by entry ID. Use `before` with a query to page back, or `image` (1-based) with an ID for one image. Recall respects context edits and excludes thinking blocks and other branches. A malformed edit hides the affected record rather than falling back to its original. Saved checkpoints from this extension are rechecked against the branch on first use. No separate backup is created. History can contain sensitive data; recalled text goes to the current model.
