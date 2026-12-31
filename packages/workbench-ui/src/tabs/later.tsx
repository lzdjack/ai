// 用到才加载的代码（docs/10 §12.7）：点开标签时读，鼠标移到标签上时先读好；读好以后一直在。
import { useT } from '@cloudcraft/ui-kit';
import { createElement, useEffect, useReducer, useState, type ComponentType } from 'react';
import { Nothing } from '../review-parts.tsx';

export interface Later<T> {
  prepare: () => void;
  /** 要用的时候才去读；没读到的，下次打开再读一遍 */
  use: (on: boolean) => { value: T | null; failed: boolean };
}

export function later<T>(load: () => Promise<T>): Later<T> {
  let value: T | null = null;
  let going: Promise<void> | null = null;
  const read = () =>
    (going ??= load().then(
      (v) => void (value = v),
      (e: unknown) => {
        going = null;
        throw e;
      },
    ));
  return {
    prepare: () => void read().catch(() => {}),
    use: (on) => {
      const [, drawn] = useReducer((n: number) => n + 1, 0);
      const [failed, setFailed] = useState(false);
      useEffect(() => {
        if (!on || value) return;
        let here = true;
        setFailed(false);
        read().then(
          () => here && drawn(),
          () => here && setFailed(true),
        );
        return () => {
          here = false;
        };
      }, [on]);
      return { value, failed };
    },
  };
}

/** 占着内容的位置：正在读，或者没读到 */
export function LaterWait({ failed }: { failed: boolean }) {
  const t = useT();
  return (
    <Nothing
      title={t(failed ? 'rv.failed' : 'rv.loading')}
      hint={failed ? t('rv.failed_hint') : ''}
    />
  );
}

/** 一个用到才加载的组件，用法和原来的一样 */
export function laterView<T, P extends object>(l: Later<T>, pick: (m: T) => ComponentType<P>) {
  return function LaterView(props: P) {
    const { value, failed } = l.use(true);
    return value ? createElement(pick(value), props) : <LaterWait failed={failed} />;
  };
}
