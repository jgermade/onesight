// Generated from x-form.html. Do not edit.
import './x-form.css'

export interface XFormProps {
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

export function XForm({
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
}: XFormProps) {
  return (
    <form onSubmit={($event) => { $event.preventDefault(); onSave?.(value) }} data-c-x-form="">
      <input
        type="text"
        value={value}
        onInput={($event) => onTyped?.($event.currentTarget.value)}
        onFocus={() => onEnter?.()}
        onBlur={() => onExit?.()}
        data-c-x-form=""
      />
      <input type="text" defaultValue={"initial & static"} data-c-x-form="" />
      <input type="number" value={value.length} onChange={() => {}} data-c-x-form="" />
      <input
        type="checkbox"
        value="v"
        checked={checked}
        onChange={($event) => onCheck?.($event.currentTarget.checked)}
        data-c-x-form=""
      />
      <input type="checkbox" defaultChecked data-c-x-form="" />
      <input type="checkbox" checked={checked} onChange={() => {}} data-c-x-form="" />
      <select value={choice} onChange={($event) => onChoose?.($event.currentTarget.value)} data-c-x-form="">
        <option value="a" data-c-x-form="">A</option>
        <option value="b" data-c-x-form="">B</option>
      </select>
      <textarea
        value={note}
        rows={2}
        onInput={($event) => onNote2?.($event.currentTarget.value)}
        data-c-x-form=""
      />
      <textarea defaultValue="static" data-c-x-form="" />
      <button type="submit" data-c-x-form="">go</button>
    </form>
  )
}
