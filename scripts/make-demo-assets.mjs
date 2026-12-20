import { chromium } from 'playwright-core'
import { resolve } from 'node:path'

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' })
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })

const shell = (inner) => `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{margin:0;width:1280px;height:800px;overflow:hidden}
body{font-family:"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;color:#2a241d;background:#f4eee3}
.board{position:relative;width:1280px;height:800px;padding:56px 62px;background:
radial-gradient(ellipse 60% 50% at 80% 0%, rgba(244,207,158,.35), transparent 60%),
repeating-linear-gradient(0deg, rgba(90,70,40,.035) 0 1px, transparent 1px 38px),
repeating-linear-gradient(90deg, rgba(90,70,40,.025) 0 1px, transparent 1px 38px),#f5f0e6}
.head{display:flex;align-items:flex-start;justify-content:space-between}
.eyebrow{font-size:14px;letter-spacing:.2em;color:#8b7a63;font-weight:700}
h1{margin:8px 0 0;font-family:"Songti SC","STSong",serif;font-size:64px;line-height:1.05;letter-spacing:-.02em}
.chip{font-size:14px;color:#8f3f28;background:#f1d9ce;border:1px solid #ddb4a2;border-radius:999px;padding:8px 14px;font-weight:700}
.grid{display:grid;grid-template-columns:1.45fr .8fr;gap:34px;margin-top:34px}
.art{border-radius:28px;border:1px solid #ddd0bd;background:#fffdf8;box-shadow:0 18px 45px rgba(65,45,20,.13);overflow:hidden}
.footer{position:absolute;left:62px;bottom:28px;font-size:14px;color:#9c8d78}
.tape{position:absolute;width:140px;height:34px;background:#d9bf8c;opacity:.55;transform:rotate(-5deg);top:18px;right:70px;box-shadow:0 2px 4px rgba(0,0,0,.08)}
</style></head><body><div class="board"><div class="tape"></div>${inner}<div class="footer">图说 · 设计方向参考 · 不是最终施工图</div></div></body></html>`

const entrance = shell(`
<div class="head"><div><div class="eyebrow">TUSHUO / REFERENCE 01</div><h1>入口 · 暖木色门头</h1></div><div class="chip">参考方向</div></div>
<div class="grid">
  <div class="art" style="height:490px;position:relative;background:linear-gradient(#e6e1d4 0 58%,#c9c3b6 58% 100%)">
    <div style="position:absolute;left:0;top:0;width:100%;height:160px;background:linear-gradient(#d4dde5,#eef0ea)"></div>
    <div style="position:absolute;left:60px;top:126px;width:574px;height:308px;background:#d5ad7c;border:8px solid #8f633b;border-bottom:0;box-shadow:0 20px 35px rgba(50,35,20,.18)">
      <div style="position:absolute;left:0;top:0;width:100%;height:48px;background:#8f633b"></div>
      <div style="position:absolute;left:23px;top:48px;width:188px;height:252px;background:#f5efe2;border:7px solid #6f4b2f"></div>
      <div style="position:absolute;left:238px;top:48px;width:142px;height:252px;background:#4d3525;border:7px solid #6f4b2f"><span style="position:absolute;right:18px;top:118px;width:7px;height:31px;background:#dcb564;border-radius:4px"></span></div>
      <div style="position:absolute;left:404px;top:48px;width:148px;height:252px;background:#e7dfcb;border:7px solid #6f4b2f"></div>
      <div style="position:absolute;left:25px;top:78px;width:184px;height:24px;background:#dbcfb6"></div>
      <div style="position:absolute;left:406px;top:78px;width:144px;height:24px;background:#dbcfb6"></div>
      <div style="position:absolute;left:50px;top:126px;width:130px;height:11px;background:#b7a285"></div>
      <div style="position:absolute;left:436px;top:126px;width:88px;height:11px;background:#b7a285"></div>
      <div style="position:absolute;left:-28px;top:301px;width:630px;height:29px;background:#3e342b"></div>
    </div>
    <div style="position:absolute;left:95px;top:120px;width:550px;height:56px;background:repeating-linear-gradient(90deg,#f6e9d3 0 28px,#e7d0ac 28px 56px);border-radius:18px 18px 8px 8px;box-shadow:0 8px 16px rgba(42,28,14,.18);border:2px solid #cbb38b"></div>
    <div style="position:absolute;left:86px;top:395px;width:98px;height:56px;background:#d48863;border-radius:50% 50% 4px 4px"></div>
    <div style="position:absolute;left:118px;top:354px;width:32px;height:90px;background:linear-gradient(90deg,#4e6b50,#6c8563);border-radius:55% 55% 30% 30%;transform:rotate(-11deg)"></div>
    <div style="position:absolute;left:598px;top:381px;width:73px;height:67px;background:#d48863;border-radius:50% 50% 4px 4px"></div>
    <div style="position:absolute;left:626px;top:345px;width:29px;height:78px;background:linear-gradient(90deg,#46634a,#718c6e);border-radius:55% 55% 30% 30%;transform:rotate(9deg)"></div>
    <div style="position:absolute;right:35px;bottom:21px;color:#6c6559;font-size:14px;letter-spacing:.04em">木格栅 · 奶油色雨棚 · 3000K 暖光</div>
  </div>
  <div style="display:flex;flex-direction:column;gap:16px">
    <div style="background:#fffdf8;border:1px solid #dfd3c0;border-radius:22px;padding:24px 22px;box-shadow:0 10px 22px rgba(60,40,20,.07)">
      <div style="font-size:13px;color:#8e7d66;font-weight:700;letter-spacing:.12em">主色 / MATERIAL</div>
      <div style="display:flex;gap:9px;margin:15px 0 18px"><span style="width:53px;height:53px;border-radius:50%;background:#c99764"></span><span style="width:53px;height:53px;border-radius:50%;background:#f1e3c8"></span><span style="width:53px;height:53px;border-radius:50%;background:#6c8563"></span><span style="width:53px;height:53px;border-radius:50%;background:#3e342b"></span></div>
      <div style="font-size:24px;font-family:'Songti SC','STSong',serif;font-weight:700;line-height:1.4">木格栅 + 奶油色雨棚</div>
      <p style="font-size:16px;line-height:1.8;color:#665a4b;margin:10px 0 0">门头要暖一点、轻一点。不要亮面金属，不要大红底。</p>
    </div>
    <div style="background:#f6e6cf;border:1px solid #e1cba6;border-radius:22px;padding:22px 22px;transform:rotate(1.2deg);box-shadow:0 12px 24px rgba(70,45,15,.1)">
      <div style="font-size:13px;color:#8b6b3f;font-weight:700;letter-spacing:.1em">给设计方的便签</div>
      <div style="font-family:'Songti SC','STSong',serif;font-size:27px;line-height:1.45;margin-top:9px;color:#5e451d">“这块要让人一看就想进来坐坐。”</div>
      <div style="font-size:15px;color:#8b6b3f;margin-top:14px">— 两盆绿植放在入口两侧</div>
    </div>
  </div>
</div>`)

await page.setContent(entrance, { waitUntil: 'load' })
await page.screenshot({ path: resolve('demo/entrance-moodboard.png') })

const counter = shell(`
<div class="head"><div><div class="eyebrow">TUSHUO / REFERENCE 02</div><h1>吧台 · 水磨石台面</h1></div><div class="chip" style="color:#2f4d38;background:#dfeadc;border-color:#b8ceb7">材质参考</div></div>
<div class="grid">
  <div class="art" style="height:490px;padding:32px;background:linear-gradient(160deg,#ece5d8,#dcd3c4)">
    <div style="position:relative;height:100%;border-radius:18px;overflow:hidden;background:#f3eee4;border:1px solid #cdbfab">
      <div style="position:absolute;left:7%;top:16%;width:86%;height:53%;background:#f1eadc;border:1px solid #cbbda7;box-shadow:0 24px 32px rgba(50,35,20,.17);border-radius:4px">
        <div style="position:absolute;left:0;top:0;right:0;height:34px;background:#f8f4e9;border-bottom:3px solid #b9944e"></div>
        <div style="position:absolute;left:0;right:0;bottom:0;height:160px;background:
          radial-gradient(circle at 10% 20%, #8b9c7d 0 4px, transparent 5px),radial-gradient(circle at 30% 65%, #b47c59 0 5px, transparent 6px),radial-gradient(circle at 55% 28%, #d9c799 0 4px, transparent 5px),radial-gradient(circle at 78% 60%, #7c8b7b 0 3px, transparent 4px),radial-gradient(circle at 92% 28%, #c49b6d 0 5px, transparent 6px),radial-gradient(circle at 16% 84%, #bd8b65 0 4px, transparent 5px),radial-gradient(circle at 67% 84%, #7a8b76 0 5px, transparent 6px),#eae0cf"></div>
        <div style="position:absolute;left:40px;top:72px;width:80px;height:145px;background:#d6c8b4;border-radius:3px;box-shadow:0 5px 9px rgba(0,0,0,.12);transform:rotate(-3deg)"></div>
        <div style="position:absolute;left:138px;top:49px;width:57px;height:60px;background:#6f8a69;border-radius:50% 50% 42% 42%"></div>
        <div style="position:absolute;right:76px;top:80px;width:64px;height:112px;background:#d7c6ad;border-radius:3px;transform:rotate(4deg);box-shadow:0 5px 9px rgba(0,0,0,.12)"></div>
      </div>
      <div style="position:absolute;left:7%;bottom:9%;font-size:15px;color:#6e6252">米白水磨石 · 黄铜收边 · 台下留插座</div>
    </div>
  </div>
  <div style="display:flex;flex-direction:column;gap:16px">
    <div style="background:#fffdf8;border:1px solid #dfd3c0;border-radius:22px;padding:24px 22px;box-shadow:0 10px 22px rgba(60,40,20,.07)">
      <div style="font-size:13px;color:#8e7d66;font-weight:700;letter-spacing:.12em">质感 / PALETTE</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:9px;margin:15px 0 18px">
        <span style="height:62px;border-radius:10px;background:#e8dfcf"></span><span style="height:62px;border-radius:10px;background:#b99550"></span><span style="height:62px;border-radius:10px;background:#6f876a"></span><span style="height:62px;border-radius:10px;background:repeating-radial-gradient(circle at 13px 17px,#e7ddcb 0 2px,#d9cdb9 3px 6px,#e5dac8 7px 11px,#c6b69e 12px 18px)"></span>
      </div>
      <div style="font-size:24px;font-family:'Songti SC','STSong',serif;font-weight:700;line-height:1.4">水磨石要粗一点、暖一点</div>
      <p style="font-size:16px;line-height:1.8;color:#665a4b;margin:10px 0 0">颗粒不用太密，米白底，带一点棕绿石子。边缘用黄铜，不要冷灰不锈钢。</p>
    </div>
    <div style="background:#e6ecdf;border:1px solid #c7d4bf;border-radius:22px;padding:22px 22px;transform:rotate(-1.1deg);box-shadow:0 12px 24px rgba(40,60,35,.09)">
      <div style="font-size:13px;color:#57704d;font-weight:700;letter-spacing:.1em">尺寸备忘</div>
      <div style="font-size:27px;font-family:'Songti SC','STSong',serif;line-height:1.4;margin-top:7px;color:#354c31">台面高 1050mm<br>收边 20mm</div>
    </div>
  </div>
</div>`)
await page.setContent(counter, { waitUntil: 'load' })
await page.screenshot({ path: resolve('demo/counter-moodboard.png') })
await browser.close()
