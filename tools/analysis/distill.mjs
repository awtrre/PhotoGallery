// 全库:L/14 + LAION(老师)和 MobileCLIP2-S0(学生),存每张的老师分和学生向量
import fs from 'node:fs'
import sharp from 'sharp'
import * as ort from 'onnxruntime-node'
import { env, RawImage, AutoProcessor, CLIPVisionModelWithProjection } from '@huggingface/transformers'
env.localModelPath = './models/'; env.allowRemoteModels = false
const idx = JSON.parse(fs.readFileSync('index_all.json', 'utf8'))
const L = JSON.parse(fs.readFileSync('laion_linear.json', 'utf8'))
const norm = (v) => { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n); return Array.from(v, (x) => x / n) }
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s }
const proc = await AutoProcessor.from_pretrained('Xenova/clip-vit-large-patch14')
const l14 = await CLIPVisionModelWithProjection.from_pretrained('Xenova/clip-vit-large-patch14', { dtype: 'fp16' })
const mc = await ort.InferenceSession.create('mc2/vision_model.onnx')
const out = []
let t = Date.now()
for (const [k, it] of idx.entries()) {
  try {
    const { image_embeds } = await l14(await proc(await RawImage.read(it.file)))
    const teacher = dot(norm(image_embeds.data), L.w) + L.b
    const { data } = await sharp(it.file).resize(256, 256, { fit: 'cover', kernel: 'linear' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const px = new Float32Array(3 * 65536)
    for (let i = 0; i < 65536; i++) for (let c = 0; c < 3; c++) px[c * 65536 + i] = data[i * 3 + c] / 255
    const r = await mc.run({ [mc.inputNames[0]]: new ort.Tensor('float32', px, [1, 3, 256, 256]) })
    out.push({ id: it.id, cat: it.cat, t: teacher, v: norm(r[mc.outputNames[0]].data).map((x) => +x.toFixed(5)) })
  } catch (e) { console.log('skip', it.file, e.message) }
  if (k % 500 === 0) { console.log(k, Math.round((Date.now() - t) / (k + 1)), 'ms/张'); fs.writeFileSync('distill_data.json', JSON.stringify(out)) }
}
fs.writeFileSync('distill_data.json', JSON.stringify(out))
console.log('done', out.length)
