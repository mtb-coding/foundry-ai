import React, { useEffect, useState } from 'react';
import {
  Download,
  ExternalLink,
  ImageOff,
  Loader2,
  Maximize2,
  RefreshCw,
  X,
} from 'lucide-react';
import { fetchProxiedWebImage } from '../utils/webApi';
import { extractHostname, type ParsedMarkdownImage } from '../utils/markdownImages';

interface ProxiedWebImageProps {
  image: ParsedMarkdownImage;
  compact?: boolean;
}

export const ProxiedWebImage: React.FC<ProxiedWebImageProps> = ({ image, compact = false }) => {
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [retryCount, setRetryCount] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const host = extractHostname(image.linkUrl || image.url);
  const caption = image.title || image.alt;

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setStatus('loading');
    setErrorMsg('');

    fetchProxiedWebImage(image.url, controller.signal).then((res) => {
      if (!active) return;
      if (res.ok) {
        setBlobUrl(res.blobUrl);
        setStatus('loaded');
      } else {
        setBlobUrl(null);
        setErrorMsg(res.error);
        setStatus('error');
      }
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [image.url, retryCount]);

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxOpen]);

  const handleDownload = () => {
    if (!blobUrl) return;
    const safeName = (image.alt || 'web-image')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'web-image';
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = safeName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  if (status === 'loading') {
    return (
      <figure
        data-testid="proxied-web-image-loading"
        className={`rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50 dark:bg-[#16161A] overflow-hidden ${
          compact ? 'my-1.5 max-w-sm' : 'my-2.5'
        }`}
      >
        <div
          className={`flex flex-col items-center justify-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 ${
            compact ? 'h-36 px-3' : 'h-52 px-4'
          }`}
        >
          <Loader2 className="w-4 h-4 text-zinc-400 animate-spin" />
          <span className="truncate max-w-full font-medium">{caption}</span>
          {host && <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500">{host}</span>}
        </div>
      </figure>
    );
  }

  if (status === 'error' || !blobUrl) {
    return (
      <figure
        data-testid="proxied-web-image-error"
        className="my-2 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#16161A] px-3.5 py-2.5"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <ImageOff className="w-4 h-4 text-zinc-400 shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300 truncate">
                {caption}
              </div>
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                {errorMsg || 'Unable to load image'}
                {host ? ` · ${host}` : ''}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setRetryCount((c) => c + 1)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] transition-colors"
            >
              <RefreshCw className="w-3 h-3" />
              Retry
            </button>
            <a
              href={image.linkUrl || image.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] transition-colors"
            >
              <ExternalLink className="w-3 h-3" />
              Open
            </a>
          </div>
        </div>
      </figure>
    );
  }

  return (
    <>
      <figure
        data-testid="proxied-web-image"
        className={`group rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/70 dark:bg-[#16161A] overflow-hidden ${
          compact ? 'my-1.5 max-w-md' : 'my-2.5'
        }`}
      >
        <div className="relative flex items-center justify-center bg-zinc-100/70 dark:bg-[#0B0B0D] overflow-hidden">
          <img
            src={blobUrl}
            alt={image.alt}
            loading="lazy"
            onClick={() => setLightboxOpen(true)}
            className={`w-full object-contain cursor-zoom-in transition-transform duration-200 ${
              compact ? 'max-h-56' : 'max-h-[420px]'
            }`}
          />
          <button
            type="button"
            onClick={() => setLightboxOpen(true)}
            aria-label={`Expand ${image.alt}`}
            title="View full size"
            className="absolute top-2 right-2 p-1.5 rounded-lg bg-black/70 text-white [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus:opacity-100 transition-opacity hover:bg-black/90"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <figcaption
          className={`px-3 py-2 border-t border-zinc-200/80 dark:border-white/[0.07] bg-white/80 dark:bg-[#16161A] text-xs ${
            compact ? 'flex flex-col gap-1' : 'flex items-center justify-between gap-2'
          }`}
        >
          <span
            title={caption}
            className="text-zinc-800 dark:text-zinc-200 truncate min-w-0 font-medium"
          >
            {caption}
          </span>
          <div
            className={`flex items-center gap-1.5 ${
              compact ? 'justify-between w-full min-w-0' : 'shrink-0'
            }`}
          >
            <a
              href={image.linkUrl || image.url}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open source (${host || 'external link'})`}
              className={`inline-flex items-center gap-1 rounded text-[11px] font-mono text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors min-w-0 ${
                compact ? 'py-0.5 pr-1 max-w-[calc(100%-2rem)]' : 'px-1.5 py-0.5 max-w-[180px]'
              }`}
            >
              <span className="truncate">{host || 'source'}</span>
              <ExternalLink className="w-3 h-3 shrink-0" />
            </a>
            <button
              type="button"
              onClick={handleDownload}
              aria-label={`Download ${image.alt}`}
              title="Download image"
              className="p-1 rounded text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          </div>
        </figcaption>
      </figure>

      {lightboxOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={caption}
          data-testid="web-image-lightbox"
          onClick={() => setLightboxOpen(false)}
          className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-xs flex flex-col items-center justify-center p-4 sm:p-8"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-5xl max-h-[90vh] w-full flex flex-col rounded-2xl border border-white/[0.1] bg-[#141418] overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-white/[0.08] bg-[#16161A]">
              <div className="min-w-0">
                <div className="text-sm font-medium text-white truncate">{caption}</div>
                {host && <div className="text-[11px] font-mono text-zinc-400 truncate">{host}</div>}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleDownload}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium text-zinc-200 hover:bg-white/[0.08] transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </button>
                <a
                  href={image.linkUrl || image.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium text-zinc-200 hover:bg-white/[0.08] transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Source
                </a>
                <button
                  type="button"
                  onClick={() => setLightboxOpen(false)}
                  aria-label="Close image preview"
                  className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 flex items-center justify-center p-4 overflow-auto bg-[#0B0B0D]">
              <img
                src={blobUrl}
                alt={image.alt}
                className="max-w-full max-h-[76vh] object-contain rounded"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
};
