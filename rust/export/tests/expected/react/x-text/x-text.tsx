// Generated from x-text.html. Do not edit.
import { Fragment } from 'react'
import type { Person } from '../types'
import './x-text.css'

export interface XTextProps {
  person: Person
  zero: number
  empty: string
  missing?: string
}

export function XText({ person, zero, empty, missing }: XTextProps) {
  return (
    <div data-c-x-text="">
      <p data-c-x-text="">{person.name} <b data-c-x-text="">bold</b><i data-c-x-text="">italic</i> <u data-c-x-text="">under</u> tail </p>
      <p data-c-x-text="">{"a b  c {x} {{ y <z> &amp; \"q\" 'r' \\n"}</p>
      <p title={"\"a\" &lt; {b} \\ 'c'"} data-c-x-text="">[{zero}][{empty}][{missing}][{missing?.length}]</p>
      <p data-c-x-text="">{person.boss?.name} {person.boss?.boss?.name} {person.boss?.tags?.length}</p>
      <pre data-c-x-text="">{"  kept   as\n    written "}{person.name}{"\n  "}<b data-c-x-text=""> in  bold </b>{"\n"}</pre>
      {zero ? <b data-c-x-text="">never</b> : null}
      {!zero ? <>text only {zero}</> : null}
      {missing?.length ? <b data-c-x-text="">never</b> : null}
      {person.tags?.map((tag) => <b key={tag} data-c-x-text="">{tag}</b>)}
      {person.boss?.tags?.map((tag) => <Fragment key={tag}>{tag}, </Fragment>)}
    </div>
  )
}
