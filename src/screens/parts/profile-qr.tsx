import { lazy, Suspense } from 'react';

const UpiQr = lazy(() => import('../../ui/UpiQr'));
/** The QR code keeps its place while its part of the app loads. */
export const Qr = ({ upi, name, size }: { upi: string; name: string; size: number }) => <Suspense fallback={<div style={{ width: size, height: size }} />}><UpiQr upi={upi} name={name} size={size} /></Suspense>;
