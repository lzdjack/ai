// How long an opening may take (docs/06 §12.2): an iframe that cannot reach its page raises no error.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { APP_OPEN_TIMEOUT_MS, openAppHost, type AppHostState } from './app-host.ts';

const SANDBOX = 'https://sandbox.example:8443';
let page: EventTarget;

beforeEach(() => {
  vi.useFakeTimers();
  page = new EventTarget();
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** an iframe whose page answers only when the test says so */
function setup(load?: () => Promise<never>, wait?: Promise<void>) {
  const sent: { method?: string; id?: number }[] = [];
  const frame = { postMessage: (m: never) => sent.push(m) };
  const states: AppHostState[] = [];
  const say = async (data: unknown) => {
    page.dispatchEvent(
      Object.assign(new Event('message'), { data, source: frame, origin: SANDBOX }),
    );
    await vi.advanceTimersByTimeAsync(0);
  };
  const iframe = {
    src: '',
    contentWindow: frame,
    getBoundingClientRect: () => ({ width: 800, height: 600 }),
  };
  const host = openAppHost({
    iframe: iframe as unknown as HTMLIFrameElement,
    sandboxUrl: `${SANDBOX}/`,
    platform: 'desktop',
    load:
      load ??
      (async () => {
        await wait;
        return {
          html: '<p></p>',
          context: {
            view: { module_id: 'm', view_id: 'v', title: 't', icon: null },
            projects: [],
            ticket: null,
            focus: null,
            has_settings: false,
            skin: null,
          } as never,
        };
      }),
    look: () => ({ dark: false, skin: null }),
    locale: () => 'zh-CN',
    focus: () => null,
    callTool: () => Promise.resolve({}),
    refusal: (e) => ({ text: (e as Error).message }),
    openLink: () => false,
    noProjectText: 'no project',
    timeoutText: 'too slow',
    onState: (s) => states.push(s),
  });
  /** the sandbox page and the interface in it come up, as the standard has them do */
  const answer = async () => {
    await say({ jsonrpc: '2.0', method: 'ui/notifications/sandbox-proxy-ready', params: {} });
    await say({
      jsonrpc: '2.0',
      id: 1,
      method: 'ui/initialize',
      params: {
        protocolVersion: '2026-01-26',
        appInfo: { name: 'x', version: '1' },
        appCapabilities: {},
      },
    });
    await say({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} });
  };
  return { host, states, answer, iframe, sent };
}

it('一直没有回应：到时间就报超时，之后才打开的照样显示', async () => {
  const { states, answer } = setup();
  await vi.advanceTimersByTimeAsync(APP_OPEN_TIMEOUT_MS - 1);
  expect(states).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(states).toEqual([{ error: 'too slow', timeout: true }]);
  await answer();
  expect(states.at(-1)).toBe('ready');
});

it('按时打开、打开前关掉、读取失败：都不再报超时', async () => {
  const opened = setup();
  await vi.advanceTimersByTimeAsync(1000);
  await opened.answer();
  const closed = setup();
  closed.host.close();
  const failed = setup(() => Promise.reject(new Error('fetch failed')));
  await vi.advanceTimersByTimeAsync(APP_OPEN_TIMEOUT_MS * 2);
  expect(opened.states).toEqual(['ready']);
  expect(closed.states).toEqual([]);
  expect(failed.states).toEqual([{ error: 'fetch failed' }]);
});

it('中转页和界面同时加载：中转页先好了就等界面，界面到了再装进去', async () => {
  let arrive = () => {};
  const { answer, iframe, sent, states } = setup(
    undefined,
    new Promise<void>((resolve) => (arrive = resolve)),
  );
  // asked for at once, not after the interface
  expect(iframe.src).toBe(`${SANDBOX}/`);
  const handed = () =>
    sent.filter((m) => m.method === 'ui/notifications/sandbox-resource-ready').length;
  await answer();
  expect([handed(), states]).toEqual([0, []]);
  arrive();
  await vi.advanceTimersByTimeAsync(0);
  expect(handed()).toBe(1);
  await answer();
  expect(states).toEqual(['ready']);
});
