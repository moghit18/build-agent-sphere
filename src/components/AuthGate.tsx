import { ArrowRight, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { describeAuthError, signInWithGoogle } from '../lib/firebase';

export function AuthGate({
  onSignedIn,
  configError = null,
}: {
  onSignedIn: () => void;
  configError?: string | null;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async () => {
    if (configError) {
      setError(configError);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await signInWithGoogle();
      onSignedIn();
    } catch (err) {
      setError(describeAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col justify-between px-6 py-10">
      <header className="max-w-5xl w-full mx-auto flex items-center justify-between gap-8 pb-6 border-b border-slate-200 dark:border-slate-800">
        <span className="font-display text-lg font-bold tracking-tight whitespace-nowrap shrink-0">
          AgentSphere AI
        </span>
        <span className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
          Multi-Agent Intelligence Platform
        </span>
      </header>

      <main className="max-w-5xl w-full mx-auto my-auto py-12 grid lg:grid-cols-12 gap-12 items-center">
        <div className="lg:col-span-7 space-y-6">
          <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
            Enterprise Autonomous Workflow Orchestration
          </p>
          <h1
            className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white leading-tight"
            style={{ textWrap: 'balance' }}
          >
            Ten specialized agents working under centralized governance.
          </h1>
          <p className="text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
            Coordinate planning, grounded research, document RAG, exploratory CSV
            analytics, machine learning forecasting, quality assurance, and
            human-approved tool execution inside isolated PostgreSQL workspaces.
          </p>

          <div className="pt-2 flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={handleLogin}
              disabled={loading || Boolean(configError)}
              className="inline-flex items-center gap-2.5 px-5 py-2.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>{loading ? 'Signing in...' : 'Sign in with Google'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              Workspace-isolated Cloud SQL persistence
            </span>
          </div>

          {(configError || error) && (
            <div
              role="alert"
              className="p-3.5 text-sm text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg"
            >
              {configError || error}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Active Architecture Layers
          </h2>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            <div className="py-3 flex items-baseline justify-between gap-4">
              <span className="font-medium text-slate-800 dark:text-slate-200">
                Orchestration
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400 text-right">
                Supervisor · Planner · QA · Report
              </span>
            </div>
            <div className="py-3 flex items-baseline justify-between gap-4">
              <span className="font-medium text-slate-800 dark:text-slate-200">
                Specialists
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400 text-right">
                Research · Data · RAG · Coding · ML · Memory
              </span>
            </div>
            <div className="py-3 flex items-baseline justify-between gap-4">
              <span className="font-medium text-slate-800 dark:text-slate-200">
                Data Layer
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400 text-right">
                PostgreSQL · Drizzle ORM · Vector Chunks
              </span>
            </div>
            <div className="py-3 flex items-baseline justify-between gap-4">
              <span className="font-medium text-slate-800 dark:text-slate-200">
                Governance
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400 text-right">
                Human Approval Queue · Audit Logs
              </span>
            </div>
          </div>
        </div>
      </main>

      <footer className="max-w-5xl w-full mx-auto pt-6 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
        <span>AgentSphere AI</span>
        <span>Enterprise Multi-Agent Intelligence</span>
      </footer>
    </div>
  );
}
