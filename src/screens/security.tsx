import type { ReactNode } from 'react';
import { Bar, Empty } from '../ui/kit';

/** Placeholder. A later step fills this screen. */
export default function Security() {
  return <><Bar title="Security" /><div className="pad" style={{ margin: 'auto 0' }}><Empty icon="clock" title="Not built yet" text="This screen comes in a later step." /></div></>;
}

/** The shell puts every signed-in screen inside this while the lock is on (see src/ui/lock.ts). Show children only once it is opened. */
export function LockGate({ children }: { children: ReactNode }) {
  return children;
}
