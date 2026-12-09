// 照片分析的模型和参数(README「算法」)。模型名带版本,必须和后端 CONFIG.ANALYSIS_* 一致,
// 不一致时后端拒收(说明页面还是旧代码,刷新即可)

export const ANALYSIS = {
  CLIP_MODEL: 'mobileclip2-s0-fp32@1',
  FACE_MODEL: 'yunet-2023mar+w600k_mbf@1',
  // 模型文件在站点产物里(vite.config.ts 的 analysisModels,文件名带内容哈希),下载一次后放进 Cache API;
  // 换缓存名时旧的缓存会被删掉(pg-models-v1 是以前从 R2 下的)
  CACHE: 'pg-models-v2',
  OLD_CACHES: ['pg-models-v1'],
  // 开发时 ORT 运行时的 wasm 直接读 node_modules(线上用构建时压缩进产物的,见 vite.config.ts 的 ortWasmGz)
  URL_ORT_WASM_DEV: '/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm',

  CLIP_SIZE: 256, // MobileCLIP2-S0 的输入边长:短边缩到 256、中心裁正方形,像素 /255,不做均值方差归一化
  DET_SIZE: 640, // YuNet 输入 640×640,BGR,0~255
  DET_SCORE: 0.6, // 解码时的最低分(NMS 前)
  DET_KEEP: 0.7, // 最后保存的最低分
  TILE: 0.575, // 2×2 切块,每块占边长的比例(有重叠),找合影里的小脸
  FACES_MAX: 40,

  PREFETCH: 6, // 算当前这张时提前下载几张(手机 2 张,见 analyzer.ts)
  POST_EVERY: 10, // 攒够几张上报一次
  PENDING_BATCH: 50, // 一次向服务器要多少张待分析的(后端上限 100)
  WORKER_RECYCLE: 200, // Worker 处理多少张后重建(防 ORT 的内存泄漏)
  RECENT_ROWS: 30, // 面板里显示最近多少张
}
