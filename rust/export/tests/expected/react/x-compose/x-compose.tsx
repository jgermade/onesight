// Generated from x-compose.html. Do not edit.
import { Fragment, type ReactNode } from 'react'
import type { Person } from '../types'
import { XBox } from '../x-box/x-box'
import './x-compose.css'

export interface XComposeProps {
  people: Person[]
  show: boolean
  label?: string
  inner?: ReactNode
  children?: ReactNode
  onToggled?: (value: boolean | undefined) => void
  onStepped?: (value: number) => void
  onPicked?: (value: string) => void
}

export function XCompose({
  people,
  show,
  label,
  inner,
  children,
  onToggled,
  onStepped,
  onPicked,
}: XComposeProps) {
  return (
    <div className="compose" data-c-x-compose="">
      <XBox />
      <XBox>
        <>
          {show ? <>shown</> : null}
        </>
      </XBox>
      <XBox>
        <>{label}</>
      </XBox>
      <XBox icon={<></>} />
      <XBox
        icon={(
          <>
            {show ? <i data-c-x-compose="">mine</i> : null}
          </>
        )}
      />
      <XBox>
        <>
          {inner}
        </>
      </XBox>
      <XBox>
        <>
          {children ?? <>own fallback</>}
        </>
      </XBox>
      <XBox
        open={true}
        count={7}
        tone="b"
        onToggle={($value) => onToggled?.($value)}
        onStep={($value) => onStepped?.($value)}
        icon={<><i data-c-x-compose="">mine</i> and text</>}
      > Some <i data-c-x-compose="">content</i></XBox>
      {people.map((person) => (
        <Fragment key={person.id}>
          <XBox open={show} onStep={() => onPicked?.(person.id)}>
            <>{person.name}</>
          </XBox>
          {person.tags?.map((tag) => (
            <XBox key={tag}>
              <>{tag}</>
            </XBox>
          ))}
        </Fragment>
      ))}
    </div>
  )
}
