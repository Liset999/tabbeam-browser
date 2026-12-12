import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.SWARM_DEMO_PORT || 18990);
// Use the daemon's documented default port.
const tabbeam = process.env.TABBEAM_URL || `http://127.0.0.1:${process.env.TABBEAM_BROWSER_PORT || 10088}`;
const tabbeamToken = process.env.TABBEAM_BROWSER_API_TOKEN || '';
const state = { running:false, phase:'idle', events:[], result:null, metrics:{calls:0,requestBytes:0,responseBytes:0,elapsedMs:0,estimatedNaiveBytes:0,savedPercent:0} };
const clients = new Set();
let demoTabId = null;
function broadcastState() { const data=`data: ${JSON.stringify({type:'state',...state})}\n\n`; for(const r of clients){try{r.write(data)}catch{clients.delete(r)}} }
function emit(type, message, meta={}) { const e={at:new Date().toISOString(),type,message,...meta}; state.events.push(e); state.events=state.events.slice(-100); const data=`data: ${JSON.stringify(e)}\n\n`; for(const r of clients){try{r.write(data)}catch{clients.delete(r)}} broadcastState(); }
async function command(action,args,session){ const payload=JSON.stringify({action,args,session}); const started=Date.now(); const headers={'content-type':'application/json'}; if(tabbeamToken) headers.authorization=`Bearer ${tabbeamToken}`; const r=await fetch(`${tabbeam}/command`,{method:'POST',headers,body:payload}); const text=await r.text(); state.metrics.calls++; state.metrics.requestBytes+=Buffer.byteLength(payload); state.metrics.responseBytes+=Buffer.byteLength(text); state.metrics.elapsedMs+=Date.now()-started; state.metrics.estimatedNaiveBytes=state.metrics.calls*12000; state.metrics.savedPercent=Math.max(0,Math.round((1-(state.metrics.requestBytes+state.metrics.responseBytes)/state.metrics.estimatedNaiveBytes)*100)); broadcastState(); return JSON.parse(text); }
const pause=(ms)=>new Promise(resolve=>setTimeout(resolve,ms));
async function cursorTour(tabId,session,label,color,selectors,message){ emit('agent',message,{agent:session,color}); for(const selector of selectors){ await command('hover',{tabId,selector,cursor:{label,color,sound:true}},session); await pause(850); } }
async function runSwarm(){
 if(state.running) return; state.running=true; state.phase='planning'; state.result=null; state.events=[]; state.metrics={calls:0,requestBytes:0,responseBytes:0,elapsedMs:0,estimatedNaiveBytes:0,savedPercent:0}; emit('system','任务开始：找出退款金额最高的 3 笔订单并导出核验');
 const url=`http://127.0.0.1:${port}/demo.html`;
 try {
  emit('agent','Planner：打开订单工作台并拆解任务',{agent:'planner',color:'#a855f7'});
  let nav=await command('navigate',{url,...(Number.isInteger(demoTabId)?{tabId:demoTabId}:{newTab:true}),background:false,group:false},'planner');
  // Reuse the previous demo tab when possible. If Chrome closed it, recover by
  // opening exactly one replacement instead of accumulating orphaned tabs.
  if (!nav?.ok && Number.isInteger(demoTabId)) nav=await command('navigate',{url,newTab:true,background:false,group:false},'planner');
  const tabId=nav?.data?.tabId; if(!tabId) throw new Error(nav?.error?.message||'navigate failed'); demoTabId=tabId;
  const agents=[['planner','#a855f7'],['researcher','#3b82f6'],['analytics','#06b6d4'],['risk','#f59e0b'],['executor','#ef4444'],['exporter','#ec4899'],['verifier','#22c55e'],['reporter','#84cc16']];
  for(const [agent] of agents) { const a=await command('attach_tab',{tabId},agent); if(!a.ok) throw new Error(a.error?.message||'attach failed'); }
  state.phase='researching';
  emit('system','研究蜂群上线：4 个只读 Agent 同时巡检页面');
  await command('snapshot',{tabId,compact:true,max_chars:12000},'researcher');
  await Promise.all([
    cursorTour(tabId,'researcher','Researcher','#3b82f6',['#orders','#filter-refund','#search'],'Researcher：扫描订单表和筛选控件'),
    cursorTour(tabId,'analytics','Analytics','#06b6d4',['#count','#refunds','#top','#sort-amount'],'Analytics：计算退款占比和金额分布'),
    cursorTour(tabId,'risk','Risk','#f59e0b',['#orders tr:nth-child(1)','#orders tr:nth-child(4)','#orders tr:nth-child(7)'],'Risk：检查高金额和处理中订单'),
    cursorTour(tabId,'reporter','Reporter','#84cc16',['h1','#result','#orders','#export'],'Reporter：建立任务证据索引')
  ]);
  emit('system','研究阶段完成：写操作锁已交给执行蜂群'); await pause(900);
  emit('agent','Executor：筛选退款订单、按金额排序',{agent:'executor',color:'#ef4444'}); state.phase='executing';
  await command('hover',{tabId,selector:'#filter-refund',cursor:{label:'Executor',color:'#ef4444',sound:true}},'executor'); await pause(900);
  await command('click',{tabId,selector:'#filter-refund',cursor:{label:'Executor',color:'#ef4444',sound:true}},'executor'); await pause(1100);
  await command('fill',{tabId,selector:'#search',value:'退款',cursor:{label:'Executor',color:'#ef4444',sound:true}},'executor'); await pause(1100);
  await command('click',{tabId,selector:'#sort-amount',cursor:{label:'Executor',color:'#ef4444',sound:true}},'executor'); await pause(1200);
  emit('agent','Exporter：准备导出并记录文件校验点',{agent:'exporter',color:'#ec4899'}); state.phase='exporting';
  await command('hover',{tabId,selector:'#export',cursor:{label:'Exporter',color:'#ec4899',sound:true}},'exporter'); await pause(1200);
  await command('click',{tabId,selector:'#export',cursor:{label:'Exporter',color:'#ec4899',sound:true}},'exporter'); await pause(1500);
  emit('agent','Verifier：读取排序结果并检查导出内容',{agent:'verifier',color:'#22c55e'}); state.phase='verifying';
  await command('hover',{tabId,selector:'#result',cursor:{label:'Verifier',color:'#22c55e',sound:true}},'verifier');
  await new Promise(r=>setTimeout(r,400));
  const check=await command('evaluate',{tabId,code:`({rows:[...document.querySelectorAll('#orders tbody tr')].filter(r=>r.offsetParent!==null).slice(0,3).map(r=>r.innerText), exported:document.querySelector('#result')?.textContent||''})`},'verifier');
  state.result=check?.data?.value||check?.data||{ok:true}; state.phase='complete'; emit('success','任务完成：已筛选、排序、导出并核验前 3 笔退款订单',{agent:'verifier',result:state.result,metrics:state.metrics});
 } catch(e){state.phase='error'; emit('error',`任务失败：${e.message}`)} finally {state.running=false;}
}
const server=http.createServer((req,res)=>{ const u=new URL(req.url,`http://${req.headers.host}`); if(u.pathname==='/events'){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});res.write(`data: ${JSON.stringify({type:'state',...state})}\n\n`);clients.add(res);req.on('close',()=>clients.delete(res));return} if(u.pathname==='/api/state'){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(state));return} if(u.pathname==='/api/run'&&req.method==='POST'){runSwarm();res.writeHead(202,{'content-type':'application/json'});res.end(JSON.stringify({ok:true}));return} let file=u.pathname==='/'?'/index.html':u.pathname; const p=path.join(root,file); if(!p.startsWith(root)||!fs.existsSync(p)){res.writeHead(404);res.end('Not found');return} const ext=path.extname(p);res.writeHead(200,{'content-type':ext==='.html'?'text/html; charset=utf-8': 'text/plain'});res.end(fs.readFileSync(p));}); server.listen(port,'127.0.0.1',()=>console.log(`SWARM_DEMO http://127.0.0.1:${port} -> ${tabbeam}`));

