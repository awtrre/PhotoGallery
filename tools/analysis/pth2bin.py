import sys, zipfile, pickle, array, json, collections
src, out = sys.argv[1], sys.argv[2]
z = zipfile.ZipFile(src)
names = z.namelist()
pkl = [n for n in names if n.endswith('data.pkl')][0]
root = pkl[:-len('data.pkl')]
class Storage:
    def __init__(self, dtype, key): self.dtype, self.key = dtype, key
def rebuild(storage, offset, size, stride, *a):
    return ('T', storage, offset, tuple(size), tuple(stride))
ALLOWED = {('collections','OrderedDict'): collections.OrderedDict,
           ('torch._utils','_rebuild_tensor_v2'): rebuild,
           ('torch','FloatStorage'): 'float32'}
class U(pickle.Unpickler):
    def find_class(self, mod, name):
        if (mod, name) in ALLOWED: return ALLOWED[(mod, name)]
        raise pickle.UnpicklingError(f'blocked {mod}.{name}')
    def persistent_load(self, pid):
        _, dtype, key, loc, n = pid
        return Storage(dtype, key)
sd = U(z.open(pkl)).load()
res = {}
for k, (t, st, off, size, stride) in sd.items():
    a = array.array('f'); a.frombytes(z.read(f'{root}data/{st.key}'))
    n = 1
    for s in size: n *= s
    res[k] = {'shape': size, 'data': a[off:off+n].tolist(), 'stride': stride}
    print(k, size, stride)
json.dump(res, open(out, 'w'))
