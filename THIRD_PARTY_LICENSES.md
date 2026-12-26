# Third-Party Licenses

AVATEAM Community Edition is licensed under the [Apache License, Version 2.0](LICENSE) and builds upon the following major open-source projects and assets. Exact resolved versions and complete transitive dependency metadata are pinned in `pnpm-lock.yaml`.

## Core Runtime & Frameworks

| Project | License | Usage |
|---|---|---|
| [Vue 3](https://vuejs.org/) | MIT | Web UI framework |
| [Vite](https://vite.dev/) | MIT | Frontend dev server & production bundler |
| [Tailwind CSS](https://tailwindcss.com/) | MIT | Utility-first styling engine |
| [Reka UI](https://reka-ui.com/) | MIT | Accessible headless UI primitives |
| [TipTap](https://tiptap.dev/) & [ProseMirror](https://prosemirror.net/) | MIT | Rich-text & Wiki editor |
| [Express](https://expressjs.com/) | MIT | HTTP API framework |
| [node-postgres (`pg`)](https://node-postgres.com/) | MIT | PostgreSQL client driver |
| [Zod](https://zod.dev/) | MIT | Runtime schema validation |
| [Pino](https://getpino.io/) | MIT | Structured JSON logging |
| [ImapFlow](https://imapflow.com/) & [Nodemailer](https://nodemailer.com/) | MIT-0 / MIT | IMAP/SMTP email client transport |
| [DOMPurify](https://github.com/cure53/DOMPurify) | Apache-2.0 / MPL-2.0 | Client HTML sanitization |
| [sanitize-html](https://github.com/apostrophecms/sanitize-html) | MIT | Server HTML sanitization |
| [Lucide Icons](https://lucide.dev/) | ISC | Base UI icon geometry |
| [Vitest](https://vitest.dev/) | MIT | Unit & integration test runner |
| [TypeScript](https://www.typescriptlang.org/) | Apache-2.0 | Static type checker |

## Container Base Images & Fonts

| Asset | License | Usage |
|---|---|---|
| [Node.js 24 LTS](https://nodejs.org/) | MIT | API & worker container runtime |
| [PostgreSQL 16](https://www.postgresql.org/) | PostgreSQL License | Primary database with Row-Level Security |
| [Nginx (`nginx-unprivileged`)](https://nginx.org/) | BSD-2-Clause | Non-root static asset server & reverse proxy |
| [Inter Font](https://rsms.me/inter/) | SIL OFL 1.1 | UI typography (optional local/system fallback) |

If you notice any missing or inaccurate attribution, please open an issue or pull request.
