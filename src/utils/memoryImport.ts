import { MemoryEntry } from '../types/harness';

/**
 * Simple, natural copy-paste prompt users can drop into ChatGPT, Claude, Gemini,
 * or Perplexity to export everything the other AI remembers about them.
 * Foundry's own model then parses and sorts that raw export into clean atomic units.
 */
export const EXTERNAL_MEMORY_EXPORT_PROMPT = `Please share everything you remember about me — my background, preferences, technical stack, tools, ongoing projects, communication style, and any recurring rules or instructions. Include everything stored in your memory (skip any passwords or sensitive secrets).`;

/**
 * System prompt given to Foundry's configured LLM to semantically parse a raw
 * pasted export from another AI into atomic, single-topic memory units optimized
 * for embedding retrieval.
 */
export const MEMORY_EXTRACTION_SYSTEM_PROMPT = `You are a memory extraction engine for Foundry, a local AI workspace.
Your job is to read a raw dump of user memories exported from another AI assistant and split it into clean, atomic, single-topic memory units optimized for semantic embedding search.

Rules:
- Split unrelated facts into SEPARATE memory units so each embedding vector represents one clear topic (e.g., keep coding stack, communication style, location/timezone, hardware/local AI setup, and each project in distinct units).
- Keep tightly related details about the SAME topic together in one concise 1-2 sentence unit.
- Give each unit a short, specific title (2-5 words, e.g. "Frontend Tech Stack", "Communication Style", "Local GPU Setup").
- Drop conversational filler, duplicates, one-off trivia, or secrets/passwords.
- Reply ONLY with a valid JSON array of objects: [{"title": "...", "content": "..."}]. No markdown fences, no commentary.`;

export interface ParsedImportedMemory {
  id: string;
  title: string;
  content: string;
  selected: boolean;
  isDuplicate: boolean;
  duplicateReason?: string;
  /** Set when this atomic memory was automatically split out of a larger multi-topic paragraph/bullet. */
  wasAutoSplit?: boolean;
}

export interface ParseImportedMemoriesOptions {
  /** Split multi-sentence paragraphs and catch-all bullets with unrelated topics into atomic memories (default: true). */
  splitUnrelated?: boolean;
}

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'so', 'as', 'at', 'by', 'for', 'in', 'into',
  'of', 'on', 'to', 'up', 'with', 'from', 'about', 'over', 'after', 'before', 'between', 'under',
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must',
  'i', 'me', 'my', 'myself', 'we', 'our', 'you', 'your', 'he', 'she', 'it', 'its', 'they', 'them', 'their',
  'user', 'users', 'this', 'that', 'these', 'those', 'here', 'there', 'very', 'really', 'just', 'also',
  'prefer', 'prefers', 'preferred', 'like', 'likes', 'love', 'loves', 'use', 'uses', 'using', 'used',
  'want', 'wants', 'always', 'never', 'usually', 'often', 'currently', 'working', 'work', 'works',
  'make', 'makes', 'keep', 'keeps', 'write', 'writes', 'build', 'builds', 'building',
]);

const GENERIC_CATCHALL_TITLES = new Set([
  'about', 'about me', 'profile', 'user', 'user profile', 'user info', 'general', 'summary',
  'overview', 'background', 'bio', 'preferences', 'general preferences', 'notes', 'misc',
  'miscellaneous', 'other', 'facts', 'memories', 'memory', 'imported memory', 'details', 'info',
]);

const CONTINUATION_STARTER_RE =
  /^(?:it|its|it's|this|that|these|those|they|them|their|specifically|for example|for instance|e\.g\.|in particular|especially|furthermore|moreover|additionally|however|otherwise|instead)\b/i;

type TopicDomain =
  | 'coding'
  | 'communication'
  | 'project'
  | 'hardware'
  | 'location'
  | 'personal'
  | 'workflow'
  | 'general';

const DOMAIN_PATTERNS: Array<{ domain: TopicDomain; re: RegExp; label: string }> = [
  {
    domain: 'communication',
    re: /\b(?:concise|verbose|fluff|tone|direct|bullet|bullets|explain|explanation|explanations|brief|short answers?|communication|formatting|markdown|table|tables|polite|casual|formal|sarcasm|emoji|emojis|no intro|skip preamble)\b/i,
    label: 'Communication Style',
  },
  {
    domain: 'location',
    re: /\b(?:timezone|time zone|pacific|eastern|central|mountain|utc|gmt|pst|pdt|est|edt|cet|ist|jst|lives? in|based in|located in|city|country|seattle|san francisco|new york|london|tokyo|berlin|toronto|austin|california|india|europe|uk|usa)\b/i,
    label: 'Location & Timezone',
  },
  {
    domain: 'hardware',
    re: /\b(?:rtx|gpu|vram|macbook|apple silicon|m1|m2|m3|m4|ram|gb|ollama|llama\.cpp|lm studio|vllm|mlx|local model|local models|cuda|cpu|linux|ubuntu|macos|windows|wsl|arch linux)\b/i,
    label: 'Local Hardware & Runtime',
  },
  {
    domain: 'coding',
    re: /\b(?:typescript|javascript|python|rust|go|golang|java|c\+\+|swift|kotlin|react|vue|svelte|next\.js|nextjs|node\.js|nodejs|tailwind|css|html|sql|postgres|sqlite|docker|kubernetes|git|neovim|vim|vscode|cursor|pnpm|npm|yarn|bun|pytest|jest|vitest|node:test|unit tests?|strict mode|lint|eslint|prettier|refactor|functional|oop)\b/i,
    label: 'Tech Stack & Coding',
  },
  {
    domain: 'project',
    re: /\b(?:building|developing|creating|startup|saas|app|application|harness|studio|game|indie|repo|repository|project|product|platform|side project|client work)\b/i,
    label: 'Active Project',
  },
  {
    domain: 'workflow',
    re: /\b(?:workflow|routine|schedule|morning|evening|daily|weekly|calendar|notion|obsidian|linear|jira|slack|figma|github|ci\/cd|deploy|deployment|branch|commit|pr|pull request)\b/i,
    label: 'Workflow & Tools',
  },
  {
    domain: 'personal',
    re: /\b(?:hobby|hobbies|music|guitar|piano|coffee|tea|diet|vegetarian|vegan|allergy|allergies|dog|cat|pet|family|kids|travel|fitness|running|gym|cycling|cooking|books?|reading|movies?|gaming)\b/i,
    label: 'Personal Preferences',
  },
];

function normalizeForCompare(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMeaningfulTokens(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9+#._-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  return new Set(words);
}

function detectTopicDomains(text: string): Set<TopicDomain> {
  const hits = new Set<TopicDomain>();
  for (const entry of DOMAIN_PATTERNS) {
    if (entry.re.test(text)) {
      hits.add(entry.domain);
    }
  }
  return hits;
}

function detectPrimaryDomainLabel(text: string): string | null {
  for (const entry of DOMAIN_PATTERNS) {
    if (entry.re.test(text)) {
      return entry.label;
    }
  }
  return null;
}

/**
 * Splits a block of prose into clean sentences while protecting common
 * abbreviations, version numbers, decimals, and tech names like `Node.js` or `Next.js`.
 */
export function splitIntoSentences(text: string): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];

  // Protect dotted abbreviations, URLs, and framework names from false sentence splits
  const placeholders: string[] = [];
  const protect = (match: string) => {
    const idx = placeholders.push(match) - 1;
    return `__PH${idx}__`;
  };

  let safe = normalized
    .replace(/https?:\/\/\S+/gi, protect)
    .replace(/\b(?:e\.g|i\.e|vs|etc|dr|mr|mrs|ms|prof|sr|jr|st|fig|no|approx)\./gi, protect)
    .replace(/\b[A-Za-z0-9_-]+\.(?:js|ts|tsx|jsx|py|rs|go|md|json|yaml|yml|css|html|sql|cpp|net|io|ai|dev|com|org)\b/gi, protect)
    .replace(/\bv?\d+\.\d+(?:\.\d+)*/g, protect);

  // Split on sentence-ending punctuation followed by whitespace + start of next sentence,
  // or semicolons separating independent clauses.
  const rawParts = safe
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])|;\s+(?=[A-Za-z0-9])/)
    .map((part) =>
      part
        .replace(/__PH(\d+)__/g, (_, n) => placeholders[Number(n)] ?? '')
        .trim()
    )
    .filter(Boolean);

  return rawParts;
}

/**
 * Determines whether two sentences are topically related enough to remain
 * inside the same atomic memory unit for semantic embedding retrieval.
 */
export function areSentencesRelated(prevSentence: string, nextSentence: string): boolean {
  const trimmedNext = nextSentence.trim();
  if (!trimmedNext) return true;

  // Explicit pronoun/discourse continuation almost always elaborates the previous sentence
  if (CONTINUATION_STARTER_RE.test(trimmedNext)) {
    return true;
  }

  const prevTokens = extractMeaningfulTokens(prevSentence);
  const nextTokens = extractMeaningfulTokens(trimmedNext);

  let sharedTokens = 0;
  for (const tok of nextTokens) {
    if (prevTokens.has(tok)) sharedTokens++;
  }

  const minLen = Math.min(prevTokens.size, nextTokens.size);
  const overlapRatio = minLen > 0 ? sharedTokens / minLen : 0;

  // Strong lexical overlap -> definitely same topic
  if (sharedTokens >= 2 || overlapRatio >= 0.34) {
    return true;
  }

  const prevDomains = detectTopicDomains(prevSentence);
  const nextDomains = detectTopicDomains(trimmedNext);

  // If both clearly map to distinct domains with zero domain overlap, split them!
  if (prevDomains.size > 0 && nextDomains.size > 0) {
    let sharedDomain = false;
    for (const d of nextDomains) {
      if (prevDomains.has(d)) {
        sharedDomain = true;
        break;
      }
    }
    if (!sharedDomain) return false;
    // Same domain AND either short elaboration or at least 1 shared token -> keep together
    if (sharedTokens >= 1 || (prevDomains.size === 1 && nextDomains.size === 1)) {
      return true;
    }
  }

  // Single shared concrete token with no conflicting domain -> related
  if (sharedTokens >= 1) {
    return true;
  }

  // Otherwise, two independent factual sentences with zero overlap should be separate atomic memories
  return false;
}

function deriveTitleFromContent(content: string): string {
  const cleaned = content
    .replace(
      /^(?:i am |i'm |i |the user |user |prefers? |likes? |loves? |uses? |works? (?:on|with|in|at) |lives? in |based in |currently |always |never |usually |keep |avoid )/i,
      ''
    )
    .trim();

  const words = (cleaned || content)
    .replace(/[()[\]]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5);
  let title = words.join(' ').replace(/[,:;.!?-]+$/, '');
  if (!title) {
    title = detectPrimaryDomainLabel(content) || 'Imported Memory';
  }
  if (title.length > 48) {
    title = title.slice(0, 45).trimEnd() + '…';
  }
  return title.charAt(0).toUpperCase() + title.slice(1);
}

/**
 * Splits a single raw memory item into multiple smaller, topically-focused
 * atomic memory units whenever it bundles unrelated facts together.
 */
export function splitIntoAtomicFacts(
  rawTitle: string,
  rawContent: string,
  options?: { hasExplicitTitle?: boolean }
): Array<{ title: string; content: string; wasAutoSplit: boolean }> {
  const content = rawContent.trim();
  const title = rawTitle.trim();
  if (!content) return [];

  const sentences = splitIntoSentences(content);
  if (sentences.length <= 1) {
    return [{ title: title || deriveTitleFromContent(content), content, wasAutoSplit: false }];
  }

  // Group contiguous sentences that are topically related
  const clusters: string[][] = [[sentences[0]]];
  for (let i = 1; i < sentences.length; i++) {
    const currentCluster = clusters[clusters.length - 1];
    const clusterCombined = currentCluster.join(' ');
    const candidate = sentences[i];

    // Check relatedness against both the previous sentence and the active cluster
    if (
      areSentencesRelated(currentCluster[currentCluster.length - 1], candidate) ||
      areSentencesRelated(clusterCombined, candidate)
    ) {
      currentCluster.push(candidate);
    } else {
      clusters.push([candidate]);
    }
  }

  // If everything stayed in 1 cohesive cluster, keep original title & content intact
  if (clusters.length === 1) {
    return [{ title: title || deriveTitleFromContent(content), content, wasAutoSplit: false }];
  }

  const isCatchAllTitle =
    !title ||
    !options?.hasExplicitTitle ||
    GENERIC_CATCHALL_TITLES.has(title.toLowerCase());

  return clusters.map((group) => {
    const unitContent = group
      .map((s) => (/[.!?]$/.test(s) ? s : `${s}.`))
      .join(' ');
    const specificTitle = deriveTitleFromContent(unitContent);
    const domainLabel = detectPrimaryDomainLabel(unitContent);

    let unitTitle: string;
    if (isCatchAllTitle) {
      unitTitle = domainLabel && specificTitle.length < 10 ? domainLabel : specificTitle;
    } else {
      // Keep meaningful section/heading context unless the cluster clearly jumped to a distinct domain
      const titleDomains = detectTopicDomains(title);
      const unitDomains = detectTopicDomains(unitContent);
      const sharesDomainWithTitle =
        titleDomains.size > 0 &&
        Array.from(unitDomains).some((d) => titleDomains.has(d));
      if (sharesDomainWithTitle && !specificTitle.toLowerCase().startsWith(title.toLowerCase())) {
        unitTitle = `${title}: ${specificTitle}`.slice(0, 64);
      } else {
        unitTitle = specificTitle;
      }
    }

    return {
      title: unitTitle,
      content: unitContent,
      wasAutoSplit: true,
    };
  });
}

function cleanLinePrefix(line: string): string {
  return line
    .trim()
    .replace(/^[-*•–—]\s+/, '')
    .replace(/^\d+[.)]\s+/, '')
    .trim();
}

function tryParseJsonMemories(
  raw: string
): Array<{ title: string; content: string; hasExplicitTitle: boolean }> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  if (!candidate.startsWith('[') && !candidate.startsWith('{')) return null;

  try {
    const parsed = JSON.parse(candidate);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.memories)
      ? parsed.memories
      : Array.isArray(parsed?.items)
      ? parsed.items
      : null;
    if (!list) return null;

    const results: Array<{ title: string; content: string; hasExplicitTitle: boolean }> = [];
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) {
        const content = item.trim();
        results.push({
          title: deriveTitleFromContent(content),
          content,
          hasExplicitTitle: false,
        });
      } else if (item && typeof item === 'object') {
        const rawContent = String(
          item.content ?? item.fact ?? item.memory ?? item.value ?? item.text ?? item.description ?? ''
        ).trim();
        const rawTitle = String(item.title ?? item.key ?? item.topic ?? item.category ?? '').trim();
        if (rawContent) {
          results.push({
            title: rawTitle || deriveTitleFromContent(rawContent),
            content: rawContent,
            hasExplicitTitle: Boolean(rawTitle),
          });
        }
      }
    }
    return results.length > 0 ? results : null;
  } catch {
    return null;
  }
}

/**
 * Parses pasted memory exports from ChatGPT, Claude, Gemini, JSON exports,
 * Markdown lists (`- **Title**: Content`), or freeform prose paragraphs into
 * atomic, deduplicated candidate memories optimized for semantic embedding search.
 */
export function parseImportedMemories(
  rawText: string,
  existingMemories: MemoryEntry[] = [],
  options: ParseImportedMemoriesOptions = {}
): ParsedImportedMemory[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  const splitUnrelated = options.splitUnrelated !== false;

  const existingTitleSet = new Set(existingMemories.map((m) => normalizeForCompare(m.title)));
  const existingContentSet = new Set(existingMemories.map((m) => normalizeForCompare(m.content)));

  const rawItems: Array<{ title: string; content: string; hasExplicitTitle: boolean }> = [];

  const fromJson = tryParseJsonMemories(trimmed);
  if (fromJson) {
    rawItems.push(...fromJson);
  } else {
    const unfenced = trimmed
      .replace(/^```(?:markdown|md|text)?\s*\n?/i, '')
      .replace(/\n?```\s*$/, '');

    const lines = unfenced.split(/\r?\n/);
    let currentHeading = '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (/^---+$/.test(line) || /^===+$/.test(line)) continue;

      const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
      if (headingMatch) {
        currentHeading = headingMatch[1].replace(/[*_`]/g, '').trim();
        continue;
      }

      if (
        /^(here (is|are)|sure[,!]|certainly[,!]|below (is|are)|i('ve| have) compiled)/i.test(line) &&
        line.endsWith(':')
      ) {
        continue;
      }

      const cleaned = cleanLinePrefix(line);
      if (!cleaned || cleaned.length < 4) continue;

      const boldTitleMatch = cleaned.match(/^\*\*(.+?)\*\*\s*(?:[:—–-]\s*|\s+)(.+)$/);
      if (boldTitleMatch) {
        const title = boldTitleMatch[1].replace(/[:—–-]+$/, '').trim();
        const content = boldTitleMatch[2].trim();
        if (title && content) {
          rawItems.push({ title, content, hasExplicitTitle: true });
          continue;
        }
      }

      const colonMatch = cleaned.match(/^([^:]{2,55}):\s+(.+)$/);
      if (colonMatch && !/^https?$/i.test(colonMatch[1].trim())) {
        const title = colonMatch[1].replace(/[*_`]/g, '').trim();
        const content = colonMatch[2].trim();
        if (title && content) {
          rawItems.push({ title, content, hasExplicitTitle: true });
          continue;
        }
      }

      const content = cleaned.replace(/^\*\*(.+)\*\*$/, '$1').trim();
      if (content.length >= 4) {
        const derived = deriveTitleFromContent(content);
        const hasHeading = Boolean(currentHeading);
        const title =
          hasHeading && !derived.toLowerCase().startsWith(currentHeading.toLowerCase())
            ? `${currentHeading}: ${derived}`.slice(0, 56)
            : derived;
        rawItems.push({
          title: hasHeading ? currentHeading : title,
          content,
          hasExplicitTitle: hasHeading,
        });
      }
    }
  }

  // Optionally expand multi-topic paragraphs or catch-all bullets into atomic memory units
  const expandedItems: Array<{ title: string; content: string; wasAutoSplit: boolean }> = [];
  for (const item of rawItems) {
    if (splitUnrelated) {
      const units = splitIntoAtomicFacts(item.title, item.content, {
        hasExplicitTitle: item.hasExplicitTitle,
      });
      if (units.length === 1 && !units[0].wasAutoSplit && item.hasExplicitTitle) {
        // Re-apply heading + derived title formatting for plain lines under a heading
        const isHeadingOnly =
          !item.title.includes(':') &&
          !GENERIC_CATCHALL_TITLES.has(item.title.toLowerCase()) &&
          units[0].title === item.title &&
          !rawItems.some((r) => r === item && r.content === item.title);
        if (isHeadingOnly && !item.content.toLowerCase().startsWith(item.title.toLowerCase())) {
          // Keep explicit title as-is (e.g. "Primary Stack") unless it came from a markdown heading with multiple bullets
          expandedItems.push({
            title: item.title,
            content: item.content,
            wasAutoSplit: false,
          });
        } else {
          expandedItems.push(units[0]);
        }
      } else {
        expandedItems.push(...units);
      }
    } else {
      expandedItems.push({
        title: item.title || deriveTitleFromContent(item.content),
        content: item.content,
        wasAutoSplit: false,
      });
    }
  }

  // Disambiguate identical titles that emerged from a heading with multiple bullets
  const titleCounts = new Map<string, number>();
  for (const item of expandedItems) {
    const key = item.title.toLowerCase();
    titleCounts.set(key, (titleCounts.get(key) || 0) + 1);
  }
  const finalizedItems = expandedItems.map((item) => {
    if ((titleCounts.get(item.title.toLowerCase()) || 0) > 1) {
      const derived = deriveTitleFromContent(item.content);
      if (derived.toLowerCase() !== item.title.toLowerCase()) {
        return {
          ...item,
          title: `${item.title}: ${derived}`.slice(0, 64),
        };
      }
    }
    return item;
  });

  const seenContent = new Set<string>();
  const parsed: ParsedImportedMemory[] = [];

  for (let i = 0; i < finalizedItems.length; i++) {
    const title = finalizedItems[i].title.slice(0, 80).trim() || 'Imported Memory';
    const content = finalizedItems[i].content.slice(0, 800).trim();
    if (!content) continue;

    const normTitle = normalizeForCompare(title);
    const normContent = normalizeForCompare(content);

    if (seenContent.has(normContent)) continue;
    seenContent.add(normContent);

    const matchesExistingContent = existingContentSet.has(normContent);
    const matchesExistingTitle = normTitle.length >= 4 && existingTitleSet.has(normTitle);
    const isDuplicate = matchesExistingContent || matchesExistingTitle;

    parsed.push({
      id: `imp-${i}-${normTitle.slice(0, 16).replace(/\s+/g, '-')}`,
      title,
      content,
      selected: !isDuplicate,
      isDuplicate,
      duplicateReason: matchesExistingContent
        ? 'Exact match already saved'
        : matchesExistingTitle
        ? 'Same title already exists'
        : undefined,
      wasAutoSplit: finalizedItems[i].wasAutoSplit,
    });
  }

  return parsed;
}

/**
 * Parses the LLM's structured extraction output (JSON array, fenced JSON, or
 * fallback bullet list) into deduplicated candidate memories ready for review.
 */
export function parseModelMemoryExtractionResponse(
  rawModelOutput: string,
  existingMemories: MemoryEntry[] = []
): ParsedImportedMemory[] {
  const cleaned = rawModelOutput
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
  if (!cleaned) return [];

  // Extract JSON array substring if the model wrapped it with brief prose or markdown fences
  const arrayMatch = cleaned.match(/\[[\s\S]*\]/);
  if (arrayMatch) {
    const parsedFromJson = parseImportedMemories(arrayMatch[0], existingMemories, {
      splitUnrelated: true,
    });
    if (parsedFromJson.length > 0) {
      return parsedFromJson;
    }
  }

  return parseImportedMemories(cleaned, existingMemories, { splitUnrelated: true });
}
