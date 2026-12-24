import { FileText, Search, Upload } from 'lucide-react';
import React, { useState } from 'react';
import { authFetch, readApiJson } from '../lib/firebase';
import type { DocumentItem } from '../types/agentsphere';
import { MarkdownView } from './MarkdownView';

interface RagCitation {
  documentName: string;
  chunkIndex: number;
  similarity: number;
  content: string;
}

export function DocumentRagView({
  workspaceId,
  documents,
  onRefreshWorkspace,
}: {
  workspaceId: number;
  documents: DocumentItem[];
  onRefreshWorkspace: () => Promise<void>;
}) {
  const [docName, setDocName] = useState('');
  const [docContent, setDocContent] = useState('');
  const [uploading, setUploading] = useState(false);
  const [question, setQuestion] = useState('');
  const [querying, setQuerying] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  const [citations, setCitations] = useState<RagCitation[]>([]);
  const [error, setError] = useState<string | null>(null);

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setDocName(file.name);
    const text = await file.text();
    setDocContent(text);
  };

  const handleIndexDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!docName.trim() || !docContent.trim()) return;
    setUploading(true);
    setError(null);
    try {
      const res = await authFetch(`/api/workspaces/${workspaceId}/documents`, {
        method: 'POST',
        body: JSON.stringify({
          name: docName.trim(),
          content: docContent.trim(),
          mimeType: 'text/plain',
        }),
      });
      const data = await readApiJson(res);
      setDocName('');
      setDocContent('');
      await onRefreshWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Document indexing failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleQuery = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim()) return;
    setQuerying(true);
    setError(null);
    try {
      const res = await authFetch(
        `/api/workspaces/${workspaceId}/documents/query`,
        {
          method: 'POST',
          body: JSON.stringify({ question: question.trim() }),
        },
      );
      const data = await readApiJson(res);
      setAnswer(data.answer);
      setCitations(data.citations || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'RAG query failed.');
    } finally {
      setQuerying(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid lg:grid-cols-12 gap-6 items-start">
        {/* Upload & Indexed Corpus */}
        <section className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Index Enterprise Document
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Text is split into semantic chunks, embedded into vectors, and stored in PostgreSQL.
            </p>
          </div>

          <form onSubmit={handleIndexDocument} className="space-y-3">
            <label className="flex items-center justify-center gap-2 px-4 py-2.5 border border-dashed border-slate-300 dark:border-slate-700 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer">
              <Upload className="w-4 h-4" />
              <span>Load .txt, .md, .csv, or .json file</span>
              <input
                type="file"
                accept=".txt,.md,.csv,.json,.log"
                onChange={handleFileSelect}
                className="sr-only"
              />
            </label>

            <input
              type="text"
              value={docName}
              onChange={(e) => setDocName(e.target.value)}
              placeholder="Document title (e.g. Q4_Compliance_Policy.md)"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
            />

            <textarea
              value={docContent}
              onChange={(e) => setDocContent(e.target.value)}
              rows={5}
              placeholder="Or paste document text directly for vector indexing..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
            />

            <button
              type="submit"
              disabled={uploading || !docName.trim() || !docContent.trim()}
              className="w-full py-2 px-4 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors cursor-pointer"
            >
              {uploading ? 'Generating Vector Embeddings...' : 'Index Document'}
            </button>
          </form>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-900 dark:text-white">
                Indexed Documents
              </span>
              <span className="font-mono tabular-nums text-slate-500">
                {documents.length} files
              </span>
            </div>

            {documents.length === 0 ? (
              <p className="text-xs text-slate-500">
                No documents indexed in this workspace yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {documents.map((doc) => (
                  <div
                    key={doc.id}
                    className="py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                        {doc.name}
                      </span>
                    </div>
                    <span className="font-mono tabular-nums text-slate-500 shrink-0">
                      {doc.chunkCount} chunks
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Semantic RAG Query */}
        <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Document Intelligence RAG Query
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Retrieve top-scoring vector chunks by cosine similarity and generate citation-grounded answers.
            </p>
          </div>

          <form onSubmit={handleQuery} className="flex gap-2.5">
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask a question across your indexed documents..."
              className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-slate-100"
            />
            <button
              type="submit"
              disabled={querying || !question.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              <span>{querying ? 'Searching...' : 'Query RAG'}</span>
            </button>
          </form>

          {error && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
            >
              {error}
            </div>
          )}

          {answer ? (
            <div className="space-y-5 pt-2">
              <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
                  Grounded Answer
                </h3>
                <MarkdownView content={answer} />
              </div>

              <div className="space-y-3">
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Supporting Chunk Citations
                </h3>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {citations.map((c, idx) => (
                    <div key={idx} className="py-3 first:pt-0 space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-900 dark:text-white">
                          [{idx + 1}] {c.documentName} · Chunk #{c.chunkIndex}
                        </span>
                        <span className="font-mono tabular-nums text-blue-700 dark:text-blue-400">
                          {c.similarity}% similarity
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                        {c.content}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="py-12 text-center space-y-2">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                Ready for grounded document Q&A
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Try asking: &ldquo;What actions require mandatory human approval?&rdquo; or &ldquo;What are our Q4 Net Retention targets?&rdquo;
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
