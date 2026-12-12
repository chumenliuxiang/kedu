import { useEffect, useRef, type ReactNode } from "react";
import { Icon } from "../components/Icon";

export function TodayDialog({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="today-dialog" aria-label={title} onCancel={close}>
    <header className="today-head"><h2>{title}</h2>
      <button className="icon-button" aria-label="关闭" onClick={close}><Icon name="close" size={16}/></button>
    </header>
    {children}
  </dialog>;
}
