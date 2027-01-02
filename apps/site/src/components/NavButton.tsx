import type { ReactNode } from 'react'
import { Link, type LinkProps } from '@tanstack/react-router'

/**
 * A page header's link to another page, at least 44px each way. `className` is
 * its padding and how it shares the row, which each header sets for itself.
 */
export function NavButton({
  to,
  className = 'shrink-0 px-3',
  children,
}: {
  to: LinkProps['to']
  className?: string
  children: ReactNode
}) {
  return (
    <Link
      to={to}
      className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center whitespace-nowrap rounded-lg bg-indigo-100 text-sm font-medium text-indigo-800 ${className}`}
    >
      {children}
    </Link>
  )
}
