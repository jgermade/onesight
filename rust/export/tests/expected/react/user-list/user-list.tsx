// Generated from user-list.html. Do not edit.
import type { ReactNode } from 'react'
import type { User } from '../types'
import './user-list.css'

export interface UserListProps {
  title: string
  users: User[]
  compact?: boolean
  header?: ReactNode
  empty?: ReactNode
  onSelect?: (value: string) => void
}

export function UserList({ title, users, compact = false, header, empty, onSelect }: UserListProps) {
  return (
    <section className="list" data-compact={compact} data-c-user-list="">
      {header ?? <h2 data-c-user-list="">{title}</h2>}
      <ul data-c-user-list="">
        {users.map((user) => (
          <li key={user.id} data-c-user-list="">
            <button type="button" onClick={() => onSelect?.(user.id)} data-c-user-list="">{user.name}</button>
            {!compact ? <small data-c-user-list="">{user.email}</small> : null}
          </li>
        ))}
      </ul>
      {!users.length ? (
        <>
          {empty ?? <>No users</>}
        </>
      ) : null}
    </section>
  )
}
