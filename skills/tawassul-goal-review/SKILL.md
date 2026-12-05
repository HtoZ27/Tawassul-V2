# Goal review

1. Open the tiered board with `goal(board: true)` and pick the goals in the attention tier.
2. Read one goal in full with `goal(get: "the value from the previous call")`, across its items and definition of done.
3. Attach the completion evidence with `goal(evidence: "the value from the previous call", evidenceText: "the item finished with a receipt")`.
4. Mark a finished item with `goal(update: "the value from the previous call", itemId: "the value from the previous call", itemEvidence: [{"itemId": "the value from the previous call", "text": "the item finished with a receipt"}], itemState: "done")`.
5. Mark a met criterion with `goal(update: "the value from the previous call", acceptId: "the criterion text", acceptState: "met", acceptEvidence: "the receipt")`.
6. Close the completed goal with `goal(close: "the value from the previous call")`.
7. Record the review outcome with `record(type: "note", title: "goal review", detail: "the goal closed after its items and criteria were met")`.
8. Show the board again with `show_board()` and confirm the closed goal left the attention tier.
