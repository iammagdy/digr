# Diger

**An Arabic-first research and data platform.**

Diger helps Arabic-speaking researchers, analysts, students, and small
businesses collect structured data from public sources — without needing
technical skills or English-first tools.

Live at [diger.tech](https://diger.tech).

## Why Diger?

Most research and data-collection tools assume English-speaking, technical
users. Arabic-speaking users in Egypt and MENA are underserved: the
interfaces, the planning, and the delivered files rarely speak their
language. Diger is built Arabic-first, with a full right-to-left interface,
while keeping the underlying engineering open and inspectable.

## How it works

1. **Ask in Arabic.** Describe the research question or the data you need
   in plain Arabic.
2. **Review the plan.** Diger proposes an editable collection plan with
   the price shown up front, before anything runs.
3. **Approve before spending.** No paid collection starts without the
   customer's approval of the plan.
4. **Receive structured files.** Results are delivered as Excel and CSV,
   together with a variables and verification guide explaining every
   column and how the data was checked.

You pay only for delivered records that match the approved plan.

## Features

- Arabic-first, RTL interface with an AI research assistant for shaping
  the research question and the collection plan
- Editable, priced plans — the cost is known before execution, never after
- A catalog covering 10 sectors and 101 public-source platforms
- Public data only, with honest coverage: if a source cannot deliver what
  was asked, Diger says so before charging
- Excel (RTL, multi-sheet) and CSV (UTF-8 BOM) delivery with a variables
  and verification guide
- Points-based billing with a server-controlled, append-only ledger —
  every charge is auditable and priced by code, never by the AI

## Tech stack

- **Web:** Next.js, React, TypeScript, Tailwind CSS
- **Data:** Supabase (PostgreSQL, Auth, Storage) with row-level security
- **AI:** Anthropic Claude for the research assistant and planning flow
- **Worker:** a separate TypeScript agent service (`agent/`) that executes
  approved collection plans asynchronously

## Getting started

Requirements: Node.js 22.

```bash
npm install
cp .env.example .env.local   # fill in your own values
npm run dev
```

Never commit real secrets. Environment values are configured per
environment in the hosting dashboard; `.env.example` lists the variable
names only.

## Tests

```bash
npm test            # Vitest suite
npm run build       # production build + client-bundle secret check
npm run check:secrets
```

## Contributing

Issues and pull requests are welcome. Please keep changes small, add or
update tests where behavior changes, and never include real credentials,
customer data, or provider keys in code, issues, or commits.

## Maintainer

Diger is maintained by [Magdy Saber](https://github.com/iammagdy), a solo
maintainer based in Egypt.

## License

MIT — see [LICENSE](LICENSE).
