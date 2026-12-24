import { ArrowUpRight, ShieldAlert } from 'lucide-react';
import type { AgentInfo } from '../types/agentsphere';

const AGENT_PROMPTS: Record<string, string> = {
  supervisor:
    'Coordinate a cross-functional executive briefing combining workspace dataset metrics, Governance Playbook rules, and external market benchmarks.',
  planner:
    'Decompose an enterprise AI deployment roadmap for Q1-Q4 including dependencies, priorities, and human approval checkpoints.',
  research:
    'Research current enterprise multi-agent orchestration benchmarks and governance frameworks with supporting web sources.',
  data_analyst:
    'Perform full exploratory data analysis on the active CSV dataset, detailing distribution statistics, correlations, and Z-score anomalies.',
  document_intelligence:
    'Query all indexed workspace documents to extract mandatory approval thresholds, SLA targets, and QA audit criteria with chunk citations.',
  coding:
    'Design and write a clean TypeScript validation module enforcing AgentSphere approval gates and schema validation for human review.',
  machine_learning:
    'Train a regression and exponential smoothing forecast on Revenue_USD for 4 future quarters and report R-squared, RMSE, and confidence bounds.',
  memory:
    'Review existing workspace memory items and extract strategic operational takeaways from our latest telemetry for approval.',
  qa: 'Audit our active dataset trends against our Governance Playbook targets to verify numerical consistency and flag SLA gaps.',
  report:
    'Compile a board-ready executive summary report combining revenue trends, retention metrics, and operational governance posture.',
};

export function AgentsView({
  agents,
  onLaunchAgentPrompt,
}: {
  agents: AgentInfo[];
  onLaunchAgentPrompt: (prompt: string) => void;
}) {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Ten Specialized Agents
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Each specialist handles a bounded capability under Supervisor coordination and permission-controlled tool execution.
          </p>
        </div>
        <span className="font-mono tabular-nums text-xs text-slate-500 dark:text-slate-400">
          {agents.length} registered roles
        </span>
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        {agents.map((agent, index) => (
          <article
            key={agent.slug}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4"
          >
            <div className="space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums">
                      {String(index + 1).padStart(2, '0')}.
                    </span>
                    <span>{agent.role}</span>
                    {agent.requiresApproval && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                          <ShieldAlert className="w-3 h-3" />
                          Approval Gated
                        </span>
                      </>
                    )}
                  </div>
                  <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white mt-0.5">
                    {agent.name}
                  </h3>
                </div>
                <span className="font-mono text-[11px] text-slate-400">
                  {agent.slug}
                </span>
              </div>

              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {agent.description}
              </p>

              <p className="text-xs text-slate-500 dark:text-slate-400 pt-1">
                {agent.capabilities.join(' · ')}
              </p>
            </div>

            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end">
              <button
                type="button"
                onClick={() =>
                  onLaunchAgentPrompt(
                    AGENT_PROMPTS[agent.slug] ||
                      `Run a focused workflow using ${agent.name}.`,
                  )
                }
                className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 cursor-pointer whitespace-nowrap shrink-0"
              >
                <span>Delegate Task</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
