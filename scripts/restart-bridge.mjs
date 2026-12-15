import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
function ownsGuard(entry, process) {
  if (process?.name?.toLowerCase() !== 'node.exe') return false;
  const escaped = entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(?:^|\\s)(?:"'+escaped+'"|'+escaped+')\\s+--portbridge-guarded(?:\\s|$)', 'i').test(process.commandLine);
}
function consoleOwners(output, port) {
  return output.split(/\r?\n/).map(line => line.trim().split(/\s+/))
    .filter(cols => cols[0]?.toUpperCase()==='TCP' && cols[1]===('127.0.0.1:'+port) && cols[2]==='0.0.0.0:0' && /^[1-9]\d*$/.test(cols.at(-1)??''))
    .map(cols => Number(cols.at(-1)));
}
function selfTest() {
  const entry = 'C:\\A Path\\Portbridge\\src\\bridge.js';
  assert(ownsGuard(entry,{name:'NODE.EXE',commandLine:'"C:\\Node\\node.exe" "'+entry+'" --portbridge-guarded'}));
  assert(!ownsGuard(entry,{name:'node.exe',commandLine:'node.exe src/bridge.js --portbridge-guarded'}));
  assert(!ownsGuard(entry,{name:'node.exe',commandLine:'node.exe "D:\\Other\\src\\bridge.js" --portbridge-guarded'}));
  assert(!ownsGuard(entry,{name:'node.exe',commandLine:'node.exe "'+entry+'"'}));
  assert.deepEqual(consoleOwners('TCP  127.0.0.1:3100  0.0.0.0:0  LISTENING  567\nTCP 127.0.0.1:3100 127.0.0.1:9001  ESTABLISHED 567\nTCP 0.0.0.0:3100 0.0.0.0:0 LISTENING 999',3100),[567]);
  console.log('PASS: guarded path and local console ownership (synthetic, no HTTP)');
}
function readJSON(file) {
  return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
}
function getProcess(pid) {
  const cmd = '$p=Get-CimInstance Win32_Process -Filter "ProcessId='+pid+'"; '
    +'if($p){ $b=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$p.CommandLine)); '
    +'[pscustomobject]@{name=$p.Name;line=$b}|ConvertTo-Json -Compress }';
  const data = execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{windowsHide:true,timeout:5000,encoding:'utf8'}).trim();
  if(!data)return null;
  const value=JSON.parse(data);
  return {name:value.name,commandLine:Buffer.from(value.line,'base64').toString('utf8')};
}
function requestRestart(port, token) {
  return new Promise((resolve,reject)=>{
    const req=http.request({
      host:'127.0.0.1', port, method:'POST', path:'/api/restart', agent:false,
      headers:{'content-type':'application/json','content-length':2,'x-console-token':token}
    },res=>{
      let body='';
      res.setEncoding('utf8');
      res.on('data',text=>{body+=text;if(body.length>8192)req.destroy(new Error('Unexpected console response.'));});
      res.on('error',reject);
      res.on('end',()=>{
        try {
          if(res.statusCode!==200||JSON.parse(body).ok!==true)throw new Error('The console did not accept the restart.');
          resolve();
        } catch {reject(new Error('The console did not confirm the restart.'));}
      });
    });
    req.setTimeout(5000,()=>req.destroy(new Error('Local console timed out.')));
    req.on('error',reject);req.end('{}');
  });
}
async function main() {
  const argv=process.argv.slice(2);
  if(argv.length===1 && ['-SelfTest','--self-test'].includes(argv[0]))return selfTest();
  const check=argv.length===1 && ['-Check','--check'].includes(argv[0]);
  if(argv.length&&!check)throw new Error('Usage: restart.bat [--check | --self-test]');
  if(process.platform!=='win32')throw new Error('This launcher is for Windows.');
  if(process.env.QQ_BRIDGE_PROJECT_ROOT && path.resolve(process.env.QQ_BRIDGE_PROJECT_ROOT).toLowerCase()!==path.resolve(root).toLowerCase()){
    throw new Error('QQ_BRIDGE_PROJECT_ROOT points to another project.');
  }
  const config=process.env.QQ_BRIDGE_CONFIG_FILE ?? path.join(root,'config.json');
  const state=process.env.QQ_BRIDGE_STATE_DIR ?? path.join(root,'state');
  if(!path.isAbsolute(config)||!path.isAbsolute(state))throw new Error('Use absolute paths for external config and state directories.');
  const lock=path.join(state,'bridge.lock');
  if(!fs.existsSync(lock))throw new Error('No bridge lock for this copy. Use its start.bat first.');
  const pidText=fs.readFileSync(lock,'utf8').trim();
  if(!/^[1-9]\d{0,9}$/.test(pidText))throw new Error('Invalid bridge lock.');
  const pid=Number(pidText);
  if(pid>4294967295)throw new Error('Invalid bridge PID.');
  const proc=getProcess(pid);
  if(!ownsGuard(path.join(root,'src','bridge.js'),proc)&&!ownsGuard(path.join(root,'Basic','src','bridge.js'),proc)){
    throw new Error('This copy is not running under the new start.bat. Stop the old guard manually before starting this copy.');
  }
  const cfg=readJSON(config);
  const port=Number(cfg.consolePort??3100);
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid or ephemeral console port.');
  const stat=execFileSync('netstat.exe',['-ano','-p','TCP'],{windowsHide:true,encoding:'utf8',timeout:5000});
  const matches=consoleOwners(stat,port);
  if(matches.length!==1||matches[0]!==pid||fs.readFileSync(lock,'utf8').trim()!==pidText)throw new Error('Could not confirm the local console belongs to this bridge.');
  if(check){console.log('This copy owns the guarded console. No restart requested.');return;}
  let token=String(cfg.consoleToken??'').trim();
  if(!/^[A-Za-z0-9_-]{16,128}$/.test(token)){
    const file=path.join(state,'console-token');
    if(!fs.existsSync(file))throw new Error('No console token for this bridge.');
    token=fs.readFileSync(file,'utf8').trim();
  }
  if(!/^[A-Za-z0-9_-]{16,128}$/.test(token))throw new Error('Invalid console token for this bridge.');
  await requestRestart(port,token);
  console.log('Restart accepted; the existing start.bat guard will relaunch the bridge.');
}
try { await main(); }
catch(err) {
  console.error('Restart not confirmed: '+(err?.message??'unknown error'));
  process.exitCode=1;
}
