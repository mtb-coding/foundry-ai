import React, { useEffect, useState } from 'react';

const BADGE_PALETTE = [
  'bg-indigo-600',
  'bg-cyan-600',
  'bg-violet-600',
  'bg-emerald-600',
  'bg-amber-600',
  'bg-rose-600',
  'bg-sky-600',
  'bg-teal-600',
] as const;

function hashDomain(domain: string): number {
  let h = 2166136261;
  for (let i = 0; i < domain.length; i++) {
    h ^= domain.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const SYNTHETIC_SKIP_DOMAINS = new Set([
  'docs.foundation-db.org',
  'benchmarks.systems-lab.org',
  'research.cloud-edge.org',
  'db-internals.dev',
  'engineering.scale-notes.io',
  'handbook.open-data.org',
  'systems.perf-journal.org',
  'archive-standards.org',
  'dev-tooling.io',
  'changelog.systems-weekly.com',
]);

function isResolvableFaviconHost(cleanDomain: string): boolean {
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(cleanDomain)) return false;
  if (SYNTHETIC_SKIP_DOMAINS.has(cleanDomain)) return false;
  if (
    cleanDomain === 'example.com' ||
    cleanDomain === 'example.org' ||
    cleanDomain === 'example.net' ||
    cleanDomain.endsWith('.example') ||
    cleanDomain.endsWith('.example.com') ||
    cleanDomain.endsWith('.example.org') ||
    cleanDomain.endsWith('.example.net')
  ) {
    return false;
  }
  return true;
}

export function getSiteFaviconMeta(domain: string, title?: string): {
  cleanDomain: string;
  initial: string;
  badgeColorClass: string;
  faviconUrl: string | null;
} {
  const cleanDomain = (domain || '').trim().toLowerCase().replace(/^www\./, '');
  const strippedSub = cleanDomain.replace(
    /^(?:docs|blog|news|research|benchmarks|engineering|en|m|api|dev)\./,
    ''
  );
  const labelSource = strippedSub || cleanDomain || (title || '').trim();
  const letterMatch = labelSource.match(/[A-Za-z]/) || labelSource.match(/[A-Za-z0-9]/);
  const initial = (letterMatch ? letterMatch[0] : '?').toUpperCase();
  const badgeColorClass =
    BADGE_PALETTE[hashDomain(cleanDomain || labelSource) % BADGE_PALETTE.length];
  const faviconUrl = isResolvableFaviconHost(cleanDomain)
    ? `https://icons.duckduckgo.com/ip3/${encodeURIComponent(cleanDomain)}.ico`
    : null;

  return { cleanDomain, initial, badgeColorClass, faviconUrl };
}

interface SiteFaviconProps {
  domain: string;
  title?: string;
  className?: string;
}

export const SiteFavicon: React.FC<SiteFaviconProps> = ({
  domain,
  title,
  className = '',
}) => {
  const { initial, badgeColorClass, faviconUrl } = getSiteFaviconMeta(domain, title);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>(
    faviconUrl ? 'loading' : 'error'
  );

  useEffect(() => {
    setStatus(faviconUrl ? 'loading' : 'error');
  }, [faviconUrl]);

  return (
    <span
      aria-hidden="true"
      data-testid="site-favicon"
      data-favicon-state={status}
      className={`relative inline-flex items-center justify-center w-3.5 h-3.5 rounded-full overflow-hidden align-middle -translate-y-[1px] shrink-0 select-none ring-1 ring-black/10 dark:ring-white/15 ${className}`}
    >
      <span
        className={`w-full h-full flex items-center justify-center text-[8.5px] font-bold leading-none text-white ${badgeColorClass}`}
      >
        {initial}
      </span>
      {faviconUrl && status !== 'error' && (
        <img
          src={faviconUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => setStatus('loaded')}
          onError={() => setStatus('error')}
          className={`absolute inset-0 w-full h-full object-cover bg-white transition-opacity duration-150 ${
            status === 'loaded' ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </span>
  );
};
