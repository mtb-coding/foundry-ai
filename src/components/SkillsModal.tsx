import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  Check,
  Download,
  FileUp,
  Pencil,
  Plus,
  RotateCcw,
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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Agent Skills"
        data-testid="skills-modal"
        className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11141C] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <BookMarked className="w-4 h-4 text-blue-500 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white truncate">
                Agent Skills
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Reusable SKILL.md playbooks loaded on demand via <code className="font-mono">read_skill</code>, invoked with <code className="font-mono">/slug</code>, or pinned Always Active.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close skills manager"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                data-testid="skills-new-btn"
                onClick={openNewForm}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                New Skill
              </button>
              <button
                type="button"
                data-testid="skills-import-btn"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#161B26] hover:border-slate-300 dark:hover:border-slate-600 text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors"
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
              <input
                type="search"
                aria-label="Filter skills"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search skills..."
                className="w-44 px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-[#0D1017] border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={onResetBuiltInSkills}
                title="Restore missing or edited built-in starter skills"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                Defaults
              </button>
            </div>
          </div>

          {importFeedback && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300">
              <Check className="w-3.5 h-3.5 shrink-0" />
              {importFeedback}
            </div>
          )}

          {/* Create / Edit Form */}
          {formOpen && (
            <form
              onSubmit={handleSubmit}
              data-testid="skill-editor-form"
              className="p-4 rounded-xl border border-blue-500/30 bg-slate-50/80 dark:bg-[#0C0F15] space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-900 dark:text-white">
                  {editingId ? 'Edit Skill' : 'Create Skill'}
                </span>
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
                >
                  Cancel
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="skill-name-input"
                    className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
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
                    className="w-full px-3 py-2 text-xs bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="skill-slug-input"
                    className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                  >
                    Slash Command Slug
                  </label>
                  <div className="relative flex items-center">
                    <span className="absolute left-3 text-xs font-mono text-slate-400">/</span>
                    <input
                      id="skill-slug-input"
                      value={slug}
                      onChange={(e) => {
                        setSlugTouched(true);
                        setSlug(e.target.value);
                      }}
                      placeholder="perf-audit"
                      className="w-full pl-6 pr-3 py-2 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label
                  htmlFor="skill-desc-input"
                  className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                >
                  Trigger Description (shown in the model&apos;s skill catalog)
                </label>
                <input
                  id="skill-desc-input"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="When should the model load and apply this skill?"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label
                  htmlFor="skill-instructions-input"
                  className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                >
                  Markdown Instructions (SKILL.md body)
                </label>
                <textarea
                  id="skill-instructions-input"
                  rows={5}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="# Checklist&#10;1. Inspect hot paths before changing code.&#10;2. Measure render counts and bundle impact."
                  className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-[#141821] border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 resize-y"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={alwaysActive}
                    onChange={(e) => setAlwaysActive(e.target.checked)}
                    className="w-4 h-4 accent-blue-600 rounded"
                  />
                  <span>Always Active (inject full instructions into every turn)</span>
                </label>

                <button
                  type="submit"
                  data-testid="skill-save-btn"
                  disabled={!name.trim() || !instructions.trim()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-semibold"
                >
                  <Check className="w-3.5 h-3.5" />
                  {editingId ? 'Save Changes' : 'Create Skill'}
                </button>
              </div>
            </form>
          )}

          {/* Filter Tabs */}
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-[#181C26]">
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
                      ? 'bg-white dark:bg-[#242A38] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              {enabledCount}/{skills.length} enabled
            </span>
          </div>

          {/* Skills List */}
          {filteredSkills.length === 0 ? (
            <div className="py-10 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
              No matching skills. Create one above or import a <code className="font-mono">SKILL.md</code> file.
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredSkills.map((skill) => (
                <div
                  key={skill.id}
                  data-testid={`skill-card-${skill.slug}`}
                  className={`p-3.5 rounded-xl border transition-colors ${
                    skill.enabled
                      ? 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141821]'
                      : 'border-slate-200/70 dark:border-slate-800/60 bg-slate-50/60 dark:bg-[#0D1017] opacity-70'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white">
                          {skill.name}
                        </span>
                        <code className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#1C222E] text-[11px] font-mono text-blue-600 dark:text-blue-400">
                          /{skill.slug}
                        </code>
                        {skill.alwaysActive && skill.enabled && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/12 text-amber-700 dark:text-amber-300 text-[10px] font-medium">
                            <Zap className="w-2.5 h-2.5" />
                            Always Active
                          </span>
                        )}
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#1C222E] text-[10px] font-mono text-slate-500 dark:text-slate-400">
                          {skill.source}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                        {skill.description}
                      </p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {onInvokeSkillInComposer && skill.enabled && (
                        <button
                          type="button"
                          onClick={() => {
                            onInvokeSkillInComposer(skill.slug);
                            onClose();
                          }}
                          className="px-2 py-1 rounded-md text-[11px] font-mono font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 transition-colors"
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
                            ? 'Pinned Always Active — click to switch to On-Demand (read_skill)'
                            : 'Loaded on demand — click to pin Always Active'
                        }
                        className={`p-1.5 rounded-md transition-colors ${
                          skill.alwaysActive
                            ? 'text-amber-500 bg-amber-500/10 hover:bg-amber-500/20'
                            : 'text-slate-400 hover:text-amber-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Zap className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExportSkill(skill)}
                        aria-label={`Export ${skill.name} as SKILL.md`}
                        title="Export SKILL.md"
                        className="p-1.5 rounded-md text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => startEdit(skill)}
                        aria-label={`Edit ${skill.name}`}
                        className="p-1.5 rounded-md text-slate-400 hover:text-blue-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteSkill(skill.id)}
                        aria-label={`Delete ${skill.name}`}
                        className="p-1.5 rounded-md text-slate-400 hover:text-red-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                      <label className="inline-flex items-center pl-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={skill.enabled}
                          onChange={(e) => onToggleSkill(skill.id, e.target.checked)}
                          aria-label={`Enable ${skill.name}`}
                          className="w-4 h-4 accent-blue-600 rounded"
                        />
                      </label>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D1016] flex items-center justify-between gap-2">
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Tip: Type <code className="font-mono text-slate-700 dark:text-slate-200">/</code> in the chat box to invoke any enabled skill for a turn.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shrink-0"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
