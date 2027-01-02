// Generated from x-memory.html. Do not edit.
import { useState } from 'react'
import { hears } from '../hears'
import './x-memory.css'

export interface XMemoryProps {
  label: string
  setIsOpen?: string
  onTold?: (value: string) => void
  onTyped?: (value: string) => void
}

export function XMemory({ label, setIsOpen, onTold, onTyped }: XMemoryProps) {
  const [isOpen, setIsOpen_] = useState<boolean>(false)
  const [text, setText] = useState<string>('a; b')
  const [size, setSize] = useState<'s' | 'l'>('s')
  return (
    <div
      data-size={size}
      data-onesight-hears="escape"
      ref={hears({ escape: () => setIsOpen_(false) })}
      data-c-x-memory=""
    >
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => { onTold?.(label); setIsOpen_(($now) => !$now) }}
        data-c-x-memory=""
      >{label}</button>
      {isOpen ? (
        <>
          <input
            value={text}
            onInput={($event) => { onTyped?.($event.currentTarget.value); setText($event.currentTarget.value) }}
            data-c-x-memory=""
          />
          <p data-c-x-memory="">{text}{setIsOpen}</p>
        </>
      ) : null}
      <form
        onSubmit={($event) => { $event.preventDefault(); setSize('l'); setText('') }}
        data-c-x-memory=""
      >
        <button data-c-x-memory="">Send</button>
      </form>
    </div>
  )
}
