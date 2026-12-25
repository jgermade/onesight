// Generated from x-rich.html. Do not edit.
import type { ReactNode } from 'react'
import type { RichText, Writer } from '../types'
import './x-rich.css'

export interface XRichProps {
  title: RichText
  note?: RichText
  people: Writer[]
  label?: RichText
  children?: ReactNode
}

export function XRich({ title, note, people, label = 'a <em>b</em>', children }: XRichProps) {
  return (
    <div className="rich" data-c-x-rich="">
      <h3 className="title" data-c-x-rich="rich" dangerouslySetInnerHTML={{ __html: title }} />
      <p data-c-x-rich="rich" dangerouslySetInnerHTML={{ __html: note ?? '' }} />
      {note ? <p data-c-x-rich="rich" dangerouslySetInnerHTML={{ __html: note ?? '' }} /> : null}
      {people.map((person) => <li key={person.id} data-c-x-rich="rich" dangerouslySetInnerHTML={{ __html: person.bio }} />)}
      <p data-c-x-rich=""><b data-c-x-rich="rich" dangerouslySetInnerHTML={{ __html: label }} /> plain <em data-c-x-rich="">own</em></p>
      <section data-c-x-rich="">
        {children ?? <>none</>}
      </section>
    </div>
  )
}
