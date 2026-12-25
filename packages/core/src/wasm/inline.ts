/** Inside the script, for one that runs in a page without network. */
import { initSync } from '../../../../rust/target/js/web/onesight_wasm.js'
import data from '../../../../rust/target/js/web/onesight_wasm_bg.wasm?url&inline'

initSync({ module: Uint8Array.from(atob(data.slice(data.indexOf(',') + 1)), (letter) => letter.charCodeAt(0)) })
export { call } from '../../../../rust/target/js/web/onesight_wasm.js'
