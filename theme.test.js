const fs=require('fs'),vm=require('vm'),assert=require('assert');
const store={'srrc-session':JSON.stringify({user:{email:'A@x.y'},expiresAt:Date.now()+1e6})};
const makeLogo=()=>({src:'',getAttribute(){return this.src},setAttribute(k,v){this.src=v}});
const logo=makeLogo(), menuLogo=makeLogo();
const attrs={}, el=()=>({style:{},setAttribute(){}});
const ctx={window:{addEventListener(){}},localStorage:{getItem:k=>store[k]||null,setItem:(k,v)=>store[k]=v},
 document:{documentElement:{setAttribute:(k,v)=>attrs[k]=v,removeAttribute:k=>delete attrs[k]},createElement:el,
 head:{appendChild(){}},body:{appendChild(){}},getElementById:()=>null,
 querySelector:s=>s==='img.mark'?logo:menuLogo,addEventListener(){}},setTimeout,clearTimeout};
vm.runInNewContext(fs.readFileSync('theme.js','utf8'),ctx);
const T=ctx.window.SRRCTheme;
assert(!attrs['data-theme']); T.next(); assert.strictEqual(attrs['data-theme'],'cyber-bloom');
assert.strictEqual(logo.src,'pubglogo-cyberbloom.png');
assert.strictEqual(menuLogo.src,'pubglogo-cyberbloom.png');
logo.onerror(); menuLogo.onerror();
assert.strictEqual(logo.src,'Logos/pubglogo-cyberbloom.png');
assert.strictEqual(menuLogo.src,'Logos/pubglogo-cyberbloom.png');
assert.strictEqual(store['srrc-theme:a@x.y'],'Cyber Bloom');
for(let i=0;i<8;i++)T.next(); assert(!attrs['data-theme']);
T.next(); delete store['srrc-session']; T.apply(); assert(!attrs['data-theme']);
for(const f of fs.readdirSync('.').filter(f=>f.endsWith('.html')))
 for(const m of fs.readFileSync(f,'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)) new vm.Script(m[1],{filename:f});
console.log('All theme tests passed');
process.exit(0);
