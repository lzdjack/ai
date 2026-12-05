// The sandbox proxy of plugin interfaces (docs/06 §12.2 「两种渲染」; MCP Apps SEP-1865), adapted from
// the standard's examples/basic-host/src/sandbox.ts (MIT). It runs on an origin of its own, framed
// only by the workbench (frame-ancestors), and puts the interface the workbench sends into an inner
// frame of this origin, which inherits this page's policy: no network, no frames. After that it only
// relays messages, between the workbench and the inner frame and nothing else.
(() => {
  const READY = 'ui/notifications/sandbox-proxy-ready';
  const RESOURCE = 'ui/notifications/sandbox-resource-ready';
  const hosts = JSON.parse(document.documentElement.dataset.hosts || '[]');
  if (window.self === window.top) throw new Error('only inside the workbench');
  // the workbench frames this page with referrerpolicy="origin"
  const host = document.referrer ? new URL(document.referrer).origin : '';
  if (!hosts.includes(host)) throw new Error(`not framed by the workbench: ${host || 'unknown'}`);
  const own = window.location.origin;
  try {
    // must throw: the workbench is another origin
    void window.top.document;
    throw new Error('the sandbox shares an origin with the workbench');
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('the sandbox')) throw e;
  }

  const inner = document.createElement('iframe');
  inner.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
  inner.title = '';
  document.body.appendChild(inner);

  window.addEventListener('message', (event) => {
    if (event.source === window.parent) {
      if (event.origin !== host) return;
      const data = event.data;
      if (data && data.method === RESOURCE) {
        const html = data.params && data.params.html;
        if (typeof html !== 'string') return;
        const doc = inner.contentDocument;
        doc.open();
        doc.write(html);
        doc.close();
      } else if (inner.contentWindow) {
        inner.contentWindow.postMessage(event.data, own);
      }
    } else if (event.source === inner.contentWindow) {
      if (event.origin !== own) return;
      window.parent.postMessage(event.data, host);
    }
  });

  window.parent.postMessage({ jsonrpc: '2.0', method: READY, params: {} }, host);
})();
