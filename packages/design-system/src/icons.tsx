import React from "react";

export interface ToyIconProps extends React.SVGProps<SVGSVGElement> {
  size?: number | string;
}

function make(name: string, paths: React.ReactNode, strokeWidth = 3.5) {
  function Icon({ size = "1em", ...rest }: ToyIconProps) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        {...rest}
      >
        {paths}
      </svg>
    );
  }
  Icon.displayName = name;
  return Icon;
}

/** Chunky, round-capped icons drawn to match the 3px ink outlines. */
export const Icons = {
  Check: make("CheckIcon", <path d="M5 12.5l4.5 4.5L19 7.5" />),
  Close: make("CloseIcon", <path d="M6 6l12 12M18 6L6 18" />),
  Plus: make("PlusIcon", <path d="M12 5v14M5 12h14" />, 4),
  Minus: make("MinusIcon", <path d="M5 12h14" />, 4),
  Lock: make(
    "LockIcon",
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="3" fill="currentColor" stroke="none" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
    </>,
    3,
  ),
  Info: make(
    "InfoIcon",
    <>
      <path d="M12 11v6" />
      <circle cx="12" cy="6.8" r="1.6" fill="currentColor" stroke="none" />
    </>,
  ),
  Alert: make(
    "AlertIcon",
    <>
      <path d="M12 5.5v8" />
      <circle cx="12" cy="18" r="1.6" fill="currentColor" stroke="none" />
    </>,
  ),
  Star: make(
    "StarIcon",
    <path
      d="M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"
      fill="currentColor"
      strokeWidth={2}
    />,
    2,
  ),
  SoundOn: make(
    "SoundOnIcon",
    <>
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" strokeWidth={2.5} />
      <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" strokeWidth={2.5} />
    </>,
  ),
  SoundOff: make(
    "SoundOffIcon",
    <>
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" strokeWidth={2.5} />
      <path d="M16 9.5l5 5M21 9.5l-5 5" strokeWidth={2.5} />
    </>,
  ),
} as const;

export type ToyIconName = keyof typeof Icons;
