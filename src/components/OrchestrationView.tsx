import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Play,
  Printer,
  ShieldAlert,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { authFetch, readApiJson } from '../lib/firebase';
import type {
  DatasetItem,
  TaskDetailResponse,
  TaskItem,
} from '../types/agentsphere';
import { MarkdownView } from './MarkdownView';

interface LiveEvent {
  type: string;
  agentSlug: string;
  message: string;
  timestamp: string;
}

const PRESET_PROMPTS = [
  {
    label: 'Q4 Revenue & ML Forecast Briefing',
    prompt:
      'Analyze our workspace revenue telemetry CSV, run an ML forecast for the next 4 quarters on Revenue_USD, verify alignment against our Governance Playbook retention targets, and produce an executive report.',
  },
  {
    label: 'Enterprise AI Governance Code & Policy Audit',
    prompt:
      'Review our Governance Playbook document for human approval rules, research current enterprise LLM guardrail standards, generate a TypeScript policy validator module for review, and compile an audit briefing.',
  },
  {
    label: 'Customer Support & Retention Risk Assessment',
    prompt:
      'Analyze Support_Tickets and Net_Retention_Pct trends in the dataset, check for statistical anomalies, forecast support ticket volume, and propose an operational action plan requiring approval before publishing.',
  },
];

function StatusText({ status }: { status: string }) {
  if (status === 'completed' || status === 'passed') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 className="w-3.5 h-3.5" />
        <span>{status === 'passed' ? 'QA Passed' : 'Completed'}</span>
      </span>
    );
  }
  if (status === 'awaiting_approval') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
        <ShieldAlert className="w-3.5 h-3.5" />
        <span>Awaiting Approval</span>
      </span>
    );
  }
  if (status === 'cancelled') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
        <AlertTriangle className="w-3.5 h-3.5" />
        <span>Cancelled</span>
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-400">
        <AlertTriangle className="w-3.5 h-3.5" />
        <span>Failed</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 dark:text-blue-400">
      <Clock className="w-3.5 h-3.5" />
      <span className="capitalize">{status.replace('_', ' ')}</span>
    </span>
  );
}

export function OrchestrationView({
  workspaceId,
  tasks,
  datasets,
  selectedTaskId,
  onSelectTask,
  onRefreshWorkspace,
  initialDraftPrompt,
}: {
  workspaceId: number;
  tasks: TaskItem[];
  datasets: DatasetItem[];
  selectedTaskId: number | null;
  onSelectTask: (taskId: number) => void;
  onRefreshWorkspace: () => Promise<void>;
  initialDraftPrompt?: string;
}) {
  const [prompt, setPrompt] = useState(initialDraftPrompt || '');
  const [priority, setPriority] = useState<'low' | 'medium' | 'high' | 'critical'>('high');
  const [datasetId, setDatasetId] = useState<string>(
    datasets[0] ? String(datasets[0].id) : '',
  );
  const [enableSearch, setEnableSearch] = useState(true);
  const [running, setRunning] = useState(false);
  // Aborting closes the SSE connection, which cancels the workflow on the server.
  const streamAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => streamAbortRef.current?.abort(), []);

  const handleCancel = () => {
    streamAbortRef.current?.abort();
  };
  const [liveEvents, setLiveEvents] = useState<LiveEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<TaskDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [activeTab, setActiveTab] = useState<'report' | 'runs' | 'plan' | 'events'>('report');

  useEffect(() => {
    if (initialDraftPrompt) {
      setPrompt(initialDraftPrompt);
    }
  }, [initialDraftPrompt]);

  useEffect(() => {
    if (!datasetId && datasets[0]) {
      setDatasetId(String(datasets[0].id));
    }
  }, [datasets, datasetId]);

  useEffect(() => {
    if (!selectedTaskId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoadingDetail(true);
    authFetch(`/api/tasks/${selectedTaskId}`)
      .then((res) => readApiJson<TaskDetailResponse>(res))
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load task detail.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedTaskId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || running) return;

    setRunning(true);
    setError(null);
    setLiveEvents([]);

    const controller = new AbortController();
    streamAbortRef.current = controller;
    let createdTaskId: number | null = null;
    let completed = false;

    try {
      const response = await authFetch(
        `/api/workspaces/${workspaceId}/tasks/stream`,
        {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify({
            prompt: prompt.trim(),
            priority,
            datasetId: datasetId ? Number(datasetId) : null,
            enableSearch,
          }),
        },
      );

      if (!response.ok || !response.body) {
        // Non-stream responses (validation, auth, duplicate task, missing API) carry a JSON error.
        await readApiJson(response);
        throw new Error('Failed to start workflow stream.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const handleFrame = (frame: string) => {
        let eventName = 'message';
        const dataLines: string[] = [];
        for (const l of frame.split('\n')) {
          if (l.startsWith('event:')) eventName = l.slice(6).trim();
          else if (l.startsWith('data:')) dataLines.push(l.slice(5).trim());
        }
        if (!dataLines.length) return;

        let payload: any;
        try {
          payload = JSON.parse(dataLines.join('\n'));
        } catch {
          return; // ignore a malformed frame rather than aborting the whole run
        }

        if (eventName === 'task_created' && payload.task?.id) {
          createdTaskId = payload.task.id;
          onSelectTask(payload.task.id);
        } else if (eventName === 'workflow_event') {
          setLiveEvents((prev) => [
            ...prev,
            {
              type: payload.type,
              agentSlug: payload.agentSlug,
              message: payload.message,
              timestamp: new Date().toLocaleTimeString(),
            },
          ]);
        } else if (eventName === 'done') {
          completed = true;
        } else if (eventName === 'error') {
          completed = true;
          setError(payload.error || 'Workflow execution encountered an error.');
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        frames.forEach(handleFrame);
      }
      if (buffer.trim()) handleFrame(buffer);

      if (!completed) {
        // The connection ended without a terminal event (network drop or platform timeout).
        setError(
          'The connection to the server ended before the workflow finished. Check the task history for its final status.',
        );
      } else {
        setPrompt('');
      }
    } catch (err) {
      if (controller.signal.aborted) {
        setError('Workflow cancelled.');
      } else {
        setError(
          err instanceof Error ? err.message : 'Multi-agent execution failed.',
        );
      }
    } finally {
      streamAbortRef.current = null;
      setRunning(false);
    }

    // Always resync from the server so the UI reflects the real final state.
    try {
      await onRefreshWorkspace();
      if (createdTaskId) {
        onSelectTask(createdTaskId);
        const refreshed = await authFetch(`/api/tasks/${createdTaskId}`);
        if (refreshed.ok) setDetail(await refreshed.json());
      }
    } catch {
      /* the refresh failure is secondary to the run result already shown */
    }
  };

  const handleDownloadArtifact = async (artifactId: number, filename: string) => {
    try {
      const res = await authFetch(`/api/artifacts/${artifactId}/download`);
      if (!res.ok) throw new Error('Download failed.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download artifact.');
    }
  };

  return (
    <div className="space-y-8">
      {/* Task Submission Console */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 no-print">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Submit Multi-Agent Workflow Task
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Supervisor plans execution across specialized agents, enforces QA verification, and gates consequential actions.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {PRESET_PROMPTS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => setPrompt(preset.prompt)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={3}
            placeholder="Describe a complex research, data analytics, ML forecasting, document RAG, or code review task..."
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />

          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <label className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                <span>Priority</span>
                <select
                  value={priority}
                  onChange={(e) =>
                    setPriority(e.target.value as 'low' | 'medium' | 'high' | 'critical')
                  }
                  className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </label>

              <label className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                <span>Dataset</span>
                <select
                  value={datasetId}
                  onChange={(e) => setDatasetId(e.target.value)}
                  className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 max-w-[220px]"
                >
                  <option value="">None</option>
                  {datasets.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enableSearch}
                  onChange={(e) => setEnableSearch(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span>Web Search Grounding</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={running || !prompt.trim()}
              className="inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{running ? 'Running Orchestration...' : 'Run Workflow'}</span>
            </button>
            {running && (
              <button
                type="button"
                onClick={handleCancel}
                className="inline-flex items-center gap-2 px-4 py-2 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-medium rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Cancel
              </button>
            )}
          </div>
        </form>

        {error && (
          <div
            role="alert"
            className="mt-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        {liveEvents.length > 0 && (
          <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800">
            <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2.5">
              Live Orchestration Stream
            </h3>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {liveEvents.map((ev, idx) => (
                <div
                  key={idx}
                  className="flex items-baseline justify-between gap-4 text-xs py-1 border-b border-slate-100 dark:border-slate-800/60 last:border-0"
                >
                  <div className="flex items-baseline gap-2.5 min-w-0">
                    <span className="font-mono text-[11px] text-blue-700 dark:text-blue-400 shrink-0">
                      {ev.agentSlug}
                    </span>
                    <span className="text-slate-700 dark:text-slate-300 truncate">
                      {ev.message}
                    </span>
                  </div>
                  <span className="font-mono tabular-nums text-[11px] text-slate-400 shrink-0">
                    {ev.timestamp}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Split Workspace: Task History + Selected Execution Inspector */}
      <div className="grid lg:grid-cols-12 gap-6 items-start">
        {/* Left: Task History */}
        <section className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden no-print">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Task History
            </h2>
            <span className="font-mono tabular-nums text-xs text-slate-500 dark:text-slate-400">
              {tasks.length} runs
            </span>
          </div>

          {tasks.length === 0 ? (
            <div className="p-6 text-center space-y-2">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No workflow tasks yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Select a preset above or enter your own task prompt to launch your first multi-agent run.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[600px] overflow-y-auto">
              {tasks.map((t) => {
                const active = t.id === selectedTaskId;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onSelectTask(t.id)}
                    className={`w-full text-left px-5 py-3.5 transition-colors cursor-pointer ${
                      active
                        ? 'bg-blue-50/70 dark:bg-blue-950/30'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <span className="text-sm font-medium text-slate-900 dark:text-white line-clamp-1">
                        {t.title}
                      </span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-400 shrink-0">
                        #{t.id}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <StatusText status={t.status} />
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{t.priority}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-[11px]">
                        {new Date(t.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Right: Execution Detail */}
        <section className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 min-h-[420px]">
          {loadingDetail ? (
            <div className="space-y-4 animate-pulse">
              <div className="h-6 w-2/3 bg-slate-200 dark:bg-slate-800 rounded" />
              <div className="h-4 w-1/3 bg-slate-100 dark:bg-slate-800 rounded" />
              <div className="h-48 w-full bg-slate-100 dark:bg-slate-800 rounded" />
            </div>
          ) : !detail ? (
            <div className="h-full flex flex-col items-center justify-center py-16 text-center space-y-2">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                Select a task to inspect multi-agent output
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md">
                View the Planner execution DAG, individual specialist outputs, Quality Assurance audit verdict, and downloadable executive reports.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div className="space-y-1 min-w-0">
                  <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                    {detail.task.title}
                  </h2>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <StatusText status={detail.task.status} />
                    <span aria-hidden="true">·</span>
                    <span>QA: {detail.task.qaVerdict}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {detail.agentRuns.length} agent runs
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 no-print">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Print / PDF</span>
                  </button>
                  {detail.artifacts.map((art) => (
                    <button
                      key={art.id}
                      type="button"
                      onClick={() => handleDownloadArtifact(art.id, art.name)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-400 border border-blue-200 dark:border-blue-800 rounded-lg hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{art.type === 'report_csv' ? 'Export CSV' : 'Download MD'}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Segmented Tabs */}
              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg w-fit no-print">
                {(
                  [
                    ['report', 'Executive Report'],
                    ['runs', `Agent Runs (${detail.agentRuns.length})`],
                    ['plan', 'Execution Plan'],
                    ['events', `Audit Events (${detail.events.length})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setActiveTab(key)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      activeTab === key
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {activeTab === 'report' && (
                <div className="space-y-4">
                  {detail.task.qaNotes && (
                    <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300">
                      <span className="font-semibold text-slate-900 dark:text-white">
                        QA Verification Summary:{' '}
                      </span>
                      {detail.task.qaNotes}
                    </div>
                  )}
                  {detail.task.finalReport ? (
                    <MarkdownView content={detail.task.finalReport} />
                  ) : (
                    <p className="text-sm text-slate-500">
                      Final report is being compiled or failed before completion.
                    </p>
                  )}
                </div>
              )}

              {activeTab === 'runs' && (
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {detail.agentRuns.map((run) => (
                    <div key={run.id} className="py-4 first:pt-0 last:pb-0 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-baseline gap-2.5">
                          <span className="font-mono tabular-nums text-xs text-slate-400">
                            {String(run.stepOrder).padStart(2, '0')}.
                          </span>
                          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                            {run.agentName}
                          </h3>
                        </div>
                        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                          <span>{run.status}</span>
                          <span aria-hidden="true">·</span>
                          <span>{run.durationMs} ms</span>
                        </div>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {run.inputSummary}
                      </p>
                      <div className="pt-1">
                        <MarkdownView content={run.outputContent} />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {activeTab === 'plan' && (
                <div className="space-y-4">
                  {detail.plan ? (
                    <>
                      <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                        {detail.plan.strategy}
                      </p>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                              <th className="py-2 pr-3 font-medium">Step</th>
                              <th className="py-2 pr-3 font-medium">Specialist Agent</th>
                              <th className="py-2 pr-3 font-medium">Objective</th>
                              <th className="py-2 pr-3 font-medium">Priority</th>
                              <th className="py-2 font-medium">Depends On</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                            {detail.plan.steps.map((s) => (
                              <tr key={s.stepNumber}>
                                <td className="py-2.5 pr-3 font-mono tabular-nums text-slate-500">
                                  {s.stepNumber}
                                </td>
                                <td className="py-2.5 pr-3 font-mono text-blue-700 dark:text-blue-400">
                                  {s.agentSlug}
                                </td>
                                <td className="py-2.5 pr-3 text-slate-900 dark:text-slate-100">
                                  {s.title}
                                </td>
                                <td className="py-2.5 pr-3 capitalize text-slate-600 dark:text-slate-300">
                                  {s.priority}
                                </td>
                                <td className="py-2.5 font-mono tabular-nums text-slate-500">
                                  {s.dependsOn.length ? s.dependsOn.join(', ') : 'Root'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : (
                    <p className="text-sm text-slate-500">No execution plan recorded.</p>
                  )}
                </div>
              )}

              {activeTab === 'events' && (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {detail.events.map((ev) => (
                    <div
                      key={ev.id}
                      className="py-2.5 flex items-baseline justify-between gap-4 text-xs"
                    >
                      <div className="flex items-baseline gap-2.5 min-w-0">
                        <span className="font-mono text-blue-700 dark:text-blue-400 shrink-0">
                          {ev.agentSlug}
                        </span>
                        <span className="text-slate-700 dark:text-slate-300">
                          {ev.message}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-[11px] text-slate-400 shrink-0">
                        {new Date(ev.createdAt).toLocaleTimeString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
