import qrcode from 'qrcode-generator';
import { useMemo } from 'react';

/** Any UPI app can scan this. Not part of the kit, so the QR code only loads where it is used. */
export default function UpiQr({ upi, name, size = 104 }: { upi: string; name: string; size?: number }) {
  const { path, n } = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(`upi://pay?pa=${encodeURIComponent(upi).replace('%40', '@')}&pn=${encodeURIComponent(name)}&cu=INR`);
    q.make();
    const n = q.getModuleCount();
    let path = '';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
    return { path, n };
  }, [upi, name]);
  return <svg className="qr" role="img" aria-label={`QR code to pay ${upi}`} width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges"><path d={path} /></svg>;
}
