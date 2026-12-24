import { eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  agents,
  datasets,
  documentChunks,
  documents,
  memoryItems,
  users,
  workspaces,
} from '../db/schema.ts';
import { parseCsvText, profileDataset } from './analytics.ts';
import { embedTexts } from './gemini.ts';

export interface AgentDefinition {
  slug: string;
  name: string;
  role: string;
  description: string;
  capabilities: string[];
  requiresApproval: boolean;
}

export const TEN_SPECIALIZED_AGENTS: AgentDefinition[] = [
  {
    slug: 'supervisor',
    name: 'Supervisor Agent',
    role: 'Central Orchestrator',
    description:
      'Analyzes user requests, selects specialist agents, coordinates execution order, enforces tool permissions, and merges outputs.',
    capabilities: [
      'Intent analysis',
      'Dynamic routing',
      'Tool permission control',
      'Workflow synthesis',
    ],
    requiresApproval: false,
  },
  {
    slug: 'planner',
    name: 'Planner Agent',
    role: 'Execution Strategist',
    description:
      'Decomposes complex objectives into ordered subtasks, maps dependencies, and assigns execution priorities.',
    capabilities: [
      'Task decomposition',
      'Dependency graphing',
      'Priority assignment',
      'Execution strategy',
    ],
    requiresApproval: false,
  },
  {
    slug: 'research',
    name: 'Research Agent',
    role: 'External Intelligence',
    description:
      'Gathers verified external context using search grounding, synthesizes findings, and cites primary web sources.',
    capabilities: [
      'Search grounding',
      'Source synthesis',
      'Market benchmarking',
      'Citation tracking',
    ],
    requiresApproval: false,
  },
  {
    slug: 'data_analyst',
    name: 'Data Analyst Agent',
    role: 'Exploratory Analytics',
    description:
      'Profiles CSV and structured datasets, computes descriptive statistics, detects anomalies, and maps variable correlations.',
    capabilities: [
      'CSV profiling',
      'Anomaly detection',
      'Correlation matrix',
      'Visual specifications',
    ],
    requiresApproval: false,
  },
  {
    slug: 'document_intelligence',
    name: 'Document Intelligence Agent',
    role: 'Vector RAG Specialist',
    description:
      'Chunks enterprise documents, generates dense vector embeddings, retrieves semantic evidence, and answers with citations.',
    capabilities: [
      'Document chunking',
      'Vector embeddings',
      'Semantic RAG retrieval',
      'Grounded citations',
    ],
    requiresApproval: false,
  },
  {
    slug: 'coding',
    name: 'Coding Agent',
    role: 'Software Engineering',
    description:
      'Generates production-ready code, audits logic for defects, explains architecture patterns, and produces code for human review.',
    capabilities: [
      'Code generation',
      'Static review',
      'Refactoring guidance',
      'Sandboxed artifact output',
    ],
    requiresApproval: true,
  },
  {
    slug: 'machine_learning',
    name: 'Machine Learning Agent',
    role: 'Predictive Modeling',
    description:
      'Preprocesses numeric series, trains trend and smoothing models, evaluates R-squared/RMSE metrics, and projects forecasts.',
    capabilities: [
      'Feature preprocessing',
      'Regression & smoothing',
      'Model evaluation',
      'Confidence forecasting',
    ],
    requiresApproval: false,
  },
  {
    slug: 'memory',
    name: 'Memory Agent',
    role: 'Contextual Persistence',
    description:
      'Retrieves approved historical workspace insights and proposes high-value task conclusions for long-term workspace memory.',
    capabilities: [
      'Semantic recall',
      'Context injection',
      'Insight extraction',
      'Approval-gated storage',
    ],
    requiresApproval: true,
  },
  {
    slug: 'qa',
    name: 'Quality Assurance Agent',
    role: 'Verification & Audit',
    description:
      'Audits specialist outputs for completeness, factual consistency, and logical alignment before final report compilation.',
    capabilities: [
      'Consistency checks',
      'Gap detection',
      'Revision triggering',
      'Verification sign-off',
    ],
    requiresApproval: false,
  },
  {
    slug: 'report',
    name: 'Report Generation Agent',
    role: 'Executive Publishing',
    description:
      'Compiles verified multi-agent findings into structured executive briefings and downloadable Markdown, CSV, and printable PDF reports.',
    capabilities: [
      'Executive synthesis',
      'Markdown reports',
      'Tabular CSV exports',
      'Printable PDF formatting',
    ],
    requiresApproval: false,
  },
];

const STARTER_CSV = `Period,Revenue_USD,Operating_Cost_USD,Active_Enterprise_Accounts,Net_Retention_Pct,Support_Tickets
2025-Q1,1240000,790000,142,108.4,312
2025-Q2,1385000,820000,158,110.2,295
2025-Q3,1510000,855000,174,111.8,284
2025-Q4,1695000,910000,196,113.5,340
2026-Q1,1820000,945000,214,114.9,268
2026-Q2,1990000,980000,235,116.1,252
2026-Q3,2175000,1035000,259,117.4,241
2026-Q4,2410000,1095000,286,119.0,229`;

const STARTER_DOC = `AgentSphere Enterprise Governance & Operations Playbook

1. Multi-Agent Orchestration Policy
All multi-step enterprise workflows must pass through the Supervisor Agent and Planner Agent prior to specialist delegation. Specialist agents operate with least-privilege access to workspace datasets and documents.

2. Human-in-the-Loop Approval Thresholds
Explicit human approval is mandatory whenever an agent proposes:
- Sending external stakeholder communications or executive advisories
- Modifying persistent workspace memory or production business records
- Executing or deploying generated code artifacts outside sandbox review
- Exporting sensitive financial or customer datasets to external destinations

3. Quality Assurance Standards
Every compiled report must undergo Quality Assurance Agent verification checking numerical consistency against source CSV datasets, verifying citation attribution for document RAG answers, and flagging missing variance explanations.

4. Q4 Financial & Retention Targets
Leadership targets maintaining Net Dollar Retention above 115% while keeping quarterly operating cost growth below 60% of incremental revenue growth. Support ticket volume per 100 enterprise accounts should trend downward below 1.0 ticket per account per quarter.`;

export function chunkText(text: string, maxChars = 650): string[] {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let buffer = '';

  for (const para of paragraphs) {
    if ((buffer + '\n\n' + para).length <= maxChars) {
      buffer = buffer ? buffer + '\n\n' + para : para;
    } else {
      if (buffer) chunks.push(buffer);
      if (para.length <= maxChars) {
        buffer = para;
      } else {
        for (let i = 0; i < para.length; i += maxChars) {
          chunks.push(para.slice(i, i + maxChars));
        }
        buffer = '';
      }
    }
  }
  if (buffer) chunks.push(buffer);
  return chunks.length ? chunks : [text.slice(0, maxChars)];
}

export async function ensureSystemSeed(params: {
  uid: string;
  email: string;
  displayName?: string;
}) {
  const { uid, email, displayName } = params;

  // Serialize bootstrap per user: concurrent first-login requests (double effect, two tabs)
  // would otherwise each see "no workspace" and seed duplicates.
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${uid}))`);

    const userRows = await tx
      .insert(users)
      .values({
        uid,
        email: email || 'operator@agentsphere.ai',
        displayName: displayName || email.split('@')[0] || 'Enterprise Operator',
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: email || 'operator@agentsphere.ai',
        },
      })
      .returning();

    const user = userRows[0];

    for (const def of TEN_SPECIALIZED_AGENTS) {
      await tx
        .insert(agents)
        .values(def)
        .onConflictDoUpdate({
          target: agents.slug,
          set: {
            name: def.name,
            role: def.role,
            description: def.description,
            capabilities: def.capabilities,
            requiresApproval: def.requiresApproval,
          },
        });
    }

    let userWorkspaces = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.userId, user.id));

    if (userWorkspaces.length === 0) {
      const created = await tx
        .insert(workspaces)
        .values({
          userId: user.id,
          name: 'Enterprise Operations',
          description:
            'Primary workspace for multi-agent workflow orchestration, revenue analytics, and document intelligence.',
        })
        .returning();
      userWorkspaces = created;

      const ws = created[0];
      const parsed = parseCsvText(STARTER_CSV);
      const profile = profileDataset(parsed.columns, parsed.rows);

      await tx.insert(datasets).values({
        workspaceId: ws.id,
        userId: user.id,
        name: 'enterprise_revenue_telemetry_2025_2026.csv',
        rowCount: parsed.rows.length,
        colCount: parsed.columns.length,
        columns: parsed.columns,
        rows: parsed.rows,
        profile,
      });

      const chunks = chunkText(STARTER_DOC);
      let embeddings: number[][] = [];
      try {
        embeddings = await embedTexts(chunks);
      } catch {
        embeddings = chunks.map(() => []);
      }

      const docRows = await tx
        .insert(documents)
        .values({
          workspaceId: ws.id,
          userId: user.id,
          name: 'Enterprise_AI_Governance_Playbook.md',
          mimeType: 'text/markdown',
          rawText: STARTER_DOC,
          chunkCount: chunks.length,
        })
        .returning();

      const doc = docRows[0];
      for (let i = 0; i < chunks.length; i++) {
        await tx.insert(documentChunks).values({
          documentId: doc.id,
          workspaceId: ws.id,
          chunkIndex: i,
          content: chunks[i],
          embedding: embeddings[i] ?? [],
          tokenEstimate: Math.ceil(chunks[i].length / 4),
        });
      }

      let memEmb: number[] = [];
      try {
        const embs = await embedTexts([
          'Enterprise Net Retention target is >= 115% with operating cost growth under 60% of revenue growth.',
        ]);
        memEmb = embs[0] ?? [];
      } catch {
        memEmb = [];
      }

      await tx.insert(memoryItems).values({
        workspaceId: ws.id,
        category: 'policy',
        title: 'Q4 Net Retention & Cost Efficiency Benchmark',
        content:
          'Enterprise Net Retention target is >= 115% while keeping operating cost growth below 60% of incremental revenue growth.',
        embedding: memEmb,
        approved: true,
      });
    }

    const allAgents = await tx.select().from(agents);
    return { user, workspaces: userWorkspaces, agents: allAgents };
  });
}
