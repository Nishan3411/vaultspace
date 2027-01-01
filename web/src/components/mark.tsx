/** The sign of VaultSpace: a round door whose wheel has two spokes, and they make a V. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <circle cx="16" cy="16" r="13.6" fill="none" stroke="currentColor" strokeWidth="2.4" />
      <path d="M8.6 7.4 16 19.6l7.4-12.2" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round" />
      <circle className="mark-hub" cx="16" cy="20" r="3.5" />
    </svg>
  );
}

const BOLTS = 12;
const polar = (r: number, deg: number) => { const a = (deg * Math.PI) / 180; return [+(200 + r * Math.sin(a)).toFixed(2), +(200 - r * Math.cos(a)).toFixed(2)]; };

/** The door itself, drawn flat. `open` turns the wheel and draws the bolts in; CSS does the moving. */
export function DoorFace({ open }: { open?: boolean }) {
  return (
    <svg className="doorface" viewBox="0 0 400 400" aria-hidden data-open={open || undefined}>
      <defs>
        <linearGradient id="df-plate" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#3b413e" /><stop offset=".5" stopColor="#292d2b" /><stop offset="1" stopColor="#1d201e" /></linearGradient>
        <linearGradient id="df-rim" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#c3c7c4" /><stop offset=".45" stopColor="#6f7572" /><stop offset="1" stopColor="#3f4542" /></linearGradient>
        <linearGradient id="df-bolt" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#6d7370" /><stop offset=".4" stopColor="#d5d8d5" /><stop offset="1" stopColor="#5d6360" /></linearGradient>
        <linearGradient id="df-brass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#ecd6ad" /><stop offset=".5" stopColor="#ba9865" /><stop offset="1" stopColor="#7b5f35" /></linearGradient>
      </defs>
      <circle cx="200" cy="200" r="196" fill="#0c0e0d" />
      {Array.from({ length: BOLTS }, (_, i) => (
        <g key={i} transform={`rotate(${(i * 360) / BOLTS + 15} 200 200)`}><rect className="df-bolt" x="190" y="4" width="20" height="46" rx="4" fill="url(#df-bolt)" /></g>
      ))}
      <circle cx="200" cy="200" r="166" fill="url(#df-plate)" stroke="url(#df-rim)" strokeWidth="5" />
      <circle cx="200" cy="200" r="138" fill="none" stroke="#111312" strokeWidth="1.5" />
      <circle cx="200" cy="200" r="136.5" fill="none" stroke="#4b514e" strokeWidth="1" />
      {Array.from({ length: 24 }, (_, i) => { const [x, y] = polar(152, i * 15); return <circle key={i} cx={x} cy={y} r="3.6" fill="#6b716e" stroke="#151716" strokeWidth="1" />; })}
      <g className="df-wheel">
        <circle cx="200" cy="200" r="92" fill="none" stroke="url(#df-rim)" strokeWidth="13" />
        <circle cx="200" cy="200" r="98.5" fill="none" stroke="#e6e8e6" strokeOpacity=".28" strokeWidth="1" />
        <path d="M151 122 200 214l49-92" fill="none" stroke="url(#df-rim)" strokeWidth="15" strokeLinejoin="round" />
        <circle cx="200" cy="208" r="24" fill="url(#df-brass)" stroke="#5a4526" strokeWidth="1.5" />
        <circle cx="200" cy="208" r="10" fill="none" stroke="#6d532d" strokeWidth="1.5" />
      </g>
    </svg>
  );
}
