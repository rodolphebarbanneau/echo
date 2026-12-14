import { BookOpen, Box, Rocket, Server, type LucideIcon } from "lucide-react";

function Space({
  x,
  y,
  color,
  icon: Icon,
  size = 1,
}: {
  x: number;
  y: number;
  color: string;
  icon: LucideIcon;
  size?: number;
}) {
  return (
    <g transform={`translate(${x} ${y}) scale(${size})`} color={color}>
      <circle r="33" fill="var(--bg)" />
      <circle r="29" stroke="white" opacity=".16" strokeWidth="2" />
      <circle
        r="29"
        stroke="currentColor"
        strokeWidth="2"
        pathLength="100"
        strokeDasharray="29 71"
        strokeLinecap="round"
        transform="rotate(56)"
      />
      <circle r="21" fill="currentColor" fillOpacity=".12" />
      <Icon width={21} height={21} x={-10.5} y={-10.5} strokeWidth={1.6} />
    </g>
  );
}

// Follow the same paths and Space identities as the Northlight product tour.
export function OrbitPaths() {
  return (
    <svg aria-hidden="true" className="orbit-paths" viewBox="0 0 1440 500" fill="none">
      <defs>
        <path id="west" d="M-32 40 C174 44 260 155 224 299 S62 442 24 548" />
        <path id="east" d="M1368 -28 C1194 84 1148 274 1328 374 Q1398 414 1510 426" />
      </defs>
      <g stroke="currentColor" opacity=".14" strokeDasharray="3 6">
        <use href="#west" />
        <use href="#east" />
      </g>
      <g stroke="currentColor" opacity=".065">
        <path d="M-60 134 C110 124 157 215 111 314 Q72 392 -40 426" />
        <path d="M-55 -68 C248 -8 375 175 269 382 Q223 470 163 529" />
        <path d="M1465 11 C1300 120 1270 267 1498 319" />
        <path d="M1247 -92 C997 172 1100 390 1443 520" />
      </g>
      <circle cx="111" cy="314" r="3" fill="#ff5435" />
      <circle cx="1328" cy="374" r="4" fill="var(--warn)" />
      <path d="M268 378h8v8h-8z" fill="#3d7bff" transform="rotate(15 272 382)" />
      <Space x={135} y={91} size={0.74} color="#b38aff" icon={Server} />
      <Space x={228} y={280} color="#579bff" icon={Rocket} />
      <Space x={1222} y={163} color="#22c8ab" icon={Box} />
      <Space x={1391} y={248} size={0.72} color="#ffc34f" icon={BookOpen} />
    </svg>
  );
}
