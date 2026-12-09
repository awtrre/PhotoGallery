/** vite.config.ts 的 ortWasmParts:构建时切段放进产物的 ORT 运行时 wasm 各段的地址(按顺序拼接);开发时为 null */
declare module 'virtual:ort-wasm-parts' {
  const urls: string[] | null
  export default urls
}

/** vite.config.ts 的 analysisModels:三个模型各自的地址数组(切段的按顺序拼接) */
declare module 'virtual:analysis-models' {
  const models: { clip: string[]; det: string[]; face: string[] }
  export default models
}
