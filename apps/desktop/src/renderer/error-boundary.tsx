// A page that throws while drawing would leave nothing on screen: it shows the error page instead
// (01「桌面客户端出错页」, the same markup the desktop client's main process shows).
import { useT } from '@cloudcraft/ui-kit';
import logo from '@cloudcraft/ui-kit/assets/app-logo.svg';
import { Component, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { ERROR_STYLE, errorPage, wireErrorPage } from '../error-page.ts';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override render() {
    return this.state.error ? <ErrorScreen error={this.state.error} /> : this.props.children;
  }
}

function ErrorScreen({ error }: { error: Error }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const view = useMemo(
    () =>
      errorPage(
        {
          url: location.href,
          failure: { kind: 'page', why: 'error', detail: error.message },
          at: new Date(),
          tries: 0,
          retrySeconds: null,
          logo,
        },
        t,
      ),
    [error, t],
  );
  useEffect(() => {
    if (ref.current) wireErrorPage(ref.current, () => location.reload(), view.copy);
  }, [view]);
  return (
    <>
      <style>{ERROR_STYLE}</style>
      <div ref={ref} dangerouslySetInnerHTML={{ __html: view.body }} />
    </>
  );
}
