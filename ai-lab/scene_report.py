from PIL import Image,ImageDraw,ImageFont
from pathlib import Path
import os
os.chdir('experiment02')
font=ImageFont.truetype('/System/Library/Fonts/Helvetica.ttc',27)
sheet=Image.new('RGB',(1744,1310),'#141518')
d=ImageDraw.Draw(sheet)
for i,n in enumerate([8134,7198,7799]):
 for j,(end,label) in enumerate([('-boxes.jpg',f'CRX_{n}    /    SAM prompts'),('-bi.png','BiRefNet Lite   /   Auto'),('-sam.png','SAM 2.1 Tiny   /   Box')]):
    x=16+j*576;y=i*432+10
    im=Image.open(str(n)+end)
    if n==7799:im=im.crop((0,406,1024,1089))
    im=im.resize((560,373),Image.Resampling.LANCZOS)
    sheet.paste(im,(x,y+44))
    d.text((x,y+3),label,fill='white',font=font)
sheet.save('results.png')
sheet.resize((960,721)).save('small.png')
import base64,json
def filedata(p):
    suffix='jpeg' if p.suffix=='.jpg' else 'png'
    return 'data:image/'+suffix+';base64,'+base64.b64encode(p.read_bytes()).decode()
data={p.stem:filedata(p) for p in Path('.').glob('*') if p.stem[:4] in ['8134','7198','7799'] and 'person' not in p.stem}
assert len(data)==12
page="""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Snapflare · 主体识别 02</title>
<style>
body{background:#121315;color:#fafafa;font:16px system-ui;margin:0 auto;padding:3vw;max-width:1800px}
header,nav{display:flex;align-items:center;gap:12px;flex-wrap:wrap}header{justify-content:space-between}
small,p{color:#bdc3ca}button{border:1px solid #666;border-radius:20px;padding:8px 17px;background:#1f2125;color:white;cursor:pointer}button[aria-pressed=true]{background:white;color:black}
section{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}article{border-top:1px solid #444;margin-top:24px}
@media(max-width:720px){section{grid-template-columns:1fr}}
img{display:block;width:100%;margin-top:8px}.wrap{position:relative}.paint{position:absolute;inset:0;mask-size:100% 100%;mask-mode:luminance;background:#00ffe5;opacity:.62}
.mono .paint,.mask .base,.mask .paint{display:none}.mask .mono{display:block}.mono{display:none}
</style>
<small>SNAPFLARE　 /　 AI LAB　　 02</small>
<header><h1>同一场景，两种选区</h1><nav><button aria-pressed="true" id="overlay">青色叠加</button><button id="mask">黑白蒙版</button></nav></header>
<p>左图彩框只用于 SAM 2。每人一框，产品单独一框。BiRefNet 使用无框原图。点击任意图可查看大图。</p>
<main></main><dialog style="padding:0;background:#111;border:none;max-width:96vw"><div></div></dialog>
<script>
const assets=ASSETS;
const main=document.querySelector('main'),dlg=document.querySelector('dialog');
for(const [id,title,note] of [['8134','双人合影','对比双手、奖牌和左侧人物的裤腿。'],['7198','四人遮挡','看左侧浅色外套，以及中间的胸牌、手机和手臂。'],['7799','产品展示','看下方组件和细长支架。']]){
 const row=document.createElement('article');
 row.innerHTML='<h2>'+title+'　<small>CRX_'+id+'</small></h2><p>'+note+'</p><section></section>';
 for (const [k,label] of [['boxes','SAM 2 提示框'],['bi','BiRefNet Lite · 自动'],['sam','SAM 2.1 Tiny · 框选']]){
 const col=document.createElement('div');col.textContent=label;
 const box=document.createElement('div');box.className='wrap';
 const img=new Image();img.src=assets[k==='boxes'?id+'-boxes':id];box.append(img);
 if(k!=='boxes'){
 img.className='base';const m=new Image();m.src=assets[id+'-'+k];m.className='mono';box.append(m);
 const paint=document.createElement('div');paint.className='paint';paint.style.maskImage='url("'+m.src+'")';box.append(paint)
 }
 box.onclick=()=>{const copy=box.cloneNode(true);copy.style.width=id==='7799'?'min(60vh,90vw)':'min(135vh,92vw)';dlg.className=main.className;dlg.replaceChildren(copy);dlg.showModal()};
 col.append(box);row.querySelector('section').append(col)
 }
 main.append(row)
}
dlg.onclick=()=>dlg.close();
for(const btn of document.querySelectorAll('button'))btn.onclick=()=>{main.className=btn.id;for(const b of document.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===btn))};
</script></html>"""
Path('Report.html').write_text(page.replace('ASSETS',json.dumps(data)))
