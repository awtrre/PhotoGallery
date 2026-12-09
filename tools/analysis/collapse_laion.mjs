// LAION improved-aesthetic-predictor 的 5 层 Linear 之间没有激活函数,整体是线性的:合并成 aes = w·v + b(768 维)。
// 输入 laion.json(pth2bin.py 的输出),输出 laion_linear.json { w, b }
import fs from 'node:fs'
const L = JSON.parse(fs.readFileSync('laion.json', 'utf8'))
const layers = ['layers.0', 'layers.2', 'layers.4', 'layers.6', 'layers.7']
const fwd = (x) => {
  let v = x
  for (const l of layers) {
    const W = L[l + '.weight'], b = L[l + '.bias'].data, [r, c] = W.shape
    v = Array.from({ length: r }, (_, i) => { let s = b[i]; for (let j = 0; j < c; j++) s += W.data[i * c + j] * v[j]; return s })
  }
  return v[0]
}
const b = fwd(new Array(768).fill(0))
const w = Array.from({ length: 768 }, (_, i) => { const e = new Array(768).fill(0); e[i] = 1; return fwd(e) - b })
fs.writeFileSync('laion_linear.json', JSON.stringify({ w, b }))
console.log('ok')
