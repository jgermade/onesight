<!-- Generated from x-form.html. Do not edit. -->

<script lang="ts">
  import './x-form.css'

  interface Props {
    value: string
    checked: boolean
    choice: string
    note?: string
    onSave?: (value: string) => void
    onTyped?: (value: string) => void
    onEnter?: () => void
    onExit?: () => void
    onCheck?: (value: boolean) => void
    onChoose?: (value: string) => void
    onNote2?: (value: string) => void
  }

  let {
    value,
    checked,
    choice,
    note,
    onSave,
    onTyped,
    onEnter,
    onExit,
    onCheck,
    onChoose,
    onNote2,
  }: Props = $props()
</script>

<form onsubmit={(event) => { event.preventDefault(); onSave?.(value) }} data-c-x-form="">
  <input
    type="text"
    value={value}
    oninput={(event) => onTyped?.(event.currentTarget.value)}
    onfocus={() => onEnter?.()}
    onblur={() => onExit?.()}
    data-c-x-form=""
  /><input type="text" value="initial &amp; static" data-c-x-form=""
  /><input type="number" value={value.length} data-c-x-form=""
  /><input
    type="checkbox"
    value="v"
    checked={checked}
    onchange={(event) => onCheck?.(event.currentTarget.checked)}
    data-c-x-form=""
  /><input type="checkbox" checked data-c-x-form=""
  /><input type="checkbox" checked={checked} data-c-x-form=""
  /><select value={choice} onchange={(event) => onChoose?.(event.currentTarget.value)} data-c-x-form="">
    <option value="a" data-c-x-form="">A</option
    ><option value="b" data-c-x-form="">B</option>
  </select
  ><textarea value={note} rows="2" oninput={(event) => onNote2?.(event.currentTarget.value)} data-c-x-form=""></textarea
  ><textarea value="static" data-c-x-form=""></textarea
  ><button type="submit" data-c-x-form="">go</button>
</form>
