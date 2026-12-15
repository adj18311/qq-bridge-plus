// Read only the dedicated bridge model-catalog endpoint; never export arbitrary
// DSH settings, credential namespaces, or presets to a temporary directory.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
function json(p){ return JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'')); }
function id(s) { return typeof s==='string' && /^[\w.:-]{1,200}$/.test(s) ? s : null; }
function project(data) {
  if(data?.ok!==true || data?.degraded!==false || !Array.isArray(data.providers)) throw new Error('Model catalog unavailable or degraded.');
  return data.providers.map(p=>({
    provider:id(p?.id),
    models:(Array.isArray(p?.models)?p.models:[]).map(m=>({
      model:id(m?.id),
      efforts:(Array.isArray(m?.reasoning?.efforts)?m.reasoning.efforts:[]).map(e=>id(e?.id)).filter(Boolean)
    })).filter(m=>m.model)
  })).filter(p=>p.provider && p.models.length);
}
async function main(args) {
  if(args.length===1 && ['--help','-h'].includes(args[0])) { console.log('Usage: node scripts/probe-models.mjs [--input <synthetic-catalog.json>]'); return; }
  let data;
  if(args.length===2 && args[0]==='--input') data=json(path.resolve(args[1]));
  else if(!args.length){
    const cfg=json(process.env.QQ_BRIDGE_CONFIG_FILE || path.join(root,'config.json'));
    const state=process.env.QQ_BRIDGE_STATE_DIR || path.join(root,'state');
    const port=Number(cfg.consolePort??3100);
    if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid console port.');
    const valid=t=>/^[A-Za-z0-9_-]{16,128}$/.test(t);
    let token=String(cfg.consoleToken??'').trim();
    if(!valid(token)){
      const t=path.join(state,'console-token');
      if(!fs.existsSync(t))throw new Error('No console token for the model catalog.');
      token=fs.readFileSync(t,'utf8').trim();
    }
    if(!valid(token))throw new Error('No valid console token.');
    const res=await fetch('http://127.0.0.1:'+port+'/api/dsh/models',{headers:{'x-console-token':token},redirect:'error',signal:AbortSignal.timeout(6500)});
    if(!res.ok)throw new Error('Local model catalog returned HTTP '+res.status);
    data=await res.json();
  } else throw new Error('Invalid arguments; use --help.');
  const providers=project(data);
  if(!providers.length)throw new Error('Model catalog contains no usable entries.');
  console.log(JSON.stringify({providers},null,2));
}
try { await main(process.argv.slice(2)); }
catch(e){console.error('Model catalog probe: '+e.message);process.exitCode=1;}
