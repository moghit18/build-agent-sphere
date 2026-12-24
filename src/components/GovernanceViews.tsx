import { Check, Plus, Send, Trash2, X } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { authFetch, readApiJson } from '../lib/firebase';
import type {
  ApprovalItem,
  ChatMessageItem,
  MemoryItem,
  ToolExecutionItem,
} from '../types/agentsphere';
import { MarkdownView } from './MarkdownView';

export function ApprovalsAuditView({
  approvals,
  toolExecutions,
  onRefreshWorkspace,
}: {
  approvals: ApprovalItem[];
  toolExecutions: ToolExecutionItem[];
  onRefreshWorkspace: () => Promise<void>;
}) {
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleDecision = async (
    approvalId: number,
    decision: 'approved' | 'rejected',
  ) => {
    setBusyId(approvalId);
    setError(null);
    try {
      const res = await authFetch(`/api/approvals/${approvalId}/decide`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          note: notes[approvalId] ?? '',
        }),
      });
      const data = await readApiJson(res);
      await onRefreshWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval update failed.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-8">
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Human Approval Queue
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Consequential actions and memory commits proposed by agents require explicit human authorization.
            </p>
          </div>
          <span className="font-mono tabular-nums text-xs text-slate-500">
            {approvals.filter((a) => a.status === 'pending').length} pending
          </span>
        </div>

        {error && (
          <div
            role="alert"
            className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        {approvals.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
            No approval requests recorded in this workspace yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {approvals.map((item) => (
              <div key={item.id} className="py-4 first:pt-0 last:pb-0 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono text-blue-700 dark:text-blue-400">
                        {item.agentSlug}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{item.actionType}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          item.status === 'approved'
                            ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                            : item.status === 'rejected'
                              ? 'text-red-700 dark:text-red-400 font-medium'
                              : 'text-amber-700 dark:text-amber-400 font-medium'
                        }
                      >
                        {item.status.toUpperCase()}
                      </span>
                    </div>
                    <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                      {item.title}
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed max-w-3xl">
                      {item.description}
                    </p>
                  </div>

                  <span className="font-mono tabular-nums text-[11px] text-slate-400">
                    {new Date(item.createdAt).toLocaleString()}
                  </span>
                </div>

                {item.status === 'pending' ? (
                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    <input
                      type="text"
                      value={notes[item.id] ?? ''}
                      onChange={(e) =>
                        setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      placeholder="Optional audit note..."
                      className="flex-1 min-w-[200px] rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                    />
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => handleDecision(item.id, 'approved')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Approve</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => handleDecision(item.id, 'rejected')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Reject</span>
                    </button>
                  </div>
                ) : (
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Decided by {item.decidedBy || 'operator'}
                    {item.decisionNote ? ` · Note: ${item.decisionNote}` : ''}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Tool Execution Audit Log
          </h2>
          <span className="font-mono tabular-nums text-xs text-slate-500">
            {toolExecutions.length} records
          </span>
        </div>

        {toolExecutions.length === 0 ? (
          <p className="text-xs text-slate-500">No tool executions logged yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-4 font-medium">Timestamp</th>
                  <th className="py-2 pr-4 font-medium">Agent</th>
                  <th className="py-2 pr-4 font-medium">Tool</th>
                  <th className="py-2 pr-4 font-medium">Status</th>
                  <th className="py-2 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {toolExecutions.map((tool) => (
                  <tr key={tool.id}>
                    <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {new Date(tool.createdAt).toLocaleString()}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-blue-700 dark:text-blue-400">
                      {tool.agentSlug}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-slate-700 dark:text-slate-300">
                      {tool.toolName}
                    </td>
                    <td className="py-2.5 pr-4 font-medium">
                      {tool.status}
                    </td>
                    <td className="py-2.5 text-slate-600 dark:text-slate-300">
                      {tool.outputSummary}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function MemoryView({
  workspaceId,
  memoryItems,
  onRefreshWorkspace,
}: {
  workspaceId: number;
  memoryItems: MemoryItem[];
  onRefreshWorkspace: () => Promise<void>;
}) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('policy');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const res = await authFetch(`/api/workspaces/${workspaceId}/memory`, {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          category,
          content: content.trim(),
        }),
      });
      await readApiJson(res);
      setTitle('');
      setContent('');
      await onRefreshWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save memory item.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (memoryId: number) => {
    setError(null);
    try {
      const res = await authFetch(
        `/api/workspaces/${workspaceId}/memory/${memoryId}`,
        { method: 'DELETE' },
      );
      await readApiJson(res);
      await onRefreshWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete memory item.');
    }
  };

  return (
    <div className="space-y-4">
      {error && (
        <div
          role="alert"
          className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
        >
          {error}
        </div>
      )}
    <div className="grid lg:grid-cols-12 gap-6 items-start">
      <section className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Store Workspace Context
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Approved memory items are automatically recalled by the Memory Agent during task planning.
          </p>
        </div>

        <form onSubmit={handleAdd} className="space-y-3">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Memory title"
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
          />
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
          >
            <option value="policy">Policy & Governance</option>
            <option value="benchmark">KPI Benchmark</option>
            <option value="insight">Task Insight</option>
            <option value="architecture">Architecture Decision</option>
          </select>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={4}
            placeholder="Contextual rule, constraint, or verified finding..."
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
          />
          <button
            type="submit"
            disabled={saving || !title.trim() || !content.trim()}
            className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-4 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{saving ? 'Embedding & Saving...' : 'Add Approved Memory'}</span>
          </button>
        </form>
      </section>

      <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Approved Workspace Memory
          </h2>
          <span className="font-mono tabular-nums text-xs text-slate-500">
            {memoryItems.length} items
          </span>
        </div>

        {memoryItems.length === 0 ? (
          <p className="text-xs text-slate-500">No contextual memory items stored yet.</p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {memoryItems.map((m) => (
              <div key={m.id} className="py-3.5 first:pt-0 last:pb-0 flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="capitalize">{m.category}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {new Date(m.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                    {m.title}
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {m.content}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleDelete(m.id)}
                  aria-label={`Delete ${m.title}`}
                  className="p-1.5 text-slate-400 hover:text-red-600 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
    </div>
  );
}

export function SupervisorChatView({ workspaceId }: { workspaceId: number }) {
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setChatError(null);
    authFetch(`/api/workspaces/${workspaceId}/chat`)
      .then((res) => readApiJson<{ messages?: ChatMessageItem[] }>(res))
      .then((data) => {
        if (!cancelled && Array.isArray(data.messages)) setMessages(data.messages);
      })
      .catch((err) => {
        if (!cancelled) {
          setChatError(err instanceof Error ? err.message : 'Unable to load chat history.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || sending) return;
    const text = input.trim();
    setInput('');
    setChatError(null);
    setSending(true);
    setMessages((prev) => [
      ...prev,
      {
        id: Date.now(),
        role: 'user',
        content: text,
        agentSlug: 'supervisor',
        createdAt: new Date().toISOString(),
      },
    ]);

    try {
      const res = await authFetch(`/api/workspaces/${workspaceId}/chat`, {
        method: 'POST',
        body: JSON.stringify({ message: text }),
      });
      const data = await readApiJson(res);
      if (data.message) {
        setMessages((prev) => [...prev, data.message]);
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'The message could not be delivered.');
      setInput(text); // give the text back so the user can retry
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col h-[620px]">
      <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
        <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
          Supervisor Direct Channel
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
          Interactive conversation grounded in approved workspace memory.
        </p>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-5">
        {messages.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
            Ask the Supervisor Agent about workspace memory, active strategy, or task scoping.
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`flex flex-col ${
                m.role === 'user' ? 'items-end' : 'items-start'
              }`}
            >
              <span className="text-[11px] font-mono text-slate-400 mb-1">
                {m.role === 'user' ? 'Operator' : 'Supervisor Agent'}
              </span>
              <div
                className={`max-w-2xl rounded-xl px-4 py-3 text-sm ${
                  m.role === 'user'
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100'
                }`}
              >
                {m.role === 'user' ? (
                  <p className="leading-relaxed">{m.content}</p>
                ) : (
                  <MarkdownView content={m.content} />
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {chatError && (
        <div
          role="alert"
          className="mx-4 mt-2 p-2.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
        >
          {chatError}
        </div>
      )}

      <form
        onSubmit={handleSend}
        className="p-4 border-t border-slate-200 dark:border-slate-800 flex items-center gap-3"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Message the Supervisor Agent..."
          className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-slate-100"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{sending ? 'Sending...' : 'Send'}</span>
        </button>
      </form>
    </section>
  );
}
