/** For the browser, which downloads it once as a file of its own. */
import init from '../../../../rust/target/js/web/onesight_wasm.js'
import address from '../../../../rust/target/js/web/onesight_wasm_bg.wasm?url'

await init({ module_or_path: address })
export { call } from '../../../../rust/target/js/web/onesight_wasm.js'
