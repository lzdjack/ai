// Signed out: sign-in / sign-up (01 §9). Signed in to a workspace with no repository yet: the first-run
// wizard (01 §11), which can be left for later ("稍后再填") and reopened with ?onboard=1. Otherwise the
// workbench (01 §3). 设置 → 项目 reopens the wizard at a step and comes back to itself when it is done.
// Over all of them, the card of an invitation (06 §10.1): copied (read when the client starts or comes
// back to the front), opened as a link, or typed in the avatar menu, which also switches workspaces.
// Signed out, an invitation turns sign-up into joining it (design PC-邀请注册); signing in instead
// keeps it, and the card asks once signed in. Self-hosted without mail (06 §10.1): an admin's
// one-time reset link opens at /reset/<token>, an invitation link at /join/<token>.
import {
  ADMIN_PERMISSION,
  adminHandoffUrl,
  findInvitation,
  grants,
  type Bootstrap,
  type DomainJoin,
  type InvitationPreview,
  type Me,
  type MyGroup,
  type WorkspaceKey,
} from '@cloudcraft/core-protocol';
import { useLocalePref, type LocalePref } from '@cloudcraft/ui-kit';
import {
  AccountMenu,
  AuthScreen,
  CliLoginEnd,
  createInviteWatcher,
  DomainJoinScreen,
  InviteDeadCard,
  InviteFlow,
  OnboardingScreen,
  type LocalFoldersAccess,
  ResetLinkScreen,
  SealedContext,
  storedSeenInvitations,
  type ResetLinkState,
  type InviteSource,
  type PasswordCalls,
} from '@cloudcraft/workbench-ui';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  aiCalls,
  api,
  call,
  inviteCalls,
  onboardingCalls,
  onSignedOut,
  orgCalls,
  platformCalls,
} from './api.ts';
import { App, type AppEntry } from './app.tsx';
import { CliLogin, readCliLogin } from './cli-login.tsx';
import { host } from './host.ts';
import { useLive } from './live.ts';
import { onLink } from './links.ts';
import { RunnerSetup, runnerLeftForLater } from './runner-setup.tsx';
import { listenForSso, ssoCalls, ssoCameBack } from './sso.ts';

const laterKey = (ws: string) => `cc.onboarding.later.${ws}`;
const setUpKey = (ws: string) => `cc.onboarding.done.${ws}`;
const currentKey = (user: string) => `cc.ws.current.${user}`;
/** how long 「欢迎回来」 stays up after a single sign-on before the workbench opens (design 单点登录 4) */
const SSO_WELCOME_MS = 1200;

function leftForLater(ws: string) {
  try {
    return localStorage.getItem(laterKey(ws)) === '1';
  } catch {
    return false;
  }
}

/** the space had repositories when this device last looked: the workbench opens without waiting */
function wasSetUp(ws: string) {
  try {
    return localStorage.getItem(setUpKey(ws)) === '1';
  } catch {
    return false;
  }
}
function noteSetUp(ws: string, done: boolean) {
  try {
    if (done) localStorage.setItem(setUpKey(ws), '1');
    else localStorage.removeItem(setUpKey(ws));
  } catch {
    // storage blocked: the next start waits for the answer again
  }
}
const askedToSetUp = () => new URLSearchParams(location.search).get('onboard') === '1';

/** the workspace on screen: the one picked last on this device while the user is still in it */
function currentWorkspace(me: Me, picked: string | null): string | undefined {
  const ids = me.workspaces.map((w) => w.id);
  if (picked && ids.includes(picked)) return picked;
  try {
    const kept = localStorage.getItem(currentKey(me.id));
    if (kept && ids.includes(kept)) return kept;
  } catch {
    // storage blocked: the first workspace
  }
  return ids[0];
}

interface Invite {
  invitation: string;
  source: InviteSource;
}

/** the token of an admin's reset link this page was opened at */
const resetTokenOf = (path: string) => /^\/reset\/([A-Za-z0-9_-]{20,})\/?$/.exec(path)?.[1] ?? null;
const leavePath = () => history.replaceState(null, '', `/${location.search}`);

export function Root() {
  const [me, setMe] = useState<Me | null | 'loading'>(api.hasSession() ? 'loading' : null);
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  useEffect(() => {
    api.bootstrap().then(setBoot, () => {});
  }, []);
  const [resetToken, setResetToken] = useState(() => resetTokenOf(location.pathname));
  /** cloudcraft login 打开的同意页（10 §9.5）：没登录就先登录，登好了回到它 */
  const [cliLogin] = useState(readCliLogin);
  const [resetState, setResetState] = useState<ResetLinkState | null>(null);
  useEffect(() => {
    if (!resetToken) return;
    api.resetLinkPreview(resetToken).then(setResetState, () => setResetState('dead'));
  }, [resetToken]);
  const [wizard, setWizard] = useState<boolean | null>(null);
  /** opened from 设置 → 项目: the step to show, and where to come back to */
  const [reopen, setReopen] = useState<{ step: number; back: AppEntry } | null>(null);
  const [entry, setEntry] = useState<AppEntry | undefined>(undefined);
  const [picked, setPicked] = useState<string | null>(null);
  const [invite, setInvite] = useState<Invite | null>(null);
  /** signed up into a workspace that verified the address's domain: joined, or asked to join */
  const [domainJoin, setDomainJoin] = useState<DomainJoin | null>(null);
  /** 退出并用 … 登录: the address the sign-in card starts with */
  const [signInAs, setSignInAs] = useState<string | null>(null);
  /** 忘了现在的密码: the sign-in card opens at the reset */
  const [forgot, setForgot] = useState(false);
  /** signed out: what the server says about the invitation on screen */
  const [outPreview, setOutPreview] = useState<{
    invitation: string;
    preview: InvitationPreview | 'dead';
  } | null>(null);
  // the session ended elsewhere too (the password was reset on another device): back to signing in
  useEffect(
    () =>
      onSignedOut(() => {
        setPicked(null);
        setWizard(null);
        // the page the last user was on belongs to their workspace
        setEntry(undefined);
        setReopen(null);
        setDomainJoin(null);
        setMe(null);
      }),
    [],
  );
  useEffect(() => {
    if (me === 'loading') api.me().then(setMe, () => setMe(null));
  }, [me]);
  const user = me && me !== 'loading' ? me : null;
  // the account's language (06 §9.1), from the first screen after signing in on
  const { setPref } = useLocalePref();
  const accountLocale = user?.locale as LocalePref | undefined;
  useEffect(() => {
    if (accountLocale) setPref(accountLocale);
  }, [accountLocale, setPref]);
  const ws = user ? currentWorkspace(user, picked) : undefined;
  const calls = useMemo(() => (ws ? onboardingCalls(ws) : null), [ws]);
  useEffect(() => {
    if (!ws || !calls) return;
    if (askedToSetUp()) return setWizard(true);
    if (leftForLater(ws)) return setWizard(false);
    // the wizard sets up connectors for everyone: only someone who may add them gets it (06 §12.4)
    Promise.all([calls.repos(), orgCalls(ws).workspace()]).then(
      ([rs, d]) => {
        noteSetUp(ws, rs.length > 0);
        setWizard(rs.length === 0 && grants(new Set(d.permissions), 'core:connectors:manage'));
      },
      () => setWizard(false),
    );
  }, [ws, calls]);
  // set up before: the workbench opens at once, the look above goes on behind it
  const wizardShown = wizard ?? (ws && wasSetUp(ws) && !askedToSetUp() ? false : null);

  const wsKind = user?.workspaces.find((w) => w.id === ws)?.kind;
  // 本机代码目录 (M3k): folders on this computer, for a personal space whose executors run here
  const localFolders = useMemo<LocalFoldersAccess | undefined>(() => {
    const lr = host.localRunner;
    if (!ws || wsKind !== 'personal' || !lr.available) return undefined;
    return {
      computer: lr.computerName,
      home: lr.home,
      botExecutor: () => lr.botExecutor(ws),
      pickFolder: lr.pickFolder,
      scanFolders: lr.scanFolders,
      allowFolders: (roots) => lr.allowFolders(ws, roots),
    };
  }, [ws, wsKind]);
  // 首次选择执行环境 (M3j; 01 §14): a personal space with no executor, in a client that runs them;
  // background: preparing goes on behind the workbench, and its failure brings the screen back
  const [runnerStage, setRunnerStage] = useState<
    'unknown' | 'select' | 'init' | 'background' | 'no'
  >('unknown');
  useEffect(() => {
    if (!ws) return;
    const lr = host.localRunner;
    if (wsKind !== 'personal' || !lr.available) return setRunnerStage('no');
    // this computer prepared for the space before: its executors start again
    lr.resume(ws).catch(() => {});
    if (runnerLeftForLater(ws)) return setRunnerStage('no');
    setRunnerStage('unknown');
    let gone = false;
    platformCalls(ws)
      .runners()
      .then(
        (rs) => !gone && setRunnerStage(rs.some((x) => x.status !== 'revoked') ? 'no' : 'select'),
        () => !gone && setRunnerStage('no'),
      );
    return () => {
      gone = true;
    };
  }, [ws, wsKind]);
  useEffect(() => {
    const lr = host.localRunner;
    if (runnerStage !== 'background' || !ws || !lr.available) return;
    return lr.onStatus((w, s) => {
      if (w === ws && s.state === 'failed') setRunnerStage('init');
    });
  }, [runnerStage, ws]);

  // 企业管理后台 ↗ (06 §10.1): a team workspace the caller may manage, in a host that opens /admin
  const [canAdmin, setCanAdmin] = useState(false);
  useEffect(() => {
    setCanAdmin(false);
    if (!ws || wsKind !== 'organization' || !host.adminHandoff.available) return;
    let gone = false;
    orgCalls(ws)
      .workspace()
      .then(
        (d) => !gone && setCanAdmin(grants(new Set(d.permissions), ADMIN_PERMISSION)),
        () => {},
      );
    return () => {
      gone = true;
    };
  }, [ws, wsKind]);
  const openAdmin = () => {
    if (!ws || !host.adminHandoff.available) return;
    const opener = host.adminHandoff;
    void api
      .adminHandoff(ws)
      .then((h) => opener.open(adminHandoffUrl(location.origin, h.token)))
      .catch(() => setCanAdmin(false));
  };

  // 集团管理后台 ↗ (M3q): whatever workspace is open, for a group admin or one asked to be
  const [groups, setGroups] = useState<MyGroup[]>([]);
  const userId = user?.id;
  useEffect(() => {
    setGroups([]);
    if (!userId || !host.adminHandoff.available) return;
    let gone = false;
    api.myGroups().then(
      (g) => !gone && setGroups(g),
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [userId, ws]);
  const openGroup = (org: string) => {
    if (!host.adminHandoff.available) return;
    const opener = host.adminHandoff;
    void api
      .groupHandoff(org)
      .then((h) => opener.open(adminHandoffUrl(location.origin, h.token)))
      .catch(() => setGroups((g) => g.filter((x) => x.id !== org)));
  };

  const shown = useRef<Invite | null>(null);
  shown.current = invite;
  const watcher = useMemo(
    () =>
      createInviteWatcher({
        read: host.clipboard.available ? host.clipboard.readTextQuietly : async () => null,
        seen: storedSeenInvitations(),
        onFound: (invitation) => {
          if (shown.current) watcher.released(invitation);
          else setInvite({ invitation, source: 'clipboard' });
        },
      }),
    [],
  );
  /** an opened link or a typed code takes the place of a card on screen */
  const offer = (next: Invite) => {
    if (shown.current) watcher.released(shown.current.invitation);
    setInvite(next);
  };
  const offerRef = useRef(offer);
  offerRef.current = offer;
  useEffect(
    () => onLink('join', (l) => offerRef.current({ invitation: l.invitation, source: 'link' })),
    [],
  );
  // the web page opened at an invitation link
  useEffect(() => {
    if (!location.pathname.startsWith('/join/')) return;
    const invitation = findInvitation(location.href);
    leavePath();
    if (invitation) offerRef.current({ invitation, source: 'link' });
  }, []);
  // the clipboard is looked at only while the client is in front: on start, on signing in or out,
  // and on coming back
  const signedIn = me === 'loading' ? null : !!me;
  useEffect(() => {
    if (signedIn === null) return;
    void watcher.check();
    const back = () => {
      if (document.visibilityState === 'visible') void watcher.check();
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [signedIn, watcher]);
  // signed out: preview it to show the invitation on the sign-up card (no sign-in needed)
  const outInvitation = !me && invite ? invite.invitation : null;
  useEffect(() => {
    if (!outInvitation) return;
    let alive = true;
    inviteCalls.preview(outInvitation).then(
      (preview) => {
        if (alive) setOutPreview({ invitation: outInvitation, preview });
      },
      (e: { code?: string }) => {
        if (!alive) return;
        if (e.code === 'invitation.not_found')
          return setOutPreview({ invitation: outInvitation, preview: 'dead' });
        watcher.released(outInvitation);
        setInvite(null);
      },
    );
    return () => {
      alive = false;
    };
  }, [outInvitation, watcher]);

  const choose = (id: string, who: Me) => {
    setPicked(id);
    try {
      localStorage.setItem(currentKey(who.id), id);
    } catch {
      // storage blocked: back to the first workspace next time
    }
  };
  // 用单点登录: the card says who signed in, then the workspace of that sign-in opens
  const ssoDone = useRef<(m: Me, id: string) => void>(() => {});
  ssoDone.current = (m, id) =>
    setTimeout(() => {
      setSignInAs(null);
      setForgot(false);
      setMe(m);
      choose(id, m);
    }, SSO_WELCOME_MS);
  const sso = useMemo(ssoCalls, []);
  useEffect(() => listenForSso((m, id) => ssoDone.current(m, id)), []);
  const logout = () => api.logout();
  const myEmail = user?.email;
  const password = useMemo<PasswordCalls>(
    () => ({
      otherSessions: api.otherSessions,
      changePassword: api.changePassword,
      onForgot: () => {
        setSignInAs(myEmail ?? null);
        setForgot(true);
        void api.logout();
      },
    }),
    [myEmail],
  );

  if (me === 'loading') return null;
  if (resetToken) {
    if (!resetState) return null;
    const leave = () => {
      leavePath();
      setResetToken(null);
    };
    return (
      <ResetLinkScreen
        state={resetState}
        onBack={leave}
        onSubmit={async (password) => {
          await api.applyResetLink(resetToken, password);
          leave();
          setMe('loading');
        }}
      />
    );
  }
  if (cliLogin && 'end' in cliLogin) return <CliLoginEnd {...cliLogin} />;
  if (!me) {
    const seen = outInvitation && outPreview?.invitation === outInvitation ? outPreview : null;
    const authInvite =
      seen && seen.preview !== 'dead'
        ? { invitation: seen.invitation, preview: seen.preview }
        : undefined;
    return (
      <>
        <AuthScreen
          key={`${signInAs ?? ''} ${authInvite?.invitation ?? ''}`}
          sso={sso}
          initialMode={
            ssoCameBack
              ? 'sso'
              : forgot
                ? 'reset'
                : signInAs
                  ? 'login'
                  : new URLSearchParams(location.search).get('auth') === 'register'
                    ? 'register'
                    : undefined
          }
          defaultEmail={signInAs ?? undefined}
          invite={authInvite}
          mailOff={boot ? !boot.smtp_enabled : undefined}
          registerOff={
            boot ? boot.register_mode === 'invite_only' || !boot.smtp_enabled : undefined
          }
          calls={{
            setInitialPassword: async (token, password) => {
              await api.setInitialPassword(token, password);
              setSignInAs(null);
              setForgot(false);
              setMe('loading');
            },
            login: async (e, p, r) => {
              await api.login(e, p, r);
              setSignInAs(null);
              setForgot(false);
              setMe('loading');
            },
            requestCode: api.requestCode,
            resetPassword: async (v) => {
              await api.resetPassword(v);
              setSignInAs(null);
              setForgot(false);
              setMe('loading');
            },
            register: async (v) => {
              try {
                const r = await api.register(v);
                setDomainJoin(r.domain_join);
              } catch (e) {
                if (v.invitation && (e as { code?: string }).code === 'invitation.not_found')
                  setOutPreview({ invitation: v.invitation, preview: 'dead' });
                throw e;
              }
              if (v.invitation) {
                void watcher.answered(v.invitation);
                setInvite(null);
              }
              setSignInAs(null);
              setForgot(false);
              setMe('loading');
            },
          }}
        />
        {seen?.preview === 'dead' ? (
          <InviteDeadCard
            invitation={seen.invitation}
            back="login"
            onBack={() => {
              void watcher.answered(seen.invitation);
              setInvite(null);
            }}
          />
        ) : null}
      </>
    );
  }

  if (cliLogin && ws)
    return <CliLogin asked={cliLogin} me={me} current={ws} onSwitchAccount={() => void logout()} />;

  if (domainJoin) {
    const personal = () => {
      setDomainJoin(null);
      const own = me.workspaces.find((w) => w.kind === 'personal');
      if (own) choose(own.id, me);
    };
    return (
      <DomainJoinScreen
        join={domainJoin}
        email={me.email}
        onEnter={(id) => {
          setDomainJoin(null);
          setWizard(null);
          choose(id, me);
        }}
        onPersonal={personal}
        onWithdraw={async () => {
          await api.withdrawDomainJoin();
          personal();
        }}
      />
    );
  }

  const card = invite ? (
    <InviteFlow
      key={`${invite.invitation} ${me.id}`}
      invitation={invite.invitation}
      source={invite.source}
      me={me}
      calls={inviteCalls}
      onAnswered={() => {
        void watcher.answered(invite.invitation);
        setInvite(null);
      }}
      onReleased={() => {
        watcher.released(invite.invitation);
        setInvite(null);
      }}
      onJoined={(id) => {
        setInvite(null);
        setWizard(null);
        api.me().then(
          (m) => {
            setMe(m);
            choose(id, m);
          },
          () => setMe('loading'),
        );
      }}
      onSwitchAccount={(email) => {
        // the card comes back once signed in with the invited address
        setSignInAs(email);
        void logout();
      }}
    />
  ) : null;

  const lr = host.localRunner;
  // a client that runs no executors has nothing to wait for
  if (ws && runnerStage === 'unknown' && lr.available && wsKind === 'personal') return card;
  if (ws && lr.available && (runnerStage === 'select' || runnerStage === 'init'))
    return (
      <>
        <RunnerSetup
          key={`${ws} ${runnerStage}`}
          ws={ws}
          runner={lr}
          stage={runnerStage}
          onExit={(how) => {
            setRunnerStage(how === 'enter' ? 'background' : 'no');
            if (how === 'team') setEntry({ dock: 'settings', section: 'executors' });
          }}
        />
        {card}
      </>
    );
  if (ws && wizardShown === null) return card;
  const leaveWizard = (to: AppEntry | undefined) => {
    if (to) setEntry(to);
    setReopen(null);
    try {
      if (ws) localStorage.setItem(laterKey(ws), '1');
    } catch {
      // storage blocked: the wizard comes back next time, which is harmless
    }
    setWizard(false);
  };
  if (ws && calls && wizardShown)
    return (
      <>
        <Sealed ws={ws}>
          <Wizard
            ws={ws}
            calls={calls}
            initialStep={reopen?.step}
            local={localFolders}
            onDone={() => leaveWizard(reopen?.back)}
            onMarket={() => leaveWizard({ dock: 'market' })}
          />
        </Sealed>
        {card}
      </>
    );
  if (!ws) return card;
  return (
    <>
      <App
        key={ws}
        me={me}
        onMe={setMe}
        workspaceId={ws}
        entry={entry}
        onOpenWizard={(step, projectId) => {
          setReopen({ step, back: { dock: 'settings', projectId } });
          setWizard(true);
        }}
        password={password}
        account={
          <AccountMenu
            me={me}
            current={ws}
            onSwitch={(id) => {
              setWizard(null);
              choose(id, me);
            }}
            onInvitation={(invitation) => offer({ invitation, source: 'typed' })}
            onAdmin={canAdmin ? openAdmin : undefined}
            groups={groups}
            onGroup={openGroup}
            onLogout={() => {
              if (invite) watcher.released(invite.invitation);
              setInvite(null);
              void logout();
            }}
          />
        }
      />
      {card}
    </>
  );
}

/** 数据加密 for the first-run guide, which is shown outside the workbench: its forms say what they seal */
function Sealed(p: { ws: string; children: ReactNode }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    call<WorkspaceKey>('GET', `/v1/workspaces/${p.ws}/encryption/key`).then(
      (k) => setOn(k.mode === 'e2e'),
      () => setOn(false),
    );
  }, [p.ws]);
  return <SealedContext.Provider value={on}>{p.children}</SealedContext.Provider>;
}

/** 开工向导；「向导 AI 帮手」问的是这个人的 AI 同事，开着向导时才连实时通道 */
function Wizard(p: { ws: string } & Omit<Parameters<typeof OnboardingScreen>[0], 'ai'>) {
  const { ws, ...rest } = p;
  const live = useLive(ws);
  const ai = useMemo(() => ({ calls: aiCalls(ws), live }), [ws, live]);
  return <OnboardingScreen {...rest} ai={ai} />;
}
