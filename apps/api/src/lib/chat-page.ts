/** The two things a visitor's browser loads: a small script for the company's site, and the chat window in a frame. */
import { esc } from './html.js';

type Row = Record<string, unknown>;
// "<" could end the script element that the text is written into.
const js = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');

export function widgetScript(w: Row, url: string): string {
  return `(function(){
if(window.__veskaChat)return;window.__veskaChat=1;
var color=${js(w['color'])},title=${js(w['title'])},url=${js(url)};
var b=document.createElement('button'),f=document.createElement('iframe'),open=false,loaded=false;
b.type='button';b.setAttribute('aria-label',title);b.setAttribute('aria-expanded','false');
b.style.cssText='all:initial;box-sizing:border-box;position:fixed;right:20px;bottom:20px;width:56px;height:56px;border-radius:28px;cursor:pointer;z-index:2147483000;box-shadow:0 4px 16px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center;background:'+color;
b.innerHTML='<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5z"/></svg>';
f.title=title;f.style.cssText='position:fixed;border:0;z-index:2147483001;display:none;background:#fff;box-shadow:0 8px 40px rgba(0,0,0,.25);color-scheme:light';
function place(){var s=window.innerWidth<520;f.style.width=s?'100%':'380px';f.style.height=s?'100%':Math.min(600,window.innerHeight-110)+'px';f.style.right=s?'0':'20px';f.style.bottom=s?'0':'88px';f.style.borderRadius=s?'0':'14px';}
function show(v){open=v;if(v&&!loaded){f.src=url+'?page='+encodeURIComponent(location.origin+location.pathname);loaded=true;}place();f.style.display=v?'block':'none';b.setAttribute('aria-expanded',String(v));if(!v)b.focus();}
b.onclick=function(){show(!open);};window.addEventListener('resize',place);
window.addEventListener('message',function(e){if(e.source===f.contentWindow&&e.data==='veska-chat-close')show(false);});
function add(){document.body.appendChild(b);document.body.appendChild(f);}
if(document.body)add();else document.addEventListener('DOMContentLoaded',add);
})();`;
}

export function chatPage(w: Row): string {
  const key = `veska_chat_${String(w['publicKey'])}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(w['title'])}</title>
<style>*{box-sizing:border-box}html,body{height:100%;margin:0}body{display:flex;flex-direction:column;font:15px/1.45 system-ui,sans-serif;color:#111827;background:#fff}
header{background:${esc(w['color'])};color:#fff;padding:14px 16px;display:flex;align-items:center;gap:8px}header h1{font-size:16px;margin:0;flex:1}header button{all:unset;cursor:pointer;padding:4px 8px;font-size:20px;line-height:1}header button:focus-visible{outline:2px solid #fff}
#log{flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:8px}.m{max-width:85%;padding:9px 12px;border-radius:14px;white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f4f6;align-self:flex-start}.m.visitor{align-self:flex-end;background:${esc(w['color'])};color:#fff}.m a{color:inherit}.who{font-size:12px;color:#6b7280;margin-bottom:-4px}
#note{padding:0 16px;font-size:13px;color:#6b7280;min-height:20px}form{display:flex;gap:8px;padding:12px;border-top:1px solid #e5e7eb}textarea{flex:1;resize:none;font:inherit;padding:9px 11px;border:1px solid #d1d5db;border-radius:10px;height:42px;max-height:110px}form button{font:inherit;border:0;border-radius:10px;padding:0 16px;background:${esc(w['color'])};color:#fff;cursor:pointer}form button:disabled{opacity:.5}
footer{padding:0 12px 10px;font-size:12px;color:#6b7280;display:flex;justify-content:space-between;gap:8px}footer button{all:unset;cursor:pointer;text-decoration:underline}footer button:focus-visible{outline:2px solid #6b7280}</style></head>
<body><header><h1>${esc(w['title'])}</h1><button type="button" id="close" aria-label="Close chat">&times;</button></header>
<div id="log" role="log" aria-live="polite"></div><div id="note" role="status"></div>
<form id="f"><textarea id="t" aria-label="Message" placeholder="Write a message" maxlength="2000" required></textarea><button id="s">Send</button></form>
<footer><span>${w['ai'] ? 'Answers are written by AI and can be wrong.' : ''}</span><button type="button" id="person">Talk to a person</button></footer>
<script>(function(){
var base=location.pathname.replace(/\\/$/,''),KEY=${js(key)},token=null,last=0,status='ai',busy=false,timer;
var $=function(i){return document.getElementById(i)},log=$('log'),note=$('note'),t=$('t');
try{token=localStorage.getItem(KEY)}catch(e){}
function show(m){if(m.id&&m.id<=last)return;if(m.id)last=m.id;var d=document.createElement('div');d.className='m '+m.from;
 if(m.from==='team'){var w=document.createElement('div');w.className='who';w.textContent='Team';log.appendChild(w)}
 m.text.split(/(https?:\\/\\/[^\\s<>"')\\]]+)/).forEach(function(p,i){if(i%2){var a=document.createElement('a');a.href=p;a.target='_blank';a.rel='noopener noreferrer';a.textContent=p;d.appendChild(a)}else d.appendChild(document.createTextNode(p))});
 log.appendChild(d);log.scrollTop=log.scrollHeight}
function state(s){status=s||status;$('person').style.display=status==='ai'?'':'none';if(!busy)note.textContent=status==='waiting'?'We told the team that you are here.':''}
function call(path,body){return fetch(base+path,{method:body?'POST':'GET',headers:Object.assign({'Content-Type':'application/json'},token?{'X-Chat-Token':token}:{}),body:body?JSON.stringify(body):undefined}).then(function(r){return r.json().catch(function(){return{}}).then(function(d){if(!r.ok){var e=new Error(d.error||'Something went wrong. Please try again.');e.status=r.status;throw e}return d})})}
function take(d){if(d.token){token=d.token;try{localStorage.setItem(KEY,token)}catch(e){}}(d.messages||[]).forEach(show);state(d.status)}
function poll(){clearTimeout(timer);if(!token)return;var wait=document.hidden?20000:(status==='ai'?10000:4000);timer=setTimeout(function(){if(busy)return poll();call('/messages?after='+last).then(take,function(e){if(e.status===404)token=null}).then(poll)},wait)}
function send(path,body){busy=true;$('s').disabled=true;note.textContent='...';return call(path,body).then(function(d){busy=false;take(d)},function(e){busy=false;note.textContent=e.message;throw e}).finally(function(){$('s').disabled=false;poll()})}
show({from:'ai',text:${js(w['greeting'])}});
$('f').onsubmit=function(e){e.preventDefault();var v=t.value.trim();if(!v||busy)return;t.value='';
 send('/messages',{text:v,after:last,page:new URLSearchParams(location.search).get('page')||''}).catch(function(){t.value=v}).then(function(){t.focus()})};
t.onkeydown=function(e){if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('f').requestSubmit()}};
$('person').onclick=function(){if(!busy)send('/person',{after:last,page:new URLSearchParams(location.search).get('page')||''}).catch(function(){})};
$('close').onclick=function(){parent.postMessage('veska-chat-close','*')};
document.addEventListener('keydown',function(e){if(e.key==='Escape')parent.postMessage('veska-chat-close','*')});
if(token)call('/messages?after=0').then(take,function(e){if(e.status===404){token=null;try{localStorage.removeItem(KEY)}catch(x){}}}).then(poll);
})();</script></body></html>`;
}
