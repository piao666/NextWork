import React, { useEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import type { Artifact } from '@/types/artifact';

import { usePreviewDiagnostics } from '../PreviewDiagnosticsProvider';
import { localizeArtifactErrorText } from './errorText';

const t = (key: string) => i18nService.t(key);

interface HtmlRendererProps {
  artifact: Artifact;
}

const HASH_NAV_INTERCEPTOR = `<script>document.addEventListener('click',function(e){var a=e.target&&(e.target.closest?e.target.closest('a'):e.target);if(!a||a.tagName!=='A')return;var h=a.getAttribute('href');if(!h||h.charAt(0)!=='#')return;e.preventDefault();var id=h.slice(1);if(!id){window.scrollTo({top:0,behavior:'smooth'});return;}var el=document.getElementById(id)||document.querySelector('[name="'+id+'"]');if(el)el.scrollIntoView({behavior:'smooth'});});</script>`;

function injectHashNavInterceptor(html: string): string {
  if (html.includes('</body>')) {
    return html.replace('</body>', HASH_NAV_INTERCEPTOR + '</body>');
  }
  if (html.includes('</html>')) {
    return html.replace('</html>', HASH_NAV_INTERCEPTOR + '</html>');
  }
  return html + HASH_NAV_INTERCEPTOR;
}

/**
 * File-based HTML: served via local HTTP server for full Chrome-like fidelity.
 */
const FileBasedHtmlRenderer: React.FC<{ artifact: Artifact }> = ({ artifact }) => {
  const diag = usePreviewDiagnostics();
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // When the backing file is missing/unreadable but inline content is
  // available, fall back to the sandboxed srcDoc renderer instead of a dead
  // error state.
  const [useInlineFallback, setUseInlineFallback] = useState(false);
  const sessionIdRef = useRef<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (!artifact.filePath) return;

    let cancelled = false;

    const setupSession = async () => {
      try {
        diag.report('html.session.start', 'info', {
          filePath: artifact.filePath,
          hasInlineContent: Boolean(artifact.content),
        });
        const result = await window.electron.artifact.createPreviewSession(artifact.filePath!);
        if (cancelled) {
          // 卸载发生在这个 await 期间：主进程已经把预览会话建好了（进了预览
          // 服务器的 sessions Map）。不在这里收掉，每次切走都会留下一个常驻
          // 会话 —— 切会话正是「建完就被卸载」的典型场景。DocumentRenderer
          // 那条链一直是这么处理的，这里补齐。
          if (result?.success && result.sessionId) {
            void window.electron.artifact.destroyPreviewSession(result.sessionId);
          }
          return;
        }
        if (result.success && result.url && result.sessionId) {
          sessionIdRef.current = result.sessionId;
          setPreviewUrl(result.url);
          setError(null);
          setUseInlineFallback(false);
          diag.report('html.session.ready', 'info', {
            sessionId: result.sessionId,
            url: result.url,
          });
        } else if (result.reason === 'file-not-found') {
          diag.report('html.session.failed', 'error', {
            reason: result.reason,
            error: result.error,
            fallback: 'none',
          });
          setError(i18nService.t('localFileNotFound'));
        } else if (artifact.content) {
          diag.report('html.session.failed', 'warn', {
            reason: result.reason,
            error: result.error,
            fallback: 'inline-content',
          });
          setUseInlineFallback(true);
          setError(null);
        } else {
          diag.report('html.session.failed', 'error', {
            reason: result.reason,
            error: result.error,
            fallback: 'none',
          });
          setError(localizeArtifactErrorText(result.error) || t('artifactSourceLoadFailed'));
        }
      } catch (e) {
        if (cancelled) return;
        diag.report('html.session.error', 'error', { error: e });
        if (artifact.content) {
          setUseInlineFallback(true);
          setError(null);
        } else {
          setError(localizeArtifactErrorText(e instanceof Error ? e.message : null) || t('artifactSourceLoadFailed'));
        }
      }
    };

    setupSession();

    return () => {
      cancelled = true;
      if (sessionIdRef.current) {
        window.electron.artifact.destroyPreviewSession(sessionIdRef.current);
        sessionIdRef.current = null;
      }
    };
  }, [artifact.filePath, artifact.content, diag]);

  // Reload iframe when file content changes (triggered by file watcher)
  const contentVersion = artifact.contentVersion ?? artifact.content;
  const prevContentRef = useRef(contentVersion);
  useEffect(() => {
    if (prevContentRef.current === contentVersion) return;
    prevContentRef.current = contentVersion;
    if (!iframeRef.current) return;
    try {
      iframeRef.current.contentWindow?.location.reload();
    } catch {
      // Cross-origin reload fallback: reset src with cache-busting
      if (previewUrl) {
        const url = new URL(previewUrl);
        url.searchParams.set('_t', String(Date.now()));
        iframeRef.current.src = url.toString();
      }
    }
  }, [contentVersion, previewUrl]);

  if (useInlineFallback) {
    return <InlineHtmlRenderer artifact={artifact} />;
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-full text-muted text-sm">
        {error}
      </div>
    );
  }

  if (!previewUrl) {
    return (
      <div className="flex items-center justify-center h-full text-muted text-sm">
        {t('artifactSourceLoading')}
      </div>
    );
  }

  return (
    <iframe
      ref={iframeRef}
      src={previewUrl}
      className="w-full h-full border-0"
      title={artifact.title}
      onLoad={() => diag.report('html.iframe.loaded', 'info', { url: previewUrl })}
      onError={() => diag.report('html.iframe.error', 'error', { url: previewUrl })}
    />
  );
};

/**
 * Inline HTML (AI-generated): rendered via srcDoc with sandbox for security.
 */
const InlineHtmlRenderer: React.FC<{ artifact: Artifact }> = ({ artifact }) => {
  const diag = usePreviewDiagnostics();
  const html = artifact.content;

  useEffect(() => {
    diag.report('html.inline', html ? 'info' : 'warn', {
      filePath: artifact.filePath,
      htmlLength: html?.length ?? 0,
    });
  }, [diag, html, artifact.filePath]);

  if (!html) {
    return (
      <div className="flex items-center justify-center h-full text-muted text-sm">
        {t('artifactSourceLoading')}
      </div>
    );
  }

  const finalHtml = injectHashNavInterceptor(html);
  return (
    <iframe
      srcDoc={finalHtml}
      className="w-full h-full border-0"
      sandbox="allow-scripts"
      title={artifact.title}
    />
  );
};

const HtmlRenderer: React.FC<HtmlRendererProps> = ({ artifact }) => {
  if (artifact.filePath) {
    return <FileBasedHtmlRenderer artifact={artifact} />;
  }
  return <InlineHtmlRenderer artifact={artifact} />;
};

export default HtmlRenderer;
