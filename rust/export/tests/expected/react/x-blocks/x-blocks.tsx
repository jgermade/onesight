// Generated from x-blocks.html. Do not edit.
import type { RichBlocks, RichText } from '../types'
import './x-blocks.css'

export interface XBlocksProps {
  body: RichBlocks
  title: RichText
  more?: RichBlocks
}

export function XBlocks({ body, title, more }: XBlocksProps) {
  return (
    <article data-c-x-blocks="">
      <h2 data-c-x-blocks="rich" dangerouslySetInnerHTML={{ __html: title }} />
      <div className="body" data-c-x-blocks="blocks" dangerouslySetInnerHTML={{ __html: body }} />
      <section data-c-x-blocks="blocks" dangerouslySetInnerHTML={{ __html: more ?? '' }} />
      <p data-c-x-blocks="">own <em data-c-x-blocks="">em</em></p>
      <ul data-c-x-blocks="">
        <li data-c-x-blocks="">own</li>
      </ul>
    </article>
  )
}
