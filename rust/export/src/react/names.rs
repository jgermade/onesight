//! Names that React has for the attributes and the events of HTML.

use crate::code::handler_name;

/// Attributes whose React name is not the HTML name. `data-*` and `aria-*` stay.
const ATTRIBUTES: [(&str, &str); 53] = [
    ("accept-charset", "acceptCharset"),
    ("accesskey", "accessKey"),
    ("allowfullscreen", "allowFullScreen"),
    ("autocapitalize", "autoCapitalize"),
    ("autocomplete", "autoComplete"),
    ("autocorrect", "autoCorrect"),
    ("autofocus", "autoFocus"),
    ("autoplay", "autoPlay"),
    ("charset", "charSet"),
    ("class", "className"),
    ("colspan", "colSpan"),
    ("contenteditable", "contentEditable"),
    ("controlslist", "controlsList"),
    ("crossorigin", "crossOrigin"),
    ("datetime", "dateTime"),
    ("disablepictureinpicture", "disablePictureInPicture"),
    ("disableremoteplayback", "disableRemotePlayback"),
    ("enctype", "encType"),
    ("enterkeyhint", "enterKeyHint"),
    ("fetchpriority", "fetchPriority"),
    ("for", "htmlFor"),
    ("formaction", "formAction"),
    ("formenctype", "formEncType"),
    ("formmethod", "formMethod"),
    ("formnovalidate", "formNoValidate"),
    ("formtarget", "formTarget"),
    ("frameborder", "frameBorder"),
    ("hreflang", "hrefLang"),
    ("http-equiv", "httpEquiv"),
    ("imagesizes", "imageSizes"),
    ("imagesrcset", "imageSrcSet"),
    ("inputmode", "inputMode"),
    ("itemid", "itemID"),
    ("itemprop", "itemProp"),
    ("itemref", "itemRef"),
    ("itemscope", "itemScope"),
    ("itemtype", "itemType"),
    ("maxlength", "maxLength"),
    ("minlength", "minLength"),
    ("nomodule", "noModule"),
    ("novalidate", "noValidate"),
    ("playsinline", "playsInline"),
    ("popovertarget", "popoverTarget"),
    ("popovertargetaction", "popoverTargetAction"),
    ("readonly", "readOnly"),
    ("referrerpolicy", "referrerPolicy"),
    ("rowspan", "rowSpan"),
    ("spellcheck", "spellCheck"),
    ("srcdoc", "srcDoc"),
    ("srclang", "srcLang"),
    ("srcset", "srcSet"),
    ("tabindex", "tabIndex"),
    ("usemap", "useMap"),
];

/// Attributes that React's types only accept as numbers.
pub const NUMERIC_ATTRIBUTES: [&str; 13] =
    ["cols", "colspan", "high", "low", "maxlength", "minlength", "optimum", "rows", "rowspan", "size", "span", "start", "tabindex"];

const EVENTS: [&str; 78] = [
    "abort",
    "animationEnd",
    "animationIteration",
    "animationStart",
    "beforeInput",
    "beforeToggle",
    "blur",
    "canPlay",
    "canPlayThrough",
    "change",
    "click",
    "compositionEnd",
    "compositionStart",
    "compositionUpdate",
    "contextMenu",
    "copy",
    "cut",
    "drag",
    "dragEnd",
    "dragEnter",
    "dragLeave",
    "dragOver",
    "dragStart",
    "drop",
    "durationChange",
    "emptied",
    "ended",
    "error",
    "focus",
    "input",
    "invalid",
    "keyDown",
    "keyPress",
    "keyUp",
    "load",
    "loadedData",
    "loadedMetadata",
    "loadStart",
    "mouseDown",
    "mouseEnter",
    "mouseLeave",
    "mouseMove",
    "mouseOut",
    "mouseOver",
    "mouseUp",
    "paste",
    "pause",
    "play",
    "playing",
    "pointerCancel",
    "pointerDown",
    "pointerEnter",
    "pointerLeave",
    "pointerMove",
    "pointerOut",
    "pointerOver",
    "pointerUp",
    "progress",
    "rateChange",
    "reset",
    "scroll",
    "scrollEnd",
    "seeked",
    "seeking",
    "select",
    "stalled",
    "submit",
    "suspend",
    "timeUpdate",
    "toggle",
    "touchCancel",
    "touchEnd",
    "touchMove",
    "touchStart",
    "transitionEnd",
    "volumeChange",
    "waiting",
    "wheel",
];

pub fn attribute_name(name: &str) -> String {
    if name.starts_with("data-") || name.starts_with("aria-") {
        return name.into();
    }
    if let Some((_, react_name)) = ATTRIBUTES.iter().find(|(html_name, _)| *html_name == name) {
        return (*react_name).into();
    }
    // The rest with separators are SVG: stroke-width, xlink:href.
    let mut result = String::new();
    let mut chars = name.chars().peekable();
    while let Some(c) = chars.next() {
        match chars.next_if(|next| matches!(c, '-' | ':') && next.is_ascii_lowercase()) {
            Some(letter) => result.push(letter.to_ascii_uppercase()),
            None => result.push(c),
        }
    }
    result
}

/// React prop for a DOM event, if React has one.
pub fn event_name(name: &str) -> Option<String> {
    if name == "dblclick" {
        return Some("onDoubleClick".into());
    }
    EVENTS.iter().find(|event| event.to_ascii_lowercase() == name).map(|event| handler_name(event))
}
