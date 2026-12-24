import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import {
  BarChart3,
  Bot,
  BrainCircuit,
  FileSearch,
  Layers,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Plus,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AgentsView } from './components/AgentsView';
import { AuthGate } from './components/AuthGate';
import { DataMlView } from './components/DataMlView';
import { DocumentRagView } from './components/DocumentRagView';
import {
  ApprovalsAuditView,
  MemoryView,
  SupervisorChatView,
} from './components/GovernanceViews';
import { OrchestrationView } from './components/OrchestrationView';
import {
  auth,
  authFetch,
  firebaseConfigError,
  isFirebaseConfigured,
  logOut,
  readApiJson,
} from './lib/firebase';
import type {
  AgentInfo,
  AppUser,
  NavSection,
  Workspace,
  WorkspaceOverview,
} from './types/agentsphere';

const NAV_ITEMS: {
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'orchestration', label: 'Orchestration', icon: Layers },
  { id: 'agents', label: 'Agent Directory', icon: Bot },
  { id: 'rag', label: 'Document RAG', icon: FileSearch },
  { id: 'analytics', label: 'Data & ML Studio', icon: BarChart3 },
  { id: 'approvals', label: 'Approvals & Audit', icon: ShieldCheck },
  { id: 'memory', label: 'Workspace Memory', icon: BrainCircuit },
  { id: 'chat', label: 'Supervisor Chat', icon: MessageSquare },
];

export default function App() {
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [darkMode, setDarkMode] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [appUser, setAppUser] = useState<AppUser | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<number | null>(null);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [overview, setOverview] = useState<WorkspaceOverview | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);

  const [section, setSection] = useState<NavSection>('orchestration');
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [draftPrompt, setDraftPrompt] = useState<string>('');

  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [newWsName, setNewWsName] = useState('');

  // Guards against out-of-order responses (e.g. switching workspaces quickly) overwriting newer data.
  const overviewRequestId = useRef(0);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [darkMode]);

  useEffect(() => {
    if (!isFirebaseConfigured || !auth) {
      setAuthReady(true);
      return;
    }
    const unsub = onAuthStateChanged(auth, (user) => {
      setFbUser(user);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  const loadWorkspaceOverview = useCallback(async (wsId: number) => {
    const requestId = ++overviewRequestId.current;
    setLoadingWorkspace(true);
    setBootError(null);
    try {
      const res = await authFetch(`/api/workspaces/${wsId}/overview`);
      const data = await readApiJson(res);
      if (requestId !== overviewRequestId.current) return; // superseded by a newer request
      setOverview(data);
      if (data.tasks?.length > 0) {
        setSelectedTaskId((prev) =>
          prev && data.tasks.some((t: { id: number }) => t.id === prev)
            ? prev
            : data.tasks[0].id,
        );
      } else {
        setSelectedTaskId(null);
      }
    } catch (err) {
      if (requestId !== overviewRequestId.current) return;
      setBootError(
        err instanceof Error ? err.message : 'Unable to load workspace.',
      );
    } finally {
      if (requestId === overviewRequestId.current) setLoadingWorkspace(false);
    }
  }, []);

  const bootstrap = useCallback(async () => {
    setLoadingWorkspace(true);
    setBootError(null);
    try {
      const res = await authFetch('/api/bootstrap');
      const data = await readApiJson(res);
      setAppUser(data.user);
      setWorkspaces(data.workspaces || []);
      setAgents(data.agents || []);
      if (data.workspaces?.length > 0) {
        const firstId = data.workspaces[0].id;
        setActiveWorkspaceId(firstId);
        await loadWorkspaceOverview(firstId);
      }
    } catch (err) {
      setBootError(
        err instanceof Error ? err.message : 'Failed to initialize session.',
      );
    } finally {
      setLoadingWorkspace(false);
    }
  }, [loadWorkspaceOverview]);

  useEffect(() => {
    if (fbUser) {
      bootstrap();
    } else {
      // Clear every piece of per-user state so nothing leaks into the next session.
      overviewRequestId.current++;
      setAppUser(null);
      setWorkspaces([]);
      setAgents([]);
      setOverview(null);
      setActiveWorkspaceId(null);
      setSelectedTaskId(null);
      setDraftPrompt('');
      setBootError(null);
      setLoadingWorkspace(false);
      setSection('orchestration');
    }
  }, [fbUser, bootstrap]);

  const handleWorkspaceChange = async (wsId: number) => {
    setActiveWorkspaceId(wsId);
    setSelectedTaskId(null);
    await loadWorkspaceOverview(wsId);
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWsName.trim()) return;
    try {
      const res = await authFetch('/api/workspaces', {
        method: 'POST',
        body: JSON.stringify({
          name: newWsName.trim(),
          description: 'Isolated multi-agent workspace',
        }),
      });
      const data = await readApiJson(res);
      setWorkspaces((prev) => [...prev, data.workspace]);
      setNewWsName('');
      setCreatingWorkspace(false);
      await handleWorkspaceChange(data.workspace.id);
    } catch (err) {
      setBootError(
        err instanceof Error ? err.message : 'Workspace creation failed.',
      );
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center text-sm text-slate-500">
        Initializing AgentSphere AI...
      </div>
    );
  }

  if (!fbUser) {
    return (
      <AuthGate
        onSignedIn={() => {}}
        configError={firebaseConfigError}
      />
    );
  }

  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId);
  const pendingApprovalsCount =
    overview?.approvals.filter((a) => a.status === 'pending').length ?? 0;
  const activeSectionLabel =
    NAV_ITEMS.find((n) => n.id === section)?.label ?? 'Orchestration';

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 bg-slate-950/40 z-30 lg:hidden"
        />
      )}

      {/* Left Workspace Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-40 h-screen w-64 shrink-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col justify-between transition-transform duration-150 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="p-5 space-y-6 overflow-y-auto">
          <div className="flex items-center justify-between">
            <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
              AgentSphere AI
            </span>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              aria-label="Close navigation"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Workspace Selector */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Workspace</span>
              <button
                type="button"
                onClick={() => setCreatingWorkspace((v) => !v)}
                className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>New</span>
              </button>
            </div>
            <select
              value={activeWorkspaceId ?? ''}
              onChange={(e) => handleWorkspaceChange(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-medium text-slate-900 dark:text-slate-100"
            >
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
            </select>

            {creatingWorkspace && (
              <form onSubmit={handleCreateWorkspace} className="flex gap-1.5 pt-1">
                <input
                  type="text"
                  value={newWsName}
                  onChange={(e) => setNewWsName(e.target.value)}
                  placeholder="Workspace name"
                  className="flex-1 min-w-0 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-xs"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1 bg-blue-700 text-white text-xs rounded-md cursor-pointer"
                >
                  Add
                </button>
              </form>
            )}
          </div>

          {/* Navigation Links */}
          <nav className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSection(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.id === 'approvals' && pendingApprovalsCount > 0 && (
                    <span className="font-mono tabular-nums text-[11px] text-amber-700 dark:text-amber-400 font-semibold">
                      {pendingApprovalsCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {appUser?.email || fbUser.email}
            </span>
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label="Toggle theme"
              className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            >
              {darkMode ? (
                <Sun className="w-4 h-4" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </button>
          </div>
          <button
            type="button"
            onClick={() => logOut()}
            className="w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract */}
        <header className="sticky top-0 z-20 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-6 py-3.5 flex items-center justify-between gap-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 dark:text-slate-300"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 truncate">
              <span className="font-medium text-slate-900 dark:text-white truncate">
                {activeWorkspace?.name || 'Workspace'}
              </span>
              <span aria-hidden="true">/</span>
              <span className="truncate">{activeSectionLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            {pendingApprovalsCount > 0 && section !== 'approvals' && (
              <button
                type="button"
                onClick={() => setSection('approvals')}
                className="hidden sm:inline-block text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                {pendingApprovalsCount} Approval Pending
              </button>
            )}
            <button
              type="button"
              onClick={() => setSection('orchestration')}
              className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              New Workflow Task
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-7xl w-full mx-auto space-y-6">
          {bootError && (
            <div
              role="alert"
              className="p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300 flex items-start justify-between gap-4"
            >
              <span>{bootError}</span>
              <button
                type="button"
                onClick={() => (activeWorkspaceId ? loadWorkspaceOverview(activeWorkspaceId) : bootstrap())}
                className="shrink-0 px-3 py-1 rounded-md border border-red-300 dark:border-red-800 text-xs font-medium hover:bg-red-100 dark:hover:bg-red-900/40 cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {/* Workspace Metric Strip */}
          {overview && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 no-print">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-5 py-4">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Workflow Tasks
                </div>
                <div className="font-mono tabular-nums text-xl font-semibold text-slate-900 dark:text-white mt-1">
                  {overview.tasks.length}
                </div>
              </div>
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-5 py-4">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Indexed RAG Docs
                </div>
                <div className="font-mono tabular-nums text-xl font-semibold text-slate-900 dark:text-white mt-1">
                  {overview.documents.length}
                </div>
              </div>
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-5 py-4">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  CSV Datasets
                </div>
                <div className="font-mono tabular-nums text-xl font-semibold text-slate-900 dark:text-white mt-1">
                  {overview.datasets.length}
                </div>
              </div>
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-5 py-4">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Pending Approvals
                </div>
                <div className="font-mono tabular-nums text-xl font-semibold text-slate-900 dark:text-white mt-1">
                  {pendingApprovalsCount}
                </div>
              </div>
            </div>
          )}

          {loadingWorkspace && !overview ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center text-sm text-slate-500">
              Loading workspace records from PostgreSQL...
            </div>
          ) : overview && activeWorkspaceId ? (
            <>
              {section === 'orchestration' && (
                <OrchestrationView
                  workspaceId={activeWorkspaceId}
                  tasks={overview.tasks}
                  datasets={overview.datasets}
                  selectedTaskId={selectedTaskId}
                  onSelectTask={setSelectedTaskId}
                  onRefreshWorkspace={() =>
                    loadWorkspaceOverview(activeWorkspaceId)
                  }
                  initialDraftPrompt={draftPrompt}
                />
              )}
              {section === 'agents' && (
                <AgentsView
                  agents={agents}
                  onLaunchAgentPrompt={(p) => {
                    setDraftPrompt(p);
                    setSection('orchestration');
                  }}
                />
              )}
              {section === 'rag' && (
                <DocumentRagView
                  workspaceId={activeWorkspaceId}
                  documents={overview.documents}
                  onRefreshWorkspace={() =>
                    loadWorkspaceOverview(activeWorkspaceId)
                  }
                />
              )}
              {section === 'analytics' && (
                <DataMlView
                  workspaceId={activeWorkspaceId}
                  datasets={overview.datasets}
                  onRefreshWorkspace={() =>
                    loadWorkspaceOverview(activeWorkspaceId)
                  }
                />
              )}
              {section === 'approvals' && (
                <ApprovalsAuditView
                  approvals={overview.approvals}
                  toolExecutions={overview.toolExecutions}
                  onRefreshWorkspace={() =>
                    loadWorkspaceOverview(activeWorkspaceId)
                  }
                />
              )}
              {section === 'memory' && (
                <MemoryView
                  workspaceId={activeWorkspaceId}
                  memoryItems={overview.memoryItems}
                  onRefreshWorkspace={() =>
                    loadWorkspaceOverview(activeWorkspaceId)
                  }
                />
              )}
              {section === 'chat' && (
                <SupervisorChatView workspaceId={activeWorkspaceId} />
              )}
            </>
          ) : null}
        </main>
      </div>
    </div>
  );
}
