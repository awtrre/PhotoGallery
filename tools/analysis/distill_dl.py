import json,urllib.parse,subprocess,concurrent.futures as cf,os
# 缩略图从哪里下:THUMB_BASE=https://你的站点/media(开了口令时再加 THUMB_COOKIE='__Host-pg_session=...'),或者 R2 公开域名
BASE=os.environ['THUMB_BASE'].rstrip('/')
COOKIE=os.environ.get('THUMB_COOKIE')
rows=json.load(open('all.json'))[0]['results']
os.makedirs('tall',exist_ok=True)
def get(a):
    i,r=a
    fn=f"tall/{i:05d}.webp"
    if not os.path.exists(fn):
        key='Photos/_app/thumb/'+r['id']+'.webp'
        url=BASE+'/'+'/'.join(urllib.parse.quote(p) for p in key.split('/'))
        subprocess.run(['curl','-sf','--retry','2','-o',fn,url]+(['-H','Cookie: '+COOKIE] if COOKIE else []))
    return {'file':fn,'id':r['id'],'cat':r['category']} if os.path.exists(fn) else None
with cf.ThreadPoolExecutor(12) as ex: out=[o for o in ex.map(get,enumerate(rows)) if o]
json.dump(out,open('index_all.json','w'),ensure_ascii=False); print('thumbs',len(out))
