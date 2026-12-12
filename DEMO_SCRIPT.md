# Demo script (about 2 minutes)

Read the plain text aloud. Lines in [on screen: ...] are cues for what to show; do not read them.

## 0:00 Intro

[on screen: README title and the architecture diagram]

Hi, I'm Szymon. This is invoice-agent, a small project I built to show how to put an AI agent into a finance workflow safely. It reads a supplier invoice PDF, checks it against the approved supplier list, and drafts a bill in a mock accounting API. If it isn't sure, it hands the invoice to a person. All the data is invented.

## 0:15 The problem

[on screen: invoice-01-clean.pdf open next to the terminal]

Accounts teams type invoices into the accounting system by hand. An AI can do that typing. But a wrong bill is worse than no bill, so the real question is how to let it do the typing while keeping hard checks in code around it.

## 0:30 Run the demo

[on screen: terminal, type npm run demo, press Enter]

One command. No API keys, so it uses a mock model: a scripted stand-in that runs the same loop and tools. Setting a key switches to a real model.

## 0:45 A drafted invoice

[on screen: scroll to the trace for invoice-01-clean.pdf]

Here is a clean invoice. The agent reads the PDF, finds the supplier by VAT number and checks the name, recomputes the totals in whole pence, and creates a draft bill. Always a draft. A person approves it.

## 1:05 The wrong total

[on screen: trace for invoice-04-wrong-total.pdf, highlight the MISMATCH line]

This invoice prints a total ten pounds too high. The totals check catches it, so there is no bill. It goes to the review queue with the reason: total mismatch.

## 1:25 The unknown supplier

[on screen: trace for invoice-05-unknown-supplier.pdf]

Here the supplier isn't on the approved list. Again, no guessing. It goes to a human.

## 1:40 The guardrails

[on screen: src/tools/createDraftBill.ts, the list of checks]

The important part is that these rules are in code, not just in the prompt. The draft tool refuses unless the supplier was found, the name and VAT number match, the same lines were validated, and the invoice number, dates, descriptions and prices are really printed on the PDF. If the model skips one of these checks, the code says no. The agent can't set any status except draft.

## 1:55 Close

[on screen: summary table showing OK and 5/5 matched expected, then the README]

Three bills drafted, two sent to a person, and all five match the expected results. The code, the tests and a walkthrough are all in the repo. Thanks for watching.
