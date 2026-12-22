import assert from 'node:assert/strict';
const base='http://127.0.0.1:49664',sleep=ms=>new Promise(r=>setTimeout(r,ms));
let ready=false;for(let i=0;i<80;i++){try{await fetch(base+'/api/auth/app-session');ready=true;break}catch{await sleep(250)}}assert.ok(ready,'app not ready');
async function login(password){return fetch(base+'/api/auth/app-login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'fixture',password})})}
assert.equal((await login('wrong')).status,401);let r=await login('fixture-password');assert.equal(r.status,200);const j=await r.json();assert.ok(j.data.token);r=await fetch(base+'/api/auth/app-session',{headers:{authorization:'Bearer '+j.data.token}});assert.equal(r.status,200);assert.equal((await r.json()).data.user.id,'11111111-1111-4111-8111-111111111111');console.log('PASS synthetic login, incorrect password and session');
