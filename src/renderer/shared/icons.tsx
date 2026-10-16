/**
 * Inline SVG icon set. Thin 1.5px strokes on `currentColor` to match the
 * quiet, precise Apple-style chrome — colour comes from the parent's text
 * colour, size from the `size` prop (default 18).
 */
import type { SVGProps } from 'react'

interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number
}

function base({ size = 18, ...props }: IconProps): SVGProps<SVGSVGElement> {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    ...props
  }
}

export function SearchIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.2-3.2" />
    </svg>
  )
}

export function SendIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="M12 19V5" />
      <path d="m6 11 6-6 6 6" />
    </svg>
  )
}

export function CheckIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="m5 12.5 4.5 4.5L19 6.5" />
    </svg>
  )
}

export function OpenIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="M8 8h8v8" />
      <path d="M8 16 16 8" />
    </svg>
  )
}

export function ImageIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="m4 17 4.5-4.5a2 2 0 0 1 2.8 0L20 21" />
    </svg>
  )
}

export function AlertIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="M12 4 2.5 20h19L12 4Z" />
      <path d="M12 10v4" />
      <path d="M12 17.5h.01" />
    </svg>
  )
}

export function CloseIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  )
}

export function SettingsIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

export function SpinnerIcon({ size = 18, className, ...props }: IconProps): JSX.Element {
  return (
    <svg
      {...base({ size, ...props })}
      className={`animate-spin ${className ?? ''}`.trim()}
      aria-hidden="true"
    >
      <path d="M12 3a9 9 0 1 0 9 9" opacity="0.9" />
    </svg>
  )
}

/** Brand paw — used in empty/idle states. Filled, not stroked. */
export function PawIcon({ size = 18, ...props }: IconProps): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" {...props}>
      <ellipse cx="7" cy="9.5" rx="1.9" ry="2.5" />
      <ellipse cx="12" cy="7.5" rx="1.9" ry="2.6" />
      <ellipse cx="17" cy="9.5" rx="1.9" ry="2.5" />
      <path d="M12 12.5c-2.7 0-5 1.8-5 4.1 0 1.7 1.4 2.6 3 2.6 1 0 1.4-.4 2-.4s1 .4 2 .4c1.6 0 3-.9 3-2.6 0-2.3-2.3-4.1-5-4.1Z" />
    </svg>
  )
}

/** Cat mascot icon — renders the EXACT mascot cat with body, tail, and eyes. */
export function CatIcon({ size = 18, className, ...props }: IconProps): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 200 250"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      {...props}
    >
      {/* Tail */}
      <path
        d="M 146,202 C 164,195 184,196 192,210 C 198,221 194,236 182,242 C 178,244 174,242 176,237 C 182,229 186,219 182,211 C 178,204 162,206 148,213 Z"
        fill="#141418"
      />
      <circle cx="180" cy="240" r="4" fill="#141418" />
      {/* Body / Head / Ears */}
      <path
        d="M 100,74 Q 106,75 112,82 L 143,50 L 150,104 C 150,110 150,113 150,116 C 150,132 139,140 139,150 C 139,164 158,188 160,212 C 161,228 150,242 128,245 C 118,247 82,247 72,245 C 50,242 39,228 40,212 C 42,188 61,164 61,150 C 61,140 50,132 50,116 C 50,113 50,110 50,104 L 57,50 L 88,82 Q 94,75 100,74 Z"
        fill="#141418"
      />
      {/* Inner Ear Highlights */}
      <path d="M 64,62 L 78,84 L 58,84 Z" fill="#22222A" opacity="0.8" />
      <path d="M 136,62 L 122,84 L 142,84 Z" fill="#22222A" opacity="0.8" />
      {/* Left Eye */}
      <ellipse
        cx="73"
        cy="120"
        rx="17"
        ry="25"
        transform="rotate(-13 73 120)"
        fill="#FFE600"
      />
      {/* Left Pupil */}
      <ellipse
        cx="73"
        cy="120"
        rx="4.5"
        ry="16"
        transform="rotate(-13 73 120)"
        fill="#111114"
      />
      {/* Right Eye */}
      <ellipse
        cx="127"
        cy="120"
        rx="17"
        ry="25"
        transform="rotate(13 127 120)"
        fill="#FFE600"
      />
      {/* Right Pupil */}
      <ellipse
        cx="127"
        cy="120"
        rx="4.5"
        ry="16"
        transform="rotate(13 127 120)"
        fill="#111114"
      />
    </svg>
  )
}

export function PlayIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)} fill="currentColor" stroke="none">
      <polygon points="6,4 20,12 6,20" />
    </svg>
  )
}

export function PauseIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)} fill="currentColor" stroke="none">
      <rect x="6" y="4" width="4" height="16" rx="1" />
      <rect x="14" y="4" width="4" height="16" rx="1" />
    </svg>
  )
}

export function MicIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" x2="12" y1="19" y2="22" />
    </svg>
  )
}

export function ReplyIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <polyline points="9 17 4 12 9 7" />
      <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
    </svg>
  )
}

export function CopyIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </svg>
  )
}

/** A file with a folded corner — the shape of "something you can save". */
export function FileIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
    </svg>
  )
}

/** The action affordance on a downloadable file: an arrow into a tray. */
export function DownloadIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="M7 10l5 5 5-5" />
      <path d="M12 15V3" />
    </svg>
  )
}

/** Shown while a download is in flight. */
export function LoaderIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="M12 3v4" />
      <path d="M12 17v4" />
      <path d="M3 12h4" />
      <path d="M17 12h4" />
      <path d="M5.6 5.6l2.8 2.8" />
      <path d="M15.6 15.6l2.8 2.8" />
      <path d="M18.4 5.6l-2.8 2.8" />
      <path d="M8.4 15.6l-2.8 2.8" />
    </svg>
  )
}

export function HeartIcon({ size = 18, filled = false, ...props }: IconProps & { filled?: boolean }): JSX.Element {
  return (
    <svg
      {...base({ size, ...props })}
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
    >
      <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
    </svg>
  )
}

export function SmileIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <circle cx="12" cy="12" r="10" />
      <path d="M8 14s1.5 2 4 2 4-2 4-2" />
      <line x1="9" x2="9.01" y1="9" y2="9" />
      <line x1="15" x2="15.01" y1="9" y2="9" />
    </svg>
  )
}

export function PaperclipIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  )
}

export function CheckSingleIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

export function CheckDoubleIcon({ size = 18, className, ...props }: IconProps): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      {...props}
    >
      <path d="m1.5 9.5 3.5 3.5 8-8" />
      <path d="m6.5 9.5 3.5 3.5 6.5-6.5" />
    </svg>
  )
}

export function ChevronDownIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

export function ArrowBackIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="m15 18-6-6 6-6" />
    </svg>
  )
}

export function TrashIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="M3 6h18" />
      <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
    </svg>
  )
}

export function EditIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  )
}

export function BrainIcon(props: IconProps): JSX.Element {
  return (
    <svg {...base(props)}>
      <path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 4.44-5.04z" />
      <path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-4.44-5.04z" />
    </svg>
  )
}

