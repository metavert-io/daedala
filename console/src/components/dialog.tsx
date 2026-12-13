// Styled modals on the native <dialog> (focus kept inside, Escape closes, the page behind inert). The console never
// uses the browser's alert, confirm or prompt.
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { CopyCli, Icon } from './ui';

export function Modal({ open, onClose, title, children, footer, wide = false, cli }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean; cli?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) { const opener = document.activeElement as HTMLElement | null; d.showModal(); (d as any)._opener = opener; }
    if (!open && d.open) { d.close(); (d as any)._opener?.focus?.(); }
  }, [open]);
  return (
    <dialog ref={ref} className={`modal ${wide ? 'wide' : ''}`} aria-labelledby={id} onCancel={e => { e.preventDefault(); onClose(); }} onClick={e => { if (e.target === ref.current) onClose(); }}>
      {open && <>
        <div className="modal-head">
          <h2 id={id}>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>
        <div className="modal-body">{children}</div>
        {(footer || cli) && <div className="modal-foot">{cli && <span className="left"><CopyCli text={cli} /></span>}{footer}</div>}
      </>}
    </dialog>
  );
}

type ConfirmOpts = { title: string; body: ReactNode; confirm: string; cancel?: string; danger?: boolean; cli?: string; requireCheck?: string; wide?: boolean };
const Ctx = createContext<(o: ConfirmOpts) => Promise<boolean>>(async () => false);
export const useConfirm = () => useContext(Ctx);

export function ConfirmHost({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const [checked, setChecked] = useState(false);
  const ask = useCallback((o: ConfirmOpts) => new Promise<boolean>(resolve => { setChecked(false); setState({ ...o, resolve }); }), []);
  const done = (v: boolean) => { state?.resolve(v); setState(null); };
  return (
    <Ctx.Provider value={ask}>
      {children}
      <Modal open={!!state} onClose={() => done(false)} title={state?.title ?? ''} wide={state?.wide} cli={state?.cli}
        footer={<>
          <button type="button" className="btn btn--secondary" onClick={() => done(false)}>{state?.cancel ?? 'Cancel'}</button>
          <button type="button" className={`btn ${state?.danger ? 'btn--danger-solid' : 'btn--primary'}`} disabled={!!state?.requireCheck && !checked} onClick={() => done(true)}>{state?.confirm}</button>
        </>}>
        {state?.body}
        {state?.requireCheck && <label className="check"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />{state.requireCheck}</label>}
      </Modal>
    </Ctx.Provider>
  );
}
