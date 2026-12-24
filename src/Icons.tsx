import { appVersion } from "../version";

const paths = {
  story: "M5 4q0-1 1-1h12q1 0 1 1v17l-7-5-7 5z",
  analysis:
    "M13 21H5a2 2 0 0 1-2-2V5q0-2 2-2h9l5 5v4M14 3v5h5M7 9h3M7 13h2M18.5 18.5 22 22 M19.5 16a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0",
  exec: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M10 8l6 4-6 4z",
  auto: "m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
  down: "m6 9 6 6 6-6",
  right: "m9 6 6 6-6 6",
  out: "M6 18 18 6M6 6h12v12",
  run: "M3 12a9 9 0 1 1 3 6.7M3 5v7h6M10.5 8.8l5 3.2-5 3.2z",
  home: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  plus: "M12 4v16M4 12h16",
  search: "M17.5 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0M16 16l5 5",
  sort: "M7 4v16m-4-4 4 4 4-4M17 20V4m-4 4 4-4 4 4",
  alert: "M12 8v5m0 3v.5M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
  query:
    "M9 9a3 3 0 1 1 5 2.4Q12 12.4 12 14m0 2.5v.1M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
  check: "m5 12 4 4L19 6",
  done: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0m-15 0 3.5 3.5 6.5-7",
  list: "M9 6h12M9 12h12M9 18h12M3 5l1.5 1.5L7 3.7M3 11l1.5 1.5L7 9.7M3 17l1.5 1.5L7 15.7",
  cases:
    "M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M3 6h18v14H3zM3 12h7m4 0h7M10 11h4v3h-4z",
  link: "M10 13a5 5 0 0 0 7 .3l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7-.3l-3 3a5 5 0 0 0 7 7l2-2",
  user: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-1q0-5 8-5t8 5v1",
  layers: "m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  close: "M6 6l12 12M6 18 18 6",
  arrow: "M4 12h15m-6-6 6 6-6 6",
  send: "M12 20V4M5 11l7-7 7 7",
  spark: "M10 4q1 9 8 9-7 0-8 9-1-9-8-9 7 0 8-9ZM19 2v6m-3-3h6",
  filter:
    "M3 6h5m4 0h9M3 18h9m4 0h5M3 12h11m4 0h3M12 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0M16 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  web: "M3 4h18v16H3zM3 9h18M6 6.5h.5m3 0h.5",
  target:
    "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 12h.1",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2",
  star: "M12 3l2.8 5.9 6.5 1-4.7 4.5 1.1 6.6-5.7-3.2L6.3 21l1.1-6.6-4.7-4.5 6.5-1z",
  bars: "M4 20V10m8 10V4m8 16v-7",
};

export type IconName = keyof typeof paths;
export function Icon({
  name,
  size = 17,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={className}
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export function Brand() {
  return (
    <div className="brand">
      <svg width="34" height="34" viewBox="0 0 36 36">
        <rect x="1" y="1" width="34" height="34" fill="currentColor" rx="11" />
        <g
          stroke="var(--logo,#fff)"
          fill="none"
          strokeWidth="3.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M26 17.4a8.6 8.6 0 1 1-5-7.9" />
          <path d="m14 17 3 3 10-10m-6 14 5 4" />
        </g>
      </svg>
      <span className="brandVersion">v{appVersion}</span>
      <span className="brandName">QA Studio</span>
    </div>
  );
}
