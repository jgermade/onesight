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
