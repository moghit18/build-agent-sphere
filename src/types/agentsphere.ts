export type NavSection =
  | 'orchestration'
  | 'agents'
  | 'rag'
  | 'analytics'
  | 'approvals'
  | 'memory'
  | 'chat';

export interface AppUser {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  role: string;
}

export interface Workspace {
  id: number;
  userId: number;
  name: string;
  description: string;
  createdAt: string;
}

export interface AgentInfo {
  id: number;
  slug: string;
  name: string;
  role: string;
  description: string;
  capabilities: string[];
  requiresApproval: boolean;
}

export interface PlanStep {
  stepNumber: number;
  title: string;
  agentSlug: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  dependsOn: number[];
  rationale: string;
}

export interface TaskItem {
  id: number;
  workspaceId: number;
  title: string;
  prompt: string;
  priority: string;
  status: string;
  finalReport: string;
  qaVerdict: string;
  qaNotes: string;
  createdAt: string;
  completedAt: string | null;
}

export interface AgentRunItem {
  id: number;
  taskId: number;
  agentSlug: string;
  agentName: string;
  stepOrder: number;
  status: string;
  inputSummary: string;
  outputContent: string;
  structuredData: Record<string, unknown> | null;
  durationMs: number;
  createdAt: string;
}

export interface TaskEventItem {
  id: number;
  taskId: number;
  eventType: string;
  agentSlug: string;
  message: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface ArtifactItem {
  id: number;
  workspaceId: number;
  taskId: number | null;
  name: string;
  type: string;
  mimeType: string;
  content: string;
  createdAt: string;
}

export interface DocumentItem {
  id: number;
  name: string;
  mimeType: string;
  chunkCount: number;
  rawText: string;
  createdAt: string;
}

export interface DatasetColumnProfile {
  name: string;
  type: 'numeric' | 'categorical' | 'date';
  missingCount: number;
  uniqueCount: number;
  min?: number;
  max?: number;
  mean?: number;
  stdDev?: number;
  topValues?: { value: string; count: number }[];
}

export interface DatasetProfile {
  rowCount: number;
  colCount: number;
  missingCells: number;
  completenessPct: number;
  columns: DatasetColumnProfile[];
  correlations: { colA: string; colB: string; r: number }[];
  anomalies: { rowIndex: number; column: string; value: number; zScore: number }[];
}

export interface DatasetItem {
  id: number;
  workspaceId: number;
  name: string;
  rowCount: number;
  colCount: number;
  columns: string[];
  rows: Record<string, string | number | null>[];
  profile: DatasetProfile;
  createdAt: string;
}

export interface ApprovalItem {
  id: number;
  workspaceId: number;
  taskId: number | null;
  agentSlug: string;
  actionType: string;
  title: string;
  description: string;
  payload: Record<string, unknown> | null;
  status: 'pending' | 'approved' | 'rejected';
  decidedBy: string | null;
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface MemoryItem {
  id: number;
  workspaceId: number;
  taskId: number | null;
  category: string;
  title: string;
  content: string;
  approved: boolean;
  createdAt: string;
}

export interface ToolExecutionItem {
  id: number;
  workspaceId: number;
  taskId: number | null;
  agentSlug: string;
  toolName: string;
  status: string;
  inputSummary: string;
  outputSummary: string;
  createdAt: string;
}

export interface ChatMessageItem {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  agentSlug: string;
  createdAt: string;
}

export interface ForecastPoint {
  step: number;
  label: string;
  actual: number | null;
  fitted: number | null;
  forecast: number | null;
  lowerBound: number | null;
  upperBound: number | null;
}

export interface ForecastResult {
  targetColumn: string;
  labelColumn: string;
  modelType: string;
  horizon: number;
  metrics: {
    slope: number;
    intercept: number;
    rSquared: number;
    rmse: number;
    mae: number;
  };
  points: ForecastPoint[];
}

export interface WorkspaceOverview {
  workspace: Workspace;
  tasks: TaskItem[];
  documents: DocumentItem[];
  datasets: DatasetItem[];
  approvals: ApprovalItem[];
  memoryItems: MemoryItem[];
  artifacts: ArtifactItem[];
  toolExecutions: ToolExecutionItem[];
}

export interface TaskDetailResponse {
  task: TaskItem;
  plan: { id: number; strategy: string; steps: PlanStep[] } | null;
  agentRuns: AgentRunItem[];
  events: TaskEventItem[];
  artifacts: ArtifactItem[];
  approvals: ApprovalItem[];
  toolExecutions: ToolExecutionItem[];
}
