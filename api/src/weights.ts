// 照片分的权重(README「算法」)。固定的手定比例,不再从反馈里学。

export const PARTS = ['aes', 'person', 'event', 'uniq', 'pref', 'cat', 'own'] as const
export type Part = (typeof PARTS)[number]
export type Weights = Record<Part, number>

/**
 * 美学是区分度最大的一项,给得最多;人物按"是谁 × 多大 × 清不清楚"连续给分,次之;
 * 独特性防止一堆差不多的普通照片排在前面;事件大多数照片都是满分、区分度小,压低;
 * 偏好只看收藏、相册集、分享过、看过,很多照片是 0,给中等;类别、自己拍的只做微调
 */
export const WEIGHTS: Weights = { aes: 0.35, person: 0.2, event: 0.1, uniq: 0.15, pref: 0.12, cat: 0.05, own: 0.03 }

/**
 * 技术质量折扣:加权和 × (0.6 + 0.4 × 技术分)。技术分 = 清晰度百分位,有脸时和最大那张脸的清晰度百分位取平均(和挑连拍代表用的同一个)。
 * 美学模型会给糊的自拍打高分,加法给技术分 0.25 都压不下去,所以乘在最后:最糊的打六折,最清楚的不打折
 */
export const QUALITY_FLOOR = 0.6

export const score = (x: Record<string, number>, w: Weights = WEIGHTS) =>
  PARTS.reduce((s, k) => s + w[k] * (x[k] ?? 0), 0) * (QUALITY_FLOOR + (1 - QUALITY_FLOOR) * (x.tech ?? 1))
