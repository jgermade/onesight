// Generated from tab-bar.html. Do not edit.
import type { ReactNode } from 'react'
import type { Tab } from '../types'
import './tab-bar.css'

export interface TabBarProps {
  label: string
  tabs: Tab[]
  orientation?: 'horizontal' | 'vertical'
  actions?: ReactNode
  onSelect?: (value: string) => void
}

export function TabBar({
  label,
  tabs,
  orientation = 'horizontal',
  actions,
  onSelect,
}: TabBarProps) {
  return (
    <nav className="tabs" aria-label={label} data-orientation={orientation} data-c-tab-bar="">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          className="tab"
          aria-pressed={tab.active}
          onClick={() => onSelect?.(tab.id)}
          data-c-tab-bar=""
        >{tab.label} {tab.badge ? <span className="badge" data-c-tab-bar="">{tab.badge}</span> : null}</button>
      ))}
      {actions}
    </nav>
  )
}
