import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { ICONS } from '../icons/icons';

type Toast = { id: number; kind?: 'ok' | 'bad' | 'info'; text: string; detail?: string };
const Ctx = createContext<(t: Omit<Toast, 'id'>) => void>(() => {});
export const useToast = () => useContext(Ctx);
let seq = 0;

export function Toasts({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const push = useCallback((t: Omit<Toast, 'id'>) => {
    const id = ++seq;
    setList(l => [...l.slice(-3), { ...t, id }]);
    setTimeout(() => setList(l => l.filter(x => x.id !== id)), t.kind === 'bad' ? 7000 : 3200);
  }, []);
  return (
    <Ctx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {list.map(t => (
          <div key={t.id} className={`toast ${t.kind ?? ''}`}>
            <svg className="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden dangerouslySetInnerHTML={{ __html: ICONS[t.kind === 'bad' ? 'circle-alert' : t.kind === 'ok' ? 'circle-check' : 'info'] }} />
            <div className="grow"><div>{t.text}</div>{t.detail && <div className="mono muted" style={{ fontSize: 12.5, marginTop: 2 }}>{t.detail}</div>}</div>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
