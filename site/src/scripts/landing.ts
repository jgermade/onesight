/* The card that can be edited, and the buttons that copy. The rest of the page needs no JavaScript. */

type Name = 'round' | 'space'

const canvas = document.querySelector<HTMLElement>('[data-demo]')
const piece = canvas?.querySelector<HTMLElement>('.piece')
if (canvas && piece) {
  const now: Record<Name, number> = { round: 36, space: 32 }
  const handles = [...canvas.querySelectorAll<HTMLElement>('[data-handle]')]

  const set = (handle: HTMLElement, wanted: number): void => {
    const name = handle.dataset.handle as Name
    const value = Math.round(Math.min(Number(handle.ariaValueMax), Math.max(Number(handle.ariaValueMin), wanted)))
    now[name] = value
    handle.ariaValueNow = String(value)
    canvas.style.setProperty(`--${name}`, String(value))
    canvas.querySelector(`[data-shows=${name}]`)!.textContent = String(value)
    canvas.dataset.used = ''
  }

  for (const handle of handles) {
    const name = handle.dataset.handle as Name
    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault()
      handle.focus({ preventScroll: true })
      handle.setPointerCapture(event.pointerId)
    })
    handle.addEventListener('pointermove', (event) => {
      if (!handle.hasPointerCapture(event.pointerId)) return
      const { left, top } = piece.getBoundingClientRect()
      const [x, y] = [event.clientX - left, event.clientY - top]
      // The handle of the corner is on its curve, which is at 0.29 of the radius.
      set(handle, name === 'round' ? (x + y) / 2 / 0.2929 : x)
    })
    handle.addEventListener('keydown', (event) => {
      const steps: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10, Home: -100, End: 100 }
      const step = steps[event.key]
      if (step === undefined) return
      event.preventDefault()
      set(handle, now[name] + step)
    })
  }
}

// The design emits "copy", and says nothing about it: it is for this script.
let pressed: HTMLElement | null = null
document.addEventListener('click', (event) => { pressed = (event.target as Element).closest('button') }, true)
document.addEventListener('onesight:copy', (event) => {
  const button = pressed
  const { value } = (event as CustomEvent<{ value: string }>).detail
  void navigator.clipboard.writeText(value).then(() => 'Copied', () => 'Not copied').then((text) => {
    if (!button) return
    button.textContent = text
    setTimeout(() => { button.textContent = 'Copy' }, 1600)
  })
})
