declare module '*.wasm?url' {
  const address: string
  export default address
}
declare module '*.wasm?url&inline' {
  /** A `data:` address in base64. */
  const data: string
  export default data
}
