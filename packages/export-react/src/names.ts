/** Attributes whose React name is not the HTML name. `data-*` and `aria-*` stay. */
const ATTRIBUTES: Readonly<Record<string, string>> = {
  'accept-charset': 'acceptCharset', accesskey: 'accessKey', allowfullscreen: 'allowFullScreen',
  autocapitalize: 'autoCapitalize', autocomplete: 'autoComplete', autocorrect: 'autoCorrect', autofocus: 'autoFocus',
  autoplay: 'autoPlay', charset: 'charSet', class: 'className', colspan: 'colSpan', contenteditable: 'contentEditable',
  controlslist: 'controlsList', crossorigin: 'crossOrigin', datetime: 'dateTime',
  disablepictureinpicture: 'disablePictureInPicture', disableremoteplayback: 'disableRemotePlayback',
  enctype: 'encType', enterkeyhint: 'enterKeyHint', fetchpriority: 'fetchPriority', for: 'htmlFor',
  formaction: 'formAction', formenctype: 'formEncType', formmethod: 'formMethod', formnovalidate: 'formNoValidate',
  formtarget: 'formTarget', frameborder: 'frameBorder', hreflang: 'hrefLang', 'http-equiv': 'httpEquiv',
  imagesizes: 'imageSizes', imagesrcset: 'imageSrcSet', inputmode: 'inputMode', itemid: 'itemID', itemprop: 'itemProp',
  itemref: 'itemRef', itemscope: 'itemScope', itemtype: 'itemType', maxlength: 'maxLength', minlength: 'minLength',
  nomodule: 'noModule', novalidate: 'noValidate', playsinline: 'playsInline', popovertarget: 'popoverTarget',
  popovertargetaction: 'popoverTargetAction', readonly: 'readOnly', referrerpolicy: 'referrerPolicy',
  rowspan: 'rowSpan', spellcheck: 'spellCheck', srcdoc: 'srcDoc', srclang: 'srcLang', srcset: 'srcSet',
  tabindex: 'tabIndex', usemap: 'useMap',
}

/** Attributes that React's types only accept as numbers. */
export const NUMERIC_ATTRIBUTES: ReadonlySet<string> = new Set([
  'cols', 'colspan', 'high', 'low', 'maxlength', 'minlength', 'optimum', 'rows', 'rowspan', 'size', 'span', 'start',
  'tabindex',
])

const EVENTS = [
  'abort', 'animationEnd', 'animationIteration', 'animationStart', 'beforeInput', 'beforeToggle', 'blur', 'canPlay',
  'canPlayThrough', 'change', 'click', 'compositionEnd', 'compositionStart', 'compositionUpdate', 'contextMenu', 'copy',
  'cut', 'drag', 'dragEnd', 'dragEnter', 'dragLeave', 'dragOver', 'dragStart', 'drop', 'durationChange', 'emptied',
  'ended', 'error', 'focus', 'input', 'invalid', 'keyDown', 'keyPress', 'keyUp', 'load', 'loadedData', 'loadedMetadata',
  'loadStart', 'mouseDown', 'mouseEnter', 'mouseLeave', 'mouseMove', 'mouseOut', 'mouseOver', 'mouseUp', 'paste',
  'pause', 'play', 'playing', 'pointerCancel', 'pointerDown', 'pointerEnter', 'pointerLeave', 'pointerMove',
  'pointerOut', 'pointerOver', 'pointerUp', 'progress', 'rateChange', 'reset', 'scroll', 'scrollEnd', 'seeked',
  'seeking', 'select', 'stalled', 'submit', 'suspend', 'timeUpdate', 'toggle', 'touchCancel', 'touchEnd', 'touchMove',
  'touchStart', 'transitionEnd', 'volumeChange', 'waiting', 'wheel',
]

const EVENT_NAMES: ReadonlyMap<string, string> = new Map([
  ...EVENTS.map((name) => [name.toLowerCase(), handlerName(name)] as const),
  ['dblclick', 'onDoubleClick'],
])

export function attributeName(name: string): string {
  if (/^(?:data|aria)-/.test(name)) return name
  if (Object.hasOwn(ATTRIBUTES, name)) return ATTRIBUTES[name]!
  // The rest with separators are SVG: stroke-width, xlink:href.
  return name.replace(/[-:]([a-z])/g, (_, letter: string) => letter.toUpperCase())
}

/** React prop for a DOM event, if React has one. */
export function eventName(name: string): string | undefined {
  return EVENT_NAMES.get(name)
}

export function handlerName(event: string): string {
  return `on${event[0]!.toUpperCase()}${event.slice(1)}`
}
