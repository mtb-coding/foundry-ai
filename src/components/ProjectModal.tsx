import React, { useEffect, useRef, useState } from 'react';
import {
  FileText,
  FolderKanban,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { StudioProject, WorkspaceFile } from '../types/harness';
import { PROJECT_COLORS, PROJECT_COLOR_DOT_CLASSES, createProject } from '../utils/projectStore';
import { inferLanguageFromPath } from '../utils/harnessParser';

interface ProjectModalProps {
  open: boolean;
  project: StudioProject | null;
  onClose: () => void;
  onSave: (project: StudioProject) => void;
  onDelete?: (projectId: string) => void;
}

export const ProjectModal: React.FC<ProjectModalProps> = ({
  open,
  project,
  onClose,
  onSave,
  onDelete,
}) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [color, setColor] = useState<StudioProject['color']>('blue');
  const [files, setFiles] = useState<Record<string, WorkspaceFile>>({});
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteName, setNoteName] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    if (project) {
      setName(project.name);
      setDescription(project.description);
      setInstructions(project.instructions);
      setColor(project.color);
      setFiles({ ...project.files });
    } else {
      setName('');
      setDescription('');
      setInstructions('');
      setColor('blue');
      setFiles({});
    }
    setNoteOpen(false);
    setNoteName('');
    setNoteContent('');
    setError(null);
  }, [open, project]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleUploadProjectFiles = async (fileList: FileList) => {
    setError(null);
    const next: Record<string, WorkspaceFile> = { ...files };
    for (const file of Array.from(fileList)) {
      if (file.size > 512 * 1024) {
        setError(`Skipped ${file.name}: reference files must be under 512 KB.`);
        continue;
      }
      try {
        const text = await file.text();
        const safePath = file.name.replace(/^[/\\]+/, '');
        next[safePath] = {
          path: safePath,
          content: text,
          language: inferLanguageFromPath(safePath),
          updatedAt: Date.now(),
          createdBy: 'upload',
        };
      } catch {
        setError(`Could not read ${file.name} as text.`);
      }
    }
    setFiles(next);
  };

  const handleAddInlineNote = () => {
    const cleanName = noteName.trim().replace(/^[/\\]+/, '');
    if (!cleanName || !noteContent.trim()) return;
    const path = cleanName.includes('.') ? cleanName : `${cleanName}.md`;
    setFiles((prev) => ({
      ...prev,
      [path]: {
        path,
        content: noteContent,
        language: inferLanguageFromPath(path),
        updatedAt: Date.now(),
        createdBy: 'user',
      },
    }));
    setNoteName('');
    setNoteContent('');
    setNoteOpen(false);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Project name is required.');
      return;
    }
    if (project) {
      onSave({
        ...project,
        name: trimmedName,
        description: description.trim(),
        instructions: instructions.trim(),
        color,
        files,
        updatedAt: Date.now(),
      });
    } else {
      onSave(
        createProject({
          name: trimmedName,
          description,
          instructions,
          color,
          files,
        })
      );
    }
    onClose();
  };

  const fileEntries = Object.values(files);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={project ? 'Edit Project' : 'New Project'}
        data-testid="project-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#16161A] shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
      >
        <div className="px-5 py-4 border-b border-zinc-200/80 dark:border-white/[0.07] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <FolderKanban className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {project ? 'Edit Project' : 'Create Project'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close project dialog"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="px-3 py-2 rounded-xl border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-300">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Project Name
              </label>
              <input
                type="text"
                autoFocus
                data-testid="project-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Design System, Q3 Launch, Rust Rewrite"
                className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-[#111113] text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-400 dark:focus:border-white/25"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Accent
              </label>
              <div className="flex items-center gap-1.5 h-[38px]">
                {PROJECT_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Color ${c}`}
                    onClick={() => setColor(c)}
                    className={`w-6 h-6 rounded-full flex items-center justify-center transition-transform ${
                      color === c
                        ? 'ring-2 ring-offset-2 ring-zinc-900 dark:ring-zinc-100 dark:ring-offset-[#16161A] scale-105'
                        : 'opacity-70 hover:opacity-100'
                    }`}
                  >
                    <span className={`w-4 h-4 rounded-full ${PROJECT_COLOR_DOT_CLASSES[c]}`} />
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Description <span className="text-zinc-400 font-normal">(optional)</span>
            </label>
            <input
              type="text"
              data-testid="project-description-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short summary of what chats in this project are working on"
              className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-[#111113] text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-400 dark:focus:border-white/25"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Shared Project Instructions
            </label>
            <textarea
              rows={4}
              data-testid="project-instructions-input"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="Automatically included in every chat inside this project (coding conventions, tone, tech stack, domain rules...)"
              className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-[#111113] text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-400 dark:focus:border-white/25 leading-relaxed resize-y"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Shared Reference Files ({fileEntries.length})
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files && e.target.files.length > 0) {
                      void handleUploadProjectFiles(e.target.files);
                      e.target.value = '';
                    }
                  }}
                />
                <button
                  type="button"
                  onClick={() => setNoteOpen((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-white/[0.1] text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
                >
                  <Plus className="w-3 h-3" />
                  Add Note
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-white/[0.1] text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
                >
                  <Upload className="w-3 h-3" />
                  Upload File
                </button>
              </div>
            </div>

            {noteOpen && (
              <div className="p-3 rounded-xl border border-zinc-200 dark:border-white/[0.08] bg-zinc-50 dark:bg-[#111113] space-y-2">
                <input
                  type="text"
                  value={noteName}
                  onChange={(e) => setNoteName(e.target.value)}
                  placeholder="Filename (e.g. architecture.md or api-spec.json)"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181B] text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400 dark:focus:border-white/25"
                />
                <textarea
                  rows={3}
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder="Paste reference notes, schema, or guidelines..."
                  className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181B] text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400 dark:focus:border-white/25 resize-y"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setNoteOpen(false)}
                    className="px-2.5 py-1 rounded-lg text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={!noteName.trim() || !noteContent.trim()}
                    onClick={handleAddInlineNote}
                    className="px-2.5 py-1 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950"
                  >
                    Add File
                  </button>
                </div>
              </div>
            )}

            {fileEntries.length > 0 ? (
              <div className="rounded-xl border border-zinc-200/80 dark:border-white/[0.08] divide-y divide-zinc-200/70 dark:divide-white/[0.06] max-h-36 overflow-y-auto">
                {fileEntries.map((file) => (
                  <div
                    key={file.path}
                    className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      <span className="font-mono text-zinc-700 dark:text-zinc-200 truncate">
                        {file.path}
                      </span>
                      <span className="text-[11px] text-zinc-400 shrink-0 tabular-nums">
                        {file.content.split('\n').length}L
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove ${file.path}`}
                      onClick={() =>
                        setFiles((prev) => {
                          const next = { ...prev };
                          delete next[file.path];
                          return next;
                        })
                      }
                      className="p-1 rounded text-zinc-400 hover:text-red-500 hover:bg-red-500/10"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[11px] text-zinc-400 dark:text-zinc-500">
                Files added here are automatically shared as context across all chats in this project.
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-zinc-200/80 dark:border-white/[0.07] flex items-center justify-between gap-2">
            {project && onDelete ? (
              <button
                type="button"
                data-testid="project-delete-btn"
                onClick={() => {
                  onDelete(project.id);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete Project
              </button>
            ) : (
              <div />
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="project-save-btn"
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 transition-colors"
              >
                {project ? 'Save Changes' : 'Create Project'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
