/**
 * Official vector brand icons and badges for platforms.
 * Uses exact vector paths and authentic brand gradients/colors.
 */
import type { SVGProps } from 'react'
import type { PlatformId } from '@shared/types'

interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number
}

export function WhatsAppLogo({ size = 16, className, ...props }: IconProps): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      {...props}
    >
      <circle cx="12" cy="12" r="12" fill="#25D366" />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M17.5 14.38c-.28-.14-1.63-.8-1.88-.89-.25-.09-.44-.14-.62.14-.19.28-.72.89-.88 1.08-.16.19-.32.21-.6.07-.28-.14-1.18-.43-2.25-1.39-.83-.74-1.39-1.66-1.55-1.94-.16-.28-.02-.43.12-.57.13-.13.28-.32.42-.48.14-.16.19-.28.28-.46.09-.19.05-.35-.02-.49-.07-.14-.62-1.5-.86-2.06-.23-.54-.46-.47-.63-.48-.16-.01-.35-.01-.54-.01-.19 0-.49.07-.74.35-.26.28-.98.96-.98 2.34s1 2.71 1.14 2.9c.14.19 1.97 3.01 4.77 4.22.67.29 1.19.46 1.59.59.67.21 1.28.18 1.76.11.54-.08 1.63-.67 1.86-1.31.23-.64.23-1.19.16-1.31-.07-.12-.25-.19-.53-.33zM12 4.5a7.5 7.5 0 0 0-6.4 11.41L4.5 19.5l3.71-1.07A7.5 7.5 0 1 0 12 4.5z"
        fill="#FFFFFF"
      />
    </svg>
  )
}

export function InstagramLogo({ size = 16, className, ...props }: IconProps): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      {...props}
    >
      <defs>
        <radialGradient id="ig-grad" cx="20%" cy="110%" r="130%">
          <stop offset="0%" stopColor="#fdf497" />
          <stop offset="5%" stopColor="#fdf497" />
          <stop offset="45%" stopColor="#fd5949" />
          <stop offset="60%" stopColor="#d6249f" />
          <stop offset="90%" stopColor="#285AEB" />
        </radialGradient>
      </defs>
      <rect width="24" height="24" rx="6.5" fill="url(#ig-grad)" />
      <rect x="5.5" y="5.5" width="13" height="13" rx="3.8" stroke="#FFFFFF" strokeWidth="1.6" />
      <circle cx="12" cy="12" r="3.2" stroke="#FFFFFF" strokeWidth="1.6" />
      <circle cx="15.8" cy="8.2" r="0.9" fill="#FFFFFF" />
    </svg>
  )
}

export function TelegramLogo({ size = 16, className, ...props }: IconProps): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      {...props}
    >
      <circle cx="12" cy="12" r="12" fill="#24A1DE" />
      <path
        d="M17.8 7.2 5.5 11.95c-.84.34-.83.8-.15 1.01l3.15.98 7.3-4.61c.35-.21.66-.1.4.13l-5.91 5.33-.22 3.27c.32 0 .46-.15.64-.32l1.54-1.5 3.2 2.36c.59.33 1.02.16 1.16-.54l2.1-9.9c.22-.86-.33-1.25-.89-.96z"
        fill="#FFFFFF"
      />
    </svg>
  )
}

export function DiscordLogo({ size = 16, className, ...props }: IconProps): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      {...props}
    >
      <circle cx="12" cy="12" r="12" fill="#5865F2" />
      <path
        d="M16.5 7.5a10.6 10.6 0 0 0-2.6-.8l-.1.3c1 .3 1.5.8 1.5.8a8.5 8.5 0 0 0-3.3-.7 8.5 8.5 0 0 0-3.3.7s.5-.5 1.5-.8l-.1-.3c-.9.2-1.8.5-2.6.8-1.7 2.5-2.1 4.9-1.9 7.3a10.8 10.8 0 0 0 3.3 1.7l.7-.9c-.6-.2-1.1-.6-1.6-1 .1.1.2.1.4.2 1.3.8 2.8 1.2 4.4 1.2s3.1-.4 4.4-1.2l.4-.2c-.5.4-1 .8-1.6 1l.7.9a10.8 10.8 0 0 0 3.3-1.7c.3-2.7-.4-5.1-1.8-7.3zM9.8 13.8c-.6 0-1.1-.6-1.1-1.3s.5-1.3 1.1-1.3 1.1.6 1.1 1.3-.5 1.3-1.1 1.3zm4.4 0c-.6 0-1.1-.6-1.1-1.3s.5-1.3 1.1-1.3 1.1.6 1.1 1.3-.5 1.3-1.1 1.3z"
        fill="#FFFFFF"
      />
    </svg>
  )
}

export function SlackLogo({ size = 16, className, ...props }: IconProps): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      {...props}
    >
      <circle cx="12" cy="12" r="12" fill="#4A154B" />
      <path
        d="M8.5 11.5a1.5 1.5 0 0 1-1.5-1.5V7a1.5 1.5 0 1 1 3 0v3a1.5 1.5 0 0 1-1.5 1.5zM6 13a1.5 1.5 0 0 1 1.5-1.5H9a1.5 1.5 0 1 1 0 3H7.5A1.5 1.5 0 0 1 6 13zm6.5-4.5a1.5 1.5 0 0 1 1.5-1.5H17a1.5 1.5 0 1 1 0 3h-3a1.5 1.5 0 0 1-1.5-1.5zM11 7a1.5 1.5 0 0 1 1.5 1.5V11a1.5 1.5 0 1 1-3 0V8.5A1.5 1.5 0 0 1 11 7zm4.5 5.5a1.5 1.5 0 0 1 1.5 1.5V17a1.5 1.5 0 1 1-3 0v-3a1.5 1.5 0 0 1 1.5-1.5zm2.5 1.5a1.5 1.5 0 0 1-1.5 1.5H15a1.5 1.5 0 1 1 0-3h1.5A1.5 1.5 0 0 1 18 14zM11.5 18.5a1.5 1.5 0 0 1-1.5 1.5H7a1.5 1.5 0 1 1 0-3h3a1.5 1.5 0 0 1 1.5 1.5zM13 17a1.5 1.5 0 0 1-1.5-1.5V13a1.5 1.5 0 1 1 3 0v2.5A1.5 1.5 0 0 1 13 17z"
        fill="#FFFFFF"
      />
    </svg>
  )
}

/** Render authentic platform brand logo. */
export function PlatformIcon({
  platformId,
  size = 16,
  className
}: {
  platformId: PlatformId
  size?: number
  className?: string
}): JSX.Element {
  switch (platformId) {
    case 'whatsapp':
      return <WhatsAppLogo size={size} className={className} />
    case 'instagram':
      return <InstagramLogo size={size} className={className} />
    case 'telegram':
      return <TelegramLogo size={size} className={className} />
    case 'discord':
      return <DiscordLogo size={size} className={className} />
    case 'slack':
      return <SlackLogo size={size} className={className} />
  }
}
