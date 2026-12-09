import { useSyncExternalStore } from 'react'
import { analysisStore } from './analyzer'

/** 分析的进度和最近分析的照片(给 Collections 右上角的按钮和面板用) */
export const useAnalysis = () => useSyncExternalStore(analysisStore.subscribe, analysisStore.snapshot)
