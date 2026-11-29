// Signed out: sign-in / sign-up (01 §9). Signed in to a workspace with no repository yet: the first-run
// wizard (01 §11), which can be left for later ("稍后再填") and reopened with ?onboard=1. Otherwise the
// workbench (01 §3). 设置 → 项目 reopens the wizard at a step and comes back to itself when it is done.
// Over all of them, the card of an invitation (06 §10.1): copied (read when the client starts or comes
// back to the front), opened as a link, or typed in the avatar menu, which also switches workspaces.
import type { Me } from '@cloudcraft/core-protocol';
import {
  AccountMenu,
  AuthScreen,
  createInviteWatcher,
  InviteFlow,
  OnboardingScreen,
  storedSeenInvitations,
  type InviteSource,
} from '@cloudcraft/workbench-ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, inviteCalls, onboardingCalls } from './api.ts';
import { App, type AppEntry } from './app.tsx';
import { host } from './host.ts';
import { onLink } from './links.ts';

const laterKey = (ws: string) => `cc.onboarding.later.${ws}`;
const currentKey = (user: string) => `cc.ws.current.${user}`;

function leftForLater(ws: string) {
  try {
    return localStorage.getItem(laterKey(ws)) === '1';
  } catch {
    return false;
  }
}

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

export function Root({ forcedTheme }: { forcedTheme: boolean }) {
  const [me, setMe] = useState<Me | null | 'loading'>(api.hasSession() ? 'loading' : null);
  const [wizard, setWizard] = useState<boolean | null>(null);
  /** opened from 设置 → 项目: the step to show, and where to come back to */
  const [reopen, setReopen] = useState<{ step: number; back: AppEntry } | null>(null);
  const [entry, setEntry] = useState<AppEntry | undefined>(undefined);
  const [picked, setPicked] = useState<string | null>(null);
  const [invite, setInvite] = useState<Invite | null>(null);
  /** 退出并用 … 登录: the address the sign-in card starts with */
  const [signInAs, setSignInAs] = useState<string | null>(null);
  useEffect(() => {
    if (me === 'loading') api.me().then(setMe, () => setMe(null));
  }, [me]);
  const user = me && me !== 'loading' ? me : null;
  const ws = user ? currentWorkspace(user, picked) : undefined;
  const calls = useMemo(() => (ws ? onboardingCalls(ws) : null), [ws]);
  useEffect(() => {
    if (!ws || !calls) return;
    if (new URLSearchParams(location.search).get('onboard') === '1') return setWizard(true);
    if (leftForLater(ws)) return setWizard(false);
    calls.repos().then(
      (rs) => setWizard(rs.length === 0),
      () => setWizard(false),
    );
  }, [ws, calls]);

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
  // the clipboard is looked at only while the client is in front: on sign-in, and on coming back
  useEffect(() => {
    if (!user) return;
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
  }, [user, watcher]);

  const choose = (id: string, who: Me) => {
    setPicked(id);
    try {
      localStorage.setItem(currentKey(who.id), id);
    } catch {
      // storage blocked: back to the first workspace next time
    }
  };
  const logout = async () => {
    await api.logout();
    setPicked(null);
    setWizard(null);
    setMe(null);
  };

  if (me === 'loading') return null;
  if (!me)
    return (
      <AuthScreen
        key={signInAs ?? ''}
        initialMode={
          !signInAs && new URLSearchParams(location.search).get('auth') === 'register'
            ? 'register'
            : 'login'
        }
        defaultEmail={signInAs ?? undefined}
        calls={{
          login: async (e, p, r) => {
            await api.login(e, p, r);
            setSignInAs(null);
            setMe('loading');
          },
          requestCode: api.requestCode,
          register: async (v) => {
            await api.register(v);
            setSignInAs(null);
            setMe('loading');
          },
        }}
      />
    );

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

  if (ws && wizard === null) return card;
  if (ws && calls && wizard)
    return (
      <>
        <OnboardingScreen
          calls={calls}
          initialStep={reopen?.step}
          onDone={() => {
            if (reopen) setEntry(reopen.back);
            setReopen(null);
            try {
              localStorage.setItem(laterKey(ws), '1');
            } catch {
              // storage blocked: the wizard comes back next time, which is harmless
            }
            setWizard(false);
          }}
        />
        {card}
      </>
    );
  if (!ws) return card;
  return (
    <>
      <App
        key={ws}
        forcedTheme={forcedTheme}
        me={me}
        workspaceId={ws}
        entry={entry}
        onOpenWizard={(step, projectId) => {
          setReopen({ step, back: { dock: 'settings', projectId } });
          setWizard(true);
        }}
        account={
          <AccountMenu
            me={me}
            current={ws}
            onSwitch={(id) => {
              setWizard(null);
              choose(id, me);
            }}
            onInvitation={(invitation) => offer({ invitation, source: 'typed' })}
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
