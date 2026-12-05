# Handoff triage

1. Open the mission board with `show_board()` and read the pending and blocked rows.
2. Read the recent activity with `timeline(view: "recent")` and note the stalled handoff id.
3. Read the record ledger with `record(list: true)` and match the board row to its record.
4. Complete a delivered handoff with `handoff(completeHandoff: "the board handoff id", result: "the delivered result")`; the recipient or `@analyst` performs this step.
5. Revert an accepted handoff with `handoff(undo: "the accepted handoff id")`; the sender or `@analyst` performs this step.
6. Reassign a stalled handoff with `handoff(rescue: "the stalled handoff id", to: "@the chosen target", context: "continue from the checkpoint")`; `@analyst` performs this step on an accepted or paused handoff, and the target is a role other than tawa.
7. Record the triage outcome with `record(type: "note", title: "handoff triage", detail: "the completed and reassigned handoff ids")`.
