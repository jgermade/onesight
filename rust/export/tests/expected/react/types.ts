export interface User {
  id: string
  name: string
  email: string
}

export interface InvoiceLine {
  id: string
  concept: string
  quantity: number
  amount: string
  note?: string
}

export interface Tab {
  id: string
  label: string
  active: boolean
  badge?: number
}

export interface Person { id: string; name: string; boss?: Person; tags?: string[] }
export interface Writer { id: string; bio: RichText }
export interface XBox { id: string }

/** HTML with <em>, <strong>, <br> and <a> only. It is written as is: never pass text of users. */
export type RichText = string


/** HTML with paragraphs, headings, lists and quotes only. It is written as is: never pass text of users. */
export type RichBlocks = string
