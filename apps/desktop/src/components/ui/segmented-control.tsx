import type { KeyboardEvent, ReactNode } from 'react'

import type { IconComponent } from '@/lib/icons'
import { cn } from '@/lib/utils'

export interface SegmentedControlOption<T extends string> {
  id: T
  label: ReactNode
  icon?: IconComponent
}

interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedControlOption<T>[]
  value: T
  onChange: (id: T) => void
  className?: string
  /** Dims the whole track and blocks selection (e.g. gated behind a prerequisite). */
  disabled?: boolean
  /** `equal` (default) gives every option the widest option's width; `content`
   *  sizes each option to its own label, for filters with uneven labels/counts. */
  sizing?: 'equal' | 'content'
  /** Names the choice and makes it a radio group: one tab stop, the arrow keys choose. Without it, toggle buttons. */
  radioLabel?: string
}

/** How far each arrow key moves in a radio group. */
const ARROW_STEPS: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowLeft: -1, ArrowUp: -1 }

/**
 * Grouped one-row toggle used for small mutually-exclusive choices
 * (color mode, tool-call display, usage period, etc.). Flat by design —
 * no per-option borders, just a tinted track with a raised active pill.
 */
export function SegmentedControl<T extends string>({
  className,
  disabled = false,
  onChange,
  options,
  radioLabel,
  sizing = 'equal',
  value
}: SegmentedControlProps<T>) {
  const radio = radioLabel !== undefined

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = ARROW_STEPS[event.key]

    if (!step || disabled) {
      return
    }

    event.preventDefault()
    const count = options.length
    const next = (options.findIndex(({ id }) => id === value) + step + count) % count
    event.currentTarget.querySelectorAll('button')[next]?.focus()
    onChange(options[next].id)
  }

  return (
    <div
      aria-label={radioLabel}
      className={cn(
        'inline-grid w-fit grid-flow-col gap-0.5 rounded-[5px] bg-(--ui-bg-tertiary) p-0.5',
        sizing === 'equal' ? 'auto-cols-fr' : 'auto-cols-max',
        disabled && 'opacity-50',
        className
      )}
      data-slot="segmented-control"
      onKeyDown={radio ? move : undefined}
      role={radio ? 'radiogroup' : undefined}
    >
      {options.map(({ id, label, icon: Icon }) => {
        const active = value === id

        return (
          <button
            // A radio keeps its focus while a choice is being saved: a real `disabled` would drop it.
            {...(radio
              ? { 'aria-checked': active, 'aria-disabled': disabled || undefined, role: 'radio', tabIndex: active ? 0 : -1 }
              : { 'aria-pressed': active, disabled })}
            className={cn(
              'flex items-center justify-center gap-1 rounded-[3px] px-2.5 py-0.5 text-[0.6875rem] font-medium transition-colors hover:transition-none disabled:cursor-default aria-disabled:cursor-default',
              active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            )}
            key={id}
            onClick={() => (radio && disabled ? undefined : onChange(id))}
            type="button"
          >
            {Icon && <Icon className="size-3" />}
            {label}
          </button>
        )
      })}
    </div>
  )
}
