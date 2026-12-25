<!-- Generated from user-list.html. Do not edit. -->

<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { User } from '../types'
  import './user-list.css'

  interface Props {
    title: string
    users: User[]
    compact?: boolean
    header?: Snippet
    empty?: Snippet
    onSelect?: (value: string) => void
  }

  let { title, users, compact = false, header, empty, onSelect }: Props = $props()
</script>

<section class="list" data-compact={compact} data-c-user-list="">
  {#if header}{@render header()}{:else}
    <h2 data-c-user-list="">{title}</h2>
  {/if
  }<ul data-c-user-list="">
    {#each users as user (user.id)}
      <li data-c-user-list="">
        <button type="button" onclick={() => onSelect?.(user.id)} data-c-user-list="">{user.name}</button
        >{#if !compact}
          <small data-c-user-list="">{user.email}</small>
        {/if}
      </li>
    {/each}
  </ul
  >{#if !users.length}
    {#if empty}{@render empty()}{:else}No users{/if}
  {/if}
</section>
