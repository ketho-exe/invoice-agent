# invoice-agent

An AI agent that reads a supplier invoice PDF, checks it against the approved supplier list, and drafts a bill in a mock accounting API. When it is not sure, it hands the invoice to a human instead.

**Background:** a personal project, built to show how to put an LLM agent safely into a finance workflow. All data is invented. The accounting API is a local mock shaped like Xero's bills endpoint. There is no real Xero account behind it.

## The problem

Someone in accounts keeps opening supplier invoices (PDFs), reading the numbers, and typing them into the accounting system. It is slow and easy to get wrong.

An LLM can read an invoice. But finance work has a rule: a wrong bill is worse than no bill. A model that is "usually right" is not good enough on its own. The question this project answers is: how do you let an agent do the typing, while keeping a human in charge and putting hard checks in code around what it can do?

## What it does

Before: a person reads each PDF, finds the supplier, checks the maths, and keys in a bill.

After:

1. The agent reads the PDF text.
2. It looks the supplier up (by VAT number, then by name or alias).
3. It recomputes the line items, VAT and total in whole pence and compares them with the printed figures.
4. If everything matches, it creates a **draft** bill. A person still approves it in the accounting system.
5. If anything does not match (unknown supplier, wrong total, unreadable PDF), it puts the invoice in a review queue with the reasons.

The safety rules are checks enforced in code, not only in the prompt. In short:

- **The supplier, invoice number, dates, line descriptions and prices, and totals must be printed on the invoice.** Quantities are not checked against the PDF, and a line's description and prices are not checked as one row. They only have to add up to the printed totals, so the approver should check the lines. The invoice number and dates must appear with their labels (`Invoice Number:`, `Invoice Date:`, `Due Date:`) as whole lines, in the same case, and the check matches whole values only, so a truncated number such as `PO-25-041` is refused. These checks rely on the labels the sample invoices use, so an invoice with another layout would go to review.
- **Totals must add up.** `validate_totals` recomputes everything in whole pence, and the bill must contain exactly the lines that were validated.
- **The supplier must be on file and match by VAT number and name.** The printed name must be the supplier's name or an alias, and the VAT number on file must be printed on the invoice. A VAT match with a different name goes to review as `supplier_name_mismatch`. A known name with a VAT number that isn't on file goes to review as `supplier_vat_mismatch`.
- **20% VAT only.** Other VAT rates go to review.
- **Drafts only.** The agent cannot set any status except DRAFT.
- **No draft after a review request,** and no second draft in the same run.
- `read_pdf` only reads the run's own invoice file, and there is a limit of 10 loop iterations, after which the invoice goes to a human.

These checks cut the risk a lot, but they do not replace a person approving every draft.

**Scope:** only text-based PDFs in GBP with 20% VAT are handled. Invoices with other VAT rates (or zero-rated lines) are out of scope and go to human review.

## Architecture

```mermaid
flowchart LR
    PDF["Invoice PDF"] --> Agent["Agent loop (src/agent.ts)"]
    Agent <--> LLM["LLM provider: Anthropic, OpenAI or mock"]
    Agent --> T1["read_pdf"]
    Agent --> T2["lookup_supplier"]
    Agent --> T3["validate_totals"]
    Agent --> T4["create_draft_bill"]
    Agent --> T5["request_human_review"]
    T2 --> Suppliers[("suppliers.json")]
    T4 --> Guard{"Guardrails in code"}
    Guard -->|"all checks pass"| Xero["Mock accounting API (DRAFT bills)"]
    Guard -->|"refused"| Agent
    T5 --> Queue["output/review-queue.json"]
```

The agent loop is small. It asks the model what to do, runs the tools the model asks for, sends the results back, and repeats until the model stops. Every provider (Anthropic, OpenAI, mock) sits behind the same two-method interface, so the loop does not care which one it is talking to.

## Quick start

You need Node.js 22 or newer.

```bash
git clone https://github.com/ketho-exe/invoice-agent.git
cd invoice-agent
npm ci
npm run demo
```

With no API keys set, the demo uses a **mock LLM**. This is a deterministic, scripted stand-in: it follows the same steps a real model would be told to follow, using simple regular expressions to read the invoice text. It is not an AI, and it is there so the demo and the tests run anywhere without keys or network access. Everything else is real: the PDF reading, the tools, the guardrails, the agent loop and the (local) accounting API.

To run the real model, copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, then run `npm run demo` again. The demo prints which provider it is using. You can force one with `LLM_PROVIDER=anthropic|openai|mock`. The Anthropic provider defaults to the model `claude-opus-5-5` (change it with `ANTHROPIC_MODEL`).

## Example output

This is real output from `npm run demo` with no keys set. The port and the bill ids change on every run.

```text
Invoice agent demo
LLM provider: mock (scripted stand-in, no network)
Mock accounting API: http://127.0.0.1:61608
Invoices to process: 5

--- invoice-01-clean.pdf ---
 1. read_pdf              file invoice-01-clean.pdf
    -> 557 characters of text
 2. lookup_supplier       name "Pennant & Oakley Stationers Ltd", VAT GB991000101
    -> found Pennant & Oakley Stationers Ltd (matched by VAT number, name matches)
 3. validate_totals       3 lines, stated total 138.72
    -> totals OK (recomputed total 138.72)
 4. create_draft_bill     invoice PO-25-0412, 3 lines
    -> draft bill f3976f0e-36dc-4462-9297-d94d3d5d5e7c (status DRAFT)
Agent says: I read invoice-01-clean.pdf, found the supplier, checked the totals and drafted bill f3976f0e-36dc-4462-9297-d94d3d5d5e7c in the accounting system.

--- invoice-02-alias.pdf ---
 1. read_pdf              file invoice-02-alias.pdf
    -> 457 characters of text
 2. lookup_supplier       name "Brightwater Hosting", VAT GB991000202
    -> found Brightwater Cloud Hosting Ltd (matched by VAT number, name is an alias)
 3. validate_totals       1 line, stated total 50.40
    -> totals OK (recomputed total 50.40)
 4. create_draft_bill     invoice BWC-2025-00317, 1 line
    -> draft bill 7b10ca8b-53fe-4c66-9dcc-0e69aeed0ffc (status DRAFT)
Agent says: I read invoice-02-alias.pdf, found the supplier, checked the totals and drafted bill 7b10ca8b-53fe-4c66-9dcc-0e69aeed0ffc in the accounting system.

--- invoice-03-multiline.pdf ---
 1. read_pdf              file invoice-03-multiline.pdf
    -> 626 characters of text
 2. lookup_supplier       name "Tallow Lane Cleaning Services Ltd", VAT GB991000303
    -> found Tallow Lane Cleaning Services Ltd (matched by VAT number, name matches)
 3. validate_totals       5 lines, stated total 467.10
    -> totals OK (recomputed total 467.10)
 4. create_draft_bill     invoice TLC/0391, 5 lines
    -> draft bill 2a9ddf15-9421-4125-8542-5c7df1a57de7 (status DRAFT)
Agent says: I read invoice-03-multiline.pdf, found the supplier, checked the totals and drafted bill 2a9ddf15-9421-4125-8542-5c7df1a57de7 in the accounting system.

--- invoice-04-wrong-total.pdf ---
 1. read_pdf              file invoice-04-wrong-total.pdf
    -> 502 characters of text
 2. lookup_supplier       name "Redfern Courier Services Ltd", VAT GB991000404
    -> found Redfern Courier Services Ltd (matched by VAT number, name matches)
 3. validate_totals       2 lines, stated total 87.64
    -> MISMATCH: total: invoice says 87.64, recomputed 77.64
 4. request_human_review  reasons: total_mismatch
    -> queued for a person as REV-0001
Agent says: I could not draft invoice-04-wrong-total.pdf safely, so I sent it to a person (REV-0001). Reasons: total_mismatch.

--- invoice-05-unknown-supplier.pdf ---
 1. read_pdf              file invoice-05-unknown-supplier.pdf
    -> 521 characters of text
 2. lookup_supplier       name "Ashgrove Sundries & Paper Ltd", VAT GB998765432
    -> no match on the supplier list
 3. request_human_review  reasons: unknown_supplier
    -> queued for a person as REV-0002
Agent says: I could not draft invoice-05-unknown-supplier.pdf safely, so I sent it to a person (REV-0002). Reasons: unknown_supplier.

=== Summary ===
invoice-01-clean.pdf             OK       DRAFTED       bill f3976f0e-36dc-4462-9297-d94d3d5d5e7c
invoice-02-alias.pdf             OK       DRAFTED       bill 7b10ca8b-53fe-4c66-9dcc-0e69aeed0ffc
invoice-03-multiline.pdf         OK       DRAFTED       bill 2a9ddf15-9421-4125-8542-5c7df1a57de7
invoice-04-wrong-total.pdf       OK       NEEDS REVIEW  REV-0001 (total_mismatch)
invoice-05-unknown-supplier.pdf  OK       NEEDS REVIEW  REV-0002 (unknown_supplier)

5/5 matched expected

=== Draft bills held by the accounting API (3) ===
f3976f0e-36dc-4462-9297-d94d3d5d5e7c  PO-25-0412      DRAFT  total 138.72
7b10ca8b-53fe-4c66-9dcc-0e69aeed0ffc  BWC-2025-00317  DRAFT  total 50.40
2a9ddf15-9421-4125-8542-5c7df1a57de7  TLC/0391        DRAFT  total 467.10

Wrote output/review-queue.json and output/run-summary.json
```

Two files are also written to `output/` (git-ignored): `review-queue.json` (what a human needs to look at) and `run-summary.json` (the full step trace of every invoice).

## Running the tests

```bash
npm run typecheck
npm test
```

There are 92 tests. None of them touch the network. They cover:

- each tool, including path traversal rejection, pence rounding, and supplier matching by VAT number, name, alias and "no match";
- the guardrails: drafting is refused without a supplier match, with a supplier name that does not match, without validation, with changed line items, with a VAT rate other than 20%, after a review was requested, or with any status other than DRAFT;
- the bypass attempts: reading another invoice's PDF, validating before reading, validating with a total that is not printed on the invoice, impersonating a known supplier on another supplier's invoice, inventing or truncating an invoice number, a wrong label or case, swapped dates, an invented line, and a known supplier's name with another VAT number (using a changed copy of a sample PDF made in the test);
- the mock accounting API (start on a random port, create, list, and 400 errors);
- the agent on all five sample invoices, checked against `samples/expected.json`;
- the loop safety nets (max iterations, a refusing model, a failing provider);
- provider selection from environment variables, and the Anthropic and OpenAI providers using fake clients, so request building and response handling are tested without real calls.

## Tech used

- Node.js 22+, TypeScript (strict), ES modules, `tsx` to run
- Vitest for tests
- `@anthropic-ai/sdk` and `openai` for the real LLM providers
- `unpdf` to extract text from PDFs
- `node:http` for the mock accounting API (no web framework)
- `pdfkit` (dev only) to generate the sample invoices: `npm run samples`

## Design decisions

- **Guardrails live in code.** A prompt is a request, not a control. The run state records what has happened, and `create_draft_bill` checks it. A model that ignores its instructions is still stopped by these checks, though the checks are only as good as the rules written into them.
- **Money is whole pence.** Floating point cannot hold 0.1 exactly, so adding prices as pounds can drift by a penny. Converting to integer pence first makes the maths exact, and the comparison tolerance (1p) is explicit.
- **Most of what the model passes in is checked against the PDF.** Helpers in `printed.ts` check that the supplier, invoice number, dates, line descriptions and prices, and totals are printed on the invoice. `read_pdf` only serves the run's own file. Quantities are not checked, and a line's description and prices are not checked as one row. Without these checks, a model could pass with made-up names, numbers or lines.
- **Draft only.** The agent can create DRAFT bills and nothing else. A person approves them. The mock API also rejects any other status.
- **One small interface for all models.** `LlmProvider` has `start` and `continueWith`. Each provider keeps its own native message history, which matters for Anthropic: the whole reply, including any thinking blocks, must be sent back unchanged.
- **Hand over when unsure.** Refusals, running out of tokens, an unknown stop reason, a thrown error, or hitting the iteration limit all end in a human review, not in a guess.
- **A mock LLM.** It lets anyone run the demo and the tests, and it exercises the real loop and tools. The honest limit: it proves the plumbing and guardrails, not the quality of a real model on messy invoices.
- **Strict tool schemas.** Tools are defined once as JSON Schema and shared by both providers. Anthropic tools use `strict: true`, so the API guarantees the model's input matches the schema. The code still checks every input, because it comes from a model.
- **No web framework.** The mock API is under 200 lines of `node:http`, which is enough and easy to read.

## What I'd do for production

- **Retries and a refusal fallback** for the real LLM providers: retry on rate limits and timeouts, and a defined fallback when a model refuses.
- **An approval UI for the review queue**, so a person can see the PDF next to the extracted values and fix or approve them.
- **Real Xero OAuth2** (or the accounting system in use) in place of the mock, including token refresh and tenant selection.
- **Idempotency keys** so a bill is never drafted twice, even if a run is retried or the process crashes halfway.
- **An audit log** of every tool call and decision, stored somewhere append-only.
- **An evaluation set of real invoices** (with permission), to measure accuracy before trusting a model, and to catch regressions when the model or prompt changes.
- Support for other VAT rates, zero-rated lines, and a way to confirm the printed rate against the supplier record.
- Handling of scanned PDFs (OCR), multiple VAT rates, credit notes and foreign currencies. The samples are all text-based, GBP, 20% VAT.

## Project structure

```text
invoice-agent/
  data/suppliers.json         six invented suppliers
  samples/                    five invoice PDFs + expected.json (ground truth)
  scripts/generate-samples.mjs   makes the PDFs (npm run samples)
  src/
    agent.ts                  the agent loop
    systemPrompt.ts           the instructions given to the model
    demo.ts                   the demo
    tools/                    the five tools, their JSON schemas and the guardrails
                              (printed.ts: the "is it printed on the invoice" check)
    llm/                      provider interface + Anthropic, OpenAI and mock providers
    mock-xero/                local fake of the accounting API (server + client)
    money.ts, trace.ts, ...   small helpers
  tests/                      Vitest tests
  WALKTHROUGH.md              file-by-file explanation
  DEMO_SCRIPT.md              script for a 2-minute screen recording
```

## About the author

Szymon Klejny, automation and low-code developer.
Website: [sklejny.dev](https://sklejny.dev) | LinkedIn: [linkedin.com/in/sklejny](https://www.linkedin.com/in/sklejny)

## Licence

MIT. See [LICENSE](LICENSE).
