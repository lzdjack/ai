import { WarnIcon, useT } from '@cloudcraft/ui-kit';
import { Dialog } from './review-dialogs.tsx';

/** In-app confirm for deleting a block or dropping an unsaved draft; native confirm() ignores the theme. */
export function LayoutConfirm(p: {
  title: string;
  text: string;
  ok: string;
  danger?: boolean;
  onOk: () => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <Dialog
      width={440}
      icon={<WarnIcon width={18} height={18} />}
      iconClass={p.danger ? 'is-red' : 'is-orange'}
      title={p.title}
      sub={p.text}
      onClose={p.onClose}
      footer={
        <>
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className={'cc-btn ' + (p.danger ? 'cc-btn-danger-solid' : 'cc-btn-pri')}
            onClick={() => {
              p.onClose();
              p.onOk();
            }}
          >
            {p.ok}
          </button>
        </>
      }
    >
      {null}
    </Dialog>
  );
}
