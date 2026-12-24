# AgentSphere AI

**AgentSphere AI** is a full-stack multi-agent intelligence and workflow automation platform. It coordinates ten specialized Gemini-powered agents inside isolated PostgreSQL workspaces with document RAG, exploratory CSV analytics, ML forecasting, streaming task execution, human-in-the-loop approvals, and audit logging.

---

## Features

- **Multi-Agent Orchestration**: Central Supervisor and Planner agents decompose objectives, route subtasks to specialists, execute workflows via SSE streaming, and merge verified results.
- **Ten Specialized Agents**:
  1. **Supervisor Agent** — Central orchestrator, dynamic routing, tool permission control
  2. **Planner Agent** — Task decomposition, dependency graphing, priorities
  3. **Research Agent** — External intelligence with Google Search grounding & citations
  4. **Data Analyst Agent** — CSV profiling, descriptive statistics, anomaly & correlation analysis
  5. **Document Intelligence Agent** — Document chunking, vector embeddings, semantic RAG
  6. **Coding Agent** — Code generation & review (approval-gated)
  7. **Machine Learning Agent** — Regression/smoothing models, R²/RMSE evaluation, forecasting
  8. **Memory Agent** — Persistent workspace recall & approval-gated insight storage
  9. **Quality Assurance Agent** — Consistency checks, gap detection, verification sign-off
  10. **Report Generation Agent** — Executive Markdown, CSV, and printable PDF reports
- **Workspace Isolation & Auth**: Google sign-in via Firebase Authentication with server-side Firebase Admin ID token verification.
- **Document RAG Studio**: Upload/ingest text documents, generate embeddings, and query with grounded citations.
- **Data & ML Studio**: Upload CSV datasets, profile columns/correlations, and run forecasts.
- **Governance & Audit**: Human-in-the-loop approval queue for sensitive actions, workspace memory curation, Supervisor chat, and downloadable artifacts.

---

## Architecture

```text
Browser (React 19 + Vite 8 + Tailwind CSS 4)
  │  Firebase Google Sign-In (ID Token Bearer Auth)
  ▼
Express API (/api/*)
  ├── Local / Standalone Node: server.ts (Vite middleware in dev, dist/ in prod)
  └── Vercel Serverless: api/index.ts (rewritten via vercel.json)
        │
        ├── Firebase Admin SDK  ──► ID token verification
        ├── Google GenAI SDK    ──► Text, structured JSON, Search grounding, embeddings
        └── Drizzle ORM + pg    ──► PostgreSQL (workspaces, tasks, agents, docs, datasets, approvals, audit logs)
```

Key API routes (`/api`):
- `GET /api/health` — Public liveness check (returns `{ "ok": true }`)
- `GET /api/bootstrap` — Authenticated user, workspace, and agent initialization
- `GET /api/agents` — Agent catalog
- `POST /api/workspaces` / `GET /api/workspaces/:workspaceId/overview`
- `POST /api/workspaces/:workspaceId/tasks/stream` / `GET /api/tasks/:taskId`
- `POST /api/workspaces/:workspaceId/documents` / `POST /api/workspaces/:workspaceId/documents/query`
- `POST /api/workspaces/:workspaceId/datasets` / `POST /api/datasets/:datasetId/forecast`
- `POST /api/approvals/:approvalId/decide`
- `POST /api/workspaces/:workspaceId/memory` / `DELETE /api/workspaces/:workspaceId/memory/:memoryId`
- `GET /api/artifacts/:artifactId/download`
- `GET /api/workspaces/:workspaceId/chat` / `POST /api/workspaces/:workspaceId/chat`

---

## Technology Stack

- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS 4, `lucide-react`, `motion`
- **Backend**: Express 4, `tsx`, `@google/genai`, `dotenv`
- **Database**: PostgreSQL, `pg`, Drizzle ORM (`drizzle-orm`, `drizzle-kit`)
- **Authentication**: Firebase Authentication (Web SDK + `firebase-admin`)
- **Testing**: Vitest 5
- **Deployment**: Vercel (`vercel.json` + `api/index.ts`) or standalone Node.js

---

## Local Setup

### Prerequisites
- Node.js 20+ (Node 24 recommended)
- PostgreSQL database (local or hosted, e.g., Neon, Supabase, Cloud SQL)
- A Firebase project with Google Sign-In enabled
- A Gemini API key

### 1. Install dependencies
```bash
npm ci
```

### 2. Configure environment variables
```bash
cp .env.example .env
```
Fill in the required values in `.env`. See the table below.

### 3. Push the database schema
```bash
npm run db:push
```

### 4. Start development server
```bash
npm run dev
```
The server starts on `http://localhost:3000` (or `PORT`).

---

## Environment Variables

All credentials are loaded from environment variables. **Never commit `.env` or credential JSON files.**

### Server-side (keep secret — never prefix with `VITE_`)
| Variable | Required | Description |
| --- | --- | --- |
| `GEMINI_API_KEY` | Yes | Gemini API key for orchestration, RAG embeddings, research, and chat |
| `GEMINI_MODEL` | No | Text model override (defaults to `gemini-4-hydrogen`) |
| `GEMINI_EMBEDDING_MODEL` | No | Embedding model override (defaults to `gemini-embedding-2`) |
| `DATABASE_URL` | Yes* | PostgreSQL connection string (recommended) |
| `DATABASE_ADMIN_URL` | No | Optional admin DB URL used only by `npm run db:push` |
| `SQL_SSL` | No | Set to `true` for TLS (required by most hosted Postgres providers) |
| `SQL_SSL_REJECT_UNAUTHORIZED` | No | Set to `false` only if accepting self-signed certificates |
| `SQL_POOL_MAX` | No | Max connection pool size (defaults to `10`, or `3` on Vercel) |
| `SQL_HOST` / `SQL_DB_NAME` / `SQL_USER` / `SQL_PASSWORD` | Yes* | Alternative discrete DB settings if `DATABASE_URL` is unset (`SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` for `db:push`) |
| `FIREBASE_PROJECT_ID` | Yes | Firebase project ID for server-side token verification (falls back to `VITE_FIREBASE_PROJECT_ID` / `GOOGLE_CLOUD_PROJECT` / `GCLOUD_PROJECT`) |
| `FIREBASE_SERVICE_ACCOUNT_KEY` | No | Optional JSON service account string if ADC (`GOOGLE_APPLICATION_CREDENTIALS`) is unavailable |
| `PORT` | No | Server port (default `3000`) |
| `APP_URL` | No | Public app URL |
| `AGENT_TIMEOUT_MS` / `AGENT_MAX_RETRIES` / `STALE_TASK_MINUTES` | No | Orchestration resilience settings |

### Client-side (exposed to browser via Vite)
| Variable | Required | Description |
| --- | --- | --- |
| `VITE_FIREBASE_API_KEY` | Yes | Firebase Web app API key |
| `VITE_FIREBASE_AUTH_DOMAIN` | Yes | Firebase Auth domain (`<project>.firebaseapp.com`) |
| `VITE_FIREBASE_PROJECT_ID` | Yes | Firebase project ID |
| `VITE_FIREBASE_APP_ID` | Yes | Firebase Web app ID |
| `VITE_FIREBASE_STORAGE_BUCKET` | No | Firebase storage bucket |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | No | Firebase messaging sender ID |
| `VITE_FIREBASE_MEASUREMENT_ID` | No | Optional Google Analytics measurement ID |

### Testing (optional)
| Variable | Required | Description |
| --- | --- | --- |
| `TEST_DATABASE_URL` | No | Integration test DB URL. **Safety rail:** database name **must** contain `test`. |

---

## Firebase & PostgreSQL Setup

### Firebase Setup
1. Create or select a project in the Firebase Console.
2. Go to **Authentication → Sign-in method** and enable **Google**.
3. Go to **Authentication → Settings → Authorized domains** and add `localhost` and your production domain (e.g. `your-app.vercel.app`).
4. Go to **Project Settings → Your apps (Web)** and copy the values into `VITE_FIREBASE_*` and `FIREBASE_PROJECT_ID`.

### PostgreSQL Setup
1. Create a PostgreSQL database (local Postgres, Neon, Supabase, or Google Cloud SQL).
2. Set `DATABASE_URL` (and `SQL_SSL=true` for hosted providers).
3. Run `npm run db:push` once to create/update the Drizzle schema tables defined in `src/db/schema.ts`.

---

## Scripts & Commands

| Command | Description |
| --- | --- |
| `npm run dev` | Start development server (Express + Vite HMR middleware) |
| `npm run build` | Build production frontend into `dist/` |
| `npm run preview` | Preview built frontend with Vite |
| `npm start` | Start production server (`NODE_ENV=production tsx server.ts`). On Windows PowerShell: `$env:NODE_ENV='production'; npx tsx server.ts` |
| `npm run lint` | TypeScript type-check (`tsc --noEmit`) |
| `npm test` | Run Vitest unit and integration tests (`vitest run`) |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run db:push` | Push Drizzle schema to PostgreSQL |
| `npm run clean` | Remove `dist` and `server.js` (POSIX shell) |

---

## Vercel Deployment

1. Import this GitHub repository in Vercel.
2. Vercel auto-detects `vercel.json`:
   - Build command: `npm run build`
   - Output directory: `dist`
   - Rewrites: `/api/(.*)` → `/api` (`api/index.ts`, `maxDuration: 300`)
3. Add **all** required server-side and `VITE_FIREBASE_*` environment variables in **Vercel Project Settings → Environment Variables**.
4. Deploy, then add your Vercel domain under **Firebase Console → Authentication → Settings → Authorized domains**.
5. Run `npm run db:push` against your production database before first login.

---

## Known Limitations

- **Credentials required for full runtime functionality**: Google Sign-In requires `VITE_FIREBASE_*` and `FIREBASE_PROJECT_ID`; API persistence requires PostgreSQL (`DATABASE_URL`); AI orchestration, search grounding, and embeddings require `GEMINI_API_KEY`.
- **Unconfigured startup behavior**: When Firebase client variables are unset, the UI renders a configuration notice on the sign-in screen and disables sign-in rather than crashing.
- **Database integration tests**: Tests in `tests/api.integration.test.ts` and `tests/orchestrator.integration.test.ts` require `TEST_DATABASE_URL` (pointing to a database whose name contains `test`). Without it, DB-backed suites are skipped.
- **Windows `npm start`**: `package.json` uses POSIX `NODE_ENV=production tsx server.ts`; on Windows PowerShell, set `$env:NODE_ENV='production'` before running `npx tsx server.ts`.
