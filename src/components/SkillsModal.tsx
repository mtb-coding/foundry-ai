import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  Check,
  Download,
  FileUp,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type { SkillEntry } from '../types/harness';
import {
  normalizeSkillSlug,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  type UpsertSkillInput,
} from '../utils/skillStore';

interface SkillsModalProps {
  open: boolean;
  onClose: () => void;
  skills: SkillEntry[];
  onSaveSkill: (input: UpsertSkillInput) => void;
  onToggleSkill: (id: string, enabled: boolean) => void;
  onToggleAlwaysActive: (id: string, alwaysActive: boolean) => void;
  onDeleteSkill: (id: string) => void;
  onResetBuiltInSkills: () => void;
  onInvokeSkillInComposer?: (slug: string) => void;
}

export const SkillsModal: React.FC<SkillsModalProps> = ({
  open,
  onClose,
  skills,
  onSaveSkill,
  onToggleSkill,
  onToggleAlwaysActive,
  onDeleteSkill,
  onResetBuiltInSkills,
  onInvokeSkillInComposer,
}) => {
  const [filterTab, setFilterTab] = useState<'all' | 'enabled' | 'always' | 'custom'>('all');
  const [search, setSearch] = useState('');
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [alwaysActive, setAlwaysActive] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [importFeedback, setImportFeedback] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const filteredSkills = useMemo(() => {
    const q = search.trim().toLowerCase();
    return skills
      .filter((s) => {
        if (filterTab === 'enabled' && !s.enabled) return false;
        if (filterTab === 'always' && !(s.enabled && s.alwaysActive)) return false;
        if (filterTab === 'custom' && s.builtIn) return false;
        if (!q) return true;
        return (
          s.name.toLowerCase().includes(q) ||
          s.slug.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.updatedAt - a.updatedAt);
  }, [skills, filterTab, search]);

  if (!open) return null;

  const resetForm = () => {
    setEditingId(undefined);
    setName('');
    setSlug('');
    setSlugTouched(false);
    setDescription('');
    setInstructions('');
    setAlwaysActive(false);
    setFormOpen(false);
  };

  const openNewForm = () => {
    setEditingId(undefined);
    setName('');
    setSlug('');
    setSlugTouched(false);
    setDescription('');
    setInstructions('');
    setAlwaysActive(false);
    setFormOpen(true);
  };

  const startEdit = (skill: SkillEntry) => {
    setEditingId(skill.id);
    setName(skill.name);
    setSlug(skill.slug);
    setSlugTouched(true);
    setDescription(skill.description);
    setInstructions(skill.instructions);
    setAlwaysActive(Boolean(skill.alwaysActive));
    setFormOpen(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !instructions.trim()) return;
    onSaveSkill({
      id: editingId,
      name: name.trim(),
      slug: normalizeSkillSlug(slug.trim() || name.trim()),
      description: description.trim() || `Reusable instructions for ${name.trim()}.`,
      instructions: instructions.trim(),
      alwaysActive,
      enabled: true,
      source: editingId ? undefined : 'user',
    });
    resetForm();
  };

  const handleImportFiles = async (fileList: FileList) => {
    let importedCount = 0;
    for (const file of Array.from(fileList)) {
      try {
        const text = await file.text();
        const parsed = parseSkillMarkdown(text, file.name);
        onSaveSkill({
          name: parsed.name,
          slug: parsed.slug,
          description: parsed.description,
          instructions: parsed.instructions,
          alwaysActive: parsed.alwaysActive,
          enabled: true,
          source: 'imported',
        });
        importedCount += 1;
      } catch {
        // skip unreadable files
      }
    }
    if (importedCount > 0) {
      setImportFeedback(
        `Imported ${importedCount} skill${importedCount === 1 ? '' : 's'} from Markdown.`
      );
      window.setTimeout(() => setImportFeedback(null), 4000);
    }
  };

  const handleExportSkill = (skill: SkillEntry) => {
    const md = serializeSkillMarkdown(skill);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${skill.slug}-SKILL.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const enabledCount = skills.filter((s) => s.enabled).length;

  const fieldClass =
    'w-full px-3 py-2 text-xs bg-white dark:bg-[#16161A] border border-zinc-200 dark:border-white/[0.1] rounded-xl text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-400 dark:focus:border-white/[0.24] transition-colors';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Agent Skills"
        data-testid="skills-modal"
        className="w-full max-w-3xl max-h-[86vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-white/[0.09] bg-white dark:bg-[#16161A] shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-zinc-200/80 dark:border-white/[0.07]">
          <div className="flex items-center gap-2.5 min-w-0">
            <BookMarked className="w-4 h-4 text-zinc-500 dark:text-zinc-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 truncate">
                Skills
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                Reusable playbooks invoked with <code className="font-mono">/slug</code>, loaded via{' '}
                <code className="font-mono">read_skill</code>, or pinned always active.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close skills manager"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] shrink-0 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                data-testid="skills-new-btn"
                onClick={openNewForm}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                New Skill
              </button>
              <button
                type="button"
                data-testid="skills-import-btn"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.09] bg-transparent hover:bg-zinc-100 dark:hover:bg-white/[0.05] text-zinc-700 dark:text-zinc-300 text-xs font-medium transition-colors"
              >
                <FileUp className="w-3.5 h-3.5" />
                Import SKILL.md
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".md,.markdown,.txt"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    void handleImportFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
            </div>

            <div className="flex items-center gap-2">
              <div className="relative flex items-center">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 pointer-events-none" />
                <input
                  type="search"
                  aria-label="Filter skills"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search skills..."
                  className="w-48 pl-8 pr-2.5 py-1.5 text-xs bg-zinc-50 dark:bg-[#111113] border border-zinc-200 dark:border-white/[0.09] rounded-lg text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-400 dark:focus:border-white/[0.22] transition-colors"
                />
              </div>
              <button
                type="button"
                onClick={onResetBuiltInSkills}
                title="Restore missing or edited built-in starter skills"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                Defaults
              </button>
            </div>
          </div>

          {importFeedback && (
            <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-emerald-500/[0.08] border border-emerald-500/20 text-xs text-emerald-700 dark:text-emerald-400">
              <Check className="w-3.5 h-3.5 shrink-0" />
              {importFeedback}
            </div>
          )}

          {/* Create / Edit Form */}
          {formOpen && (
            <form
              onSubmit={handleSubmit}
              data-testid="skill-editor-form"
              className="p-4 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50/80 dark:bg-[#111113] space-y-3.5"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  {editingId ? 'Edit Skill' : 'Create Skill'}
                </span>
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
                >
                  Cancel
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="skill-name-input"
                    className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                  >
                    Skill Name
                  </label>
                  <input
                    id="skill-name-input"
                    value={name}
                    onChange={(e) => {
                      const next = e.target.value;
                      setName(next);
                      if (!slugTouched) setSlug(normalizeSkillSlug(next));
                    }}
                    placeholder="e.g. Performance Audit"
                    className={fieldClass}
                  />
                </div>
                <div>
                  <label
                    htmlFor="skill-slug-input"
                    className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                  >
                    Slash Command Slug
                  </label>
                  <div className="relative flex items-center">
                    <span className="absolute left-3 text-xs font-mono text-zinc-400">/</span>
                    <input
                      id="skill-slug-input"
                      value={slug}
                      onChange={(e) => {
                        setSlugTouched(true);
                        setSlug(e.target.value);
                      }}
                      placeholder="perf-audit"
                      className={`${fieldClass} pl-6 font-mono`}
                    />
                  </div>
                </div>
              </div>

              <div>
                <label
                  htmlFor="skill-desc-input"
                  className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                >
                  Trigger Description
                </label>
                <input
                  id="skill-desc-input"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="When should the model load and apply this skill?"
                  className={fieldClass}
                />
              </div>

              <div>
                <label
                  htmlFor="skill-instructions-input"
                  className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                >
                  Markdown Instructions (SKILL.md body)
                </label>
                <textarea
                  id="skill-instructions-input"
                  rows={5}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="# Checklist&#10;1. Inspect hot paths before changing code.&#10;2. Measure render counts and bundle impact."
                  className={`${fieldClass} font-mono resize-y leading-relaxed`}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <label className="inline-flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={alwaysActive}
                    onChange={(e) => setAlwaysActive(e.target.checked)}
                    className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
                  />
                  <span>Always active (inject into every turn)</span>
                </label>

                <button
                  type="submit"
                  data-testid="skill-save-btn"
                  disabled={!name.trim() || !instructions.trim()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950 text-xs font-medium transition-colors"
                >
                  <Check className="w-3.5 h-3.5" />
                  {editingId ? 'Save Changes' : 'Create Skill'}
                </button>
              </div>
            </form>
          )}

          {/* Filter Tabs */}
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex p-0.5 rounded-lg bg-zinc-100 dark:bg-[#111113] border border-zinc-200/70 dark:border-white/[0.06]">
              {(
                [
                  ['all', 'All'],
                  ['enabled', 'Enabled'],
                  ['always', 'Always Active'],
                  ['custom', 'Custom'],
                ] as const
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFilterTab(tab)}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                    filterTab === tab
                      ? 'bg-white dark:bg-[#222229] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
              {enabledCount}/{skills.length} enabled
            </span>
          </div>

          {/* Skills List */}
          {filteredSkills.length === 0 ? (
            <div className="py-12 text-center rounded-xl border border-dashed border-zinc-200 dark:border-white/[0.08] text-xs text-zinc-500 dark:text-zinc-400">
              No matching skills. Create one above or import a{' '}
              <code className="font-mono">SKILL.md</code> file.
            </div>
          ) : (
            <div className="space-y-2">
              {filteredSkills.map((skill) => (
                <div
                  key={skill.id}
                  data-testid={`skill-card-${skill.slug}`}
                  className={`px-4 py-3.5 rounded-xl border transition-colors ${
                    skill.enabled
                      ? 'border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/50 dark:bg-[#111113]'
                      : 'border-zinc-200/50 dark:border-white/[0.04] bg-zinc-50/30 dark:bg-[#111113]/50 opacity-60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">
                          {skill.name}
                        </span>
                        <code className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                          /{skill.slug}
                        </code>
                        <span className="text-zinc-300 dark:text-zinc-700">·</span>
                        <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                          {skill.source}
                        </span>
                        {skill.alwaysActive && skill.enabled && (
                          <>
                            <span className="text-zinc-300 dark:text-zinc-700">·</span>
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                              <Zap className="w-3 h-3" />
                              Always active
                            </span>
                          </>
                        )}
                      </div>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                        {skill.description}
                      </p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0 pt-0.5">
                      {onInvokeSkillInComposer && skill.enabled && (
                        <button
                          type="button"
                          onClick={() => {
                            onInvokeSkillInComposer(skill.slug);
                            onClose();
                          }}
                          className="px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-700 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors"
                          title={`Insert /${skill.slug} in composer`}
                        >
                          Use
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onToggleAlwaysActive(skill.id, !skill.alwaysActive)}
                        aria-label={`Toggle always active for ${skill.name}`}
                        title={
                          skill.alwaysActive
                            ? 'Pinned Always Active — click to switch to On-Demand'
                            : 'Loaded on demand — click to pin Always Active'
                        }
                        className={`p-1.5 rounded-lg transition-colors ${
                          skill.alwaysActive
                            ? 'text-amber-500 bg-amber-500/10 hover:bg-amber-500/20'
                            : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06]'
                        }`}
                      >
                        <Zap className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExportSkill(skill)}
                        aria-label={`Export ${skill.name} as SKILL.md`}
                        title="Export SKILL.md"
                        className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => startEdit(skill)}
                        aria-label={`Edit ${skill.name}`}
                        className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteSkill(skill.id)}
                        aria-label={`Delete ${skill.name}`}
                        className="p-1.5 rounded-lg text-zinc-400 hover:text-red-500 hover:bg-red-500/[0.08] transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                      <label className="inline-flex items-center pl-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={skill.enabled}
                          onChange={(e) => onToggleSkill(skill.id, e.target.checked)}
                          aria-label={`Enable ${skill.name}`}
                          className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
                        />
                      </label>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/70 dark:bg-[#111113]/80 flex items-center justify-between gap-2">
          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
            Type <code className="font-mono text-zinc-700 dark:text-zinc-200">/</code> in the chat
            box to invoke any enabled skill.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium shrink-0 transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
