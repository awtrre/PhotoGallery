// 文本原型:MobileCLIP2-S0 fp32 文本塔,每组提示词的向量平均后 L2 归一化。输出 prototypes.json { key: number[] }
import fs from 'node:fs'
import * as ort from 'onnxruntime-node'
import { env, AutoTokenizer } from '@huggingface/transformers'
env.localModelPath = './models/'
env.allowRemoteModels = false

export const PROMPTS = {
  photo: ['a personal photo', 'a photo of everyday life taken with a phone', 'a snapshot of people, places or things'],
  'utility:chat': ['a screenshot of a chat conversation', 'a screenshot of a messaging app with text bubbles'],
  'utility:document': ['a photo of a document with text', 'a scanned page of printed text'],
  'utility:receipt': ['a photo of a receipt', 'an invoice or a bill'],
  'utility:board': ['a photo of a whiteboard or blackboard', 'lecture slides projected on a screen'],
  'utility:screen': ['a photo of a computer screen', 'a photo of a monitor showing text'],
  'utility:meme': ['a meme with text', 'an internet meme image'],
  'utility:qrcode': ['a QR code', 'a barcode'],
  'utility:accident': ['an accidental black photo taken in a pocket', 'a blurry accidental photo of nothing'],
  'utility:product': ['a screenshot of an online shopping product listing', 'a product photo with a price'],
  'utility:app': ['a screenshot of a phone app', 'a screenshot of a website'],
  'theme:sunset': ['a sunset', 'a sunrise sky with orange clouds'],
  'theme:beach': ['a beach by the sea', 'ocean waves on the shore'],
  'theme:snow': ['snow', 'a snowy winter scene'],
  'theme:flowers': ['flowers in bloom', 'a close-up of flowers'],
  'theme:cherry': ['cherry blossoms', 'sakura trees in bloom'],
  'theme:autumn': ['autumn leaves', 'red and yellow fall foliage'],
  'theme:mountain': ['mountains', 'a mountain landscape'],
  'theme:lake': ['a lake', 'a calm river or lake landscape'],
  'theme:forest': ['a forest', 'a path through green trees'],
  'theme:nightcity': ['a city at night with lights', 'a night skyline'],
  'theme:sky': ['a blue sky with clouds', 'dramatic clouds in the sky'],
  'theme:food': ['delicious food on a plate', 'a meal at a restaurant'],
  'theme:dessert': ['a dessert', 'a cake or sweets'],
  'theme:coffee': ['a cup of coffee', 'a drink in a cafe'],
  'theme:hotpot': ['hot pot', 'a Chinese hot pot meal'],
  'theme:cat': ['a cat', 'a cute cat'],
  'theme:dog': ['a dog', 'a cute dog'],
  'theme:concert': ['a concert with stage lights', 'a live music performance'],
  'theme:birthday': ['a birthday party', 'a birthday cake with candles'],
  'theme:graduation': ['a graduation ceremony', 'students in graduation gowns'],
  'theme:party': ['friends at a party', 'a group of people celebrating'],
  'theme:selfie': ['a selfie', 'a self portrait taken with a phone'],
  'theme:group': ['a group photo of friends', 'people posing together for a photo'],
  'theme:hiking': ['hiking on a trail', 'people hiking in the mountains'],
  'theme:sports': ['playing sports', 'a sports game'],
  'theme:museum': ['a museum exhibition', 'an art gallery'],
  'theme:temple': ['a temple', 'traditional Chinese architecture'],
  'theme:campus': ['a university campus', 'a school building'],
  'theme:street': ['a city street', 'people walking on a street'],
  'theme:architecture': ['modern architecture', 'a tall building'],
  'theme:fireworks': ['fireworks', 'fireworks in the night sky'],
  'theme:newyear': ['Chinese New Year decorations', 'red lanterns and spring festival'],
  'theme:christmas': ['a Christmas tree', 'Christmas decorations'],
  'theme:amusement': ['an amusement park', 'a roller coaster or ferris wheel'],
  'theme:aquarium': ['an aquarium', 'fish in an aquarium'],
  'theme:zoo': ['animals at a zoo', 'a panda'],
  'theme:baby': ['a baby', 'a young child'],
  'trip:airport': ['an airport terminal', 'an airplane'],
  'trip:train': ['a train station', 'a high-speed train'],
  'trip:suitcase': ['a suitcase', 'luggage'],
  'trip:ticket': ['a boarding pass', 'a train ticket'],
  'trip:hotel': ['a hotel room', 'a hotel bed'],
}

const tok = await AutoTokenizer.from_pretrained('Xenova/clip-vit-base-patch32')
const sess = await ort.InferenceSession.create('mc2/text_model.onnx')
async function embed(text) {
  const ids = tok.encode(text).slice(0, 77)
  const arr = new BigInt64Array(77)
  ids.forEach((x, i) => (arr[i] = BigInt(x)))
  const r = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('int64', arr, [1, 77]) })
  const v = Array.from(r[sess.outputNames[0]].data)
  const n = Math.hypot(...v)
  return v.map((x) => x / n)
}
const out = {}
for (const [k, ps] of Object.entries(PROMPTS)) {
  const vs = await Promise.all(ps.map(embed))
  const m = vs[0].map((_, i) => vs.reduce((s, v) => s + v[i], 0) / vs.length)
  const n = Math.hypot(...m)
  out[k] = m.map((x) => x / n)
}
fs.writeFileSync('prototypes.json', JSON.stringify(out))
console.log('prototypes', Object.keys(out).length)
