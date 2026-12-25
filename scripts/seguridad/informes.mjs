/*
 * Normaliza los informes de los escáneres sin imprimir sus hallazgos.
 * Las cifras pueden salir en Actions; el SARIF se envía al área Security.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, appendFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SEVERIDADES = ['UNKNOWN', 'INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const ORDEN = new Map(SEVERIDADES.map((s, i) => [s, i]));
const hash = (s) => createHash('sha256').update(s).digest('hex');
const esObjeto = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const texto = (v) => typeof v === 'string' && v.trim().length > 0;
const fallo = () => { throw new Error('informe incompleto o no reconocido'); };

function severidad(v) {
  const s = typeof v === 'string' ? v.toUpperCase() : '';
  return s === 'MODERATE' ? 'MEDIUM' : ORDEN.has(s) ? s : 'UNKNOWN';
}

function merge(a, b) {
  const sev = ORDEN.get(a.severity) >= ORDEN.get(b.severity) ? a.severity : b.severity;
  return { ...a, severity: sev,
    scope: a.scope === 'runtime' || b.scope === 'runtime' ? 'runtime' : a.scope,
    versions: [...new Set([...a.versions, ...b.versions])].sort(),
    fixes: [...new Set([...a.fixes, ...b.fixes])].sort(),
    paths: [...new Set([...a.paths, ...b.paths])].sort(),
    fixAvailable: a.fixAvailable || b.fixAvailable,
    majorFix: a.majorFix || b.majorFix,
  };
}

function deduplicar(items) {
  const m = new Map();
  for (const f of items) {
    // Mismo aviso y paquete en varias rutas/instalaciones: una sola alerta.
    // Una imagen distinta es una superficie que se corrige por separado.
    const k = JSON.stringify([f.component, f.package, f.advisory]);
    m.set(k, m.has(k) ? merge(m.get(k), f) : f);
  }
  return [...m.values()].sort((a, b) => JSON.stringify([a.component, a.package, a.advisory]).localeCompare(JSON.stringify([b.component, b.package, b.advisory])));
}

export function leerNpm(json, estado, scope) {
  if (!esObjeto(json) || json.error || json.auditReportVersion !== 2 ||
      !esObjeto(json.vulnerabilities) || !esObjeto(json.metadata?.vulnerabilities) ||
      !Number.isInteger(json.metadata.vulnerabilities.total) ||
      ![0, 1].includes(estado)) fallo();

  const hallazgos = [];
  const entradas = Object.entries(json.vulnerabilities);
  if ((json.metadata.vulnerabilities.total === 0) !== (entradas.length === 0) ||
      (estado === 1 && entradas.length === 0)) fallo();

  for (const [pkg, v] of entradas) {
    if (!texto(pkg) || !esObjeto(v) || !Array.isArray(v.via) ||
        !Array.isArray(v.nodes) || !v.nodes.every(texto)) fallo();
    const fix = v.fixAvailable;
    for (const via of v.via) {
      // npm cuenta las metavulnerabilidades de las dependencias ascendentes.
      // El aviso causal se recoge en el paquete afectado, no de nuevo en sus padres.
      if (typeof via === 'string') {
        if (!Object.hasOwn(json.vulnerabilities, via)) fallo();
        continue;
      }
      if (!esObjeto(via)) fallo();
      const aviso = via.source == null ? via.url : String(via.source);
      if (!texto(aviso)) fallo();
      hallazgos.push({
        component: 'npm', package: pkg, advisory: aviso, scope,
        severity: severidad(via.severity ?? v.severity),
        versions: texto(v.range) ? [v.range] : [],
        fixes: esObjeto(fix) && texto(fix.version) ? [fix.version] : [],
        fixAvailable: fix === true || esObjeto(fix),
        majorFix: esObjeto(fix) && fix.isSemVerMajor === true,
        paths: v.nodes, location: 'package-lock.json',
      });
    }
  }
  if (entradas.length && hallazgos.length === 0) fallo();
  return deduplicar(hallazgos);
}

export function combinarNpm(completo, estadoCompleto, runtime, estadoRuntime) {
  return deduplicar([
    ...leerNpm(completo, estadoCompleto, 'toolchain'),
    ...leerNpm(runtime, estadoRuntime, 'runtime'),
  ]);
}

export function leerImagen(json, component, location) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/.test(component) ||
      !ubicacion(location) ||
      !esObjeto(json) || json.SchemaVersion !== 2 || !Array.isArray(json.Results) ||
      json.Results.length === 0) fallo();
  const hallazgos = [];
  for (const r of json.Results) {
    if (!esObjeto(r) || !texto(r.Target) ||
        (r.Vulnerabilities != null && !Array.isArray(r.Vulnerabilities))) fallo();
    for (const v of r.Vulnerabilities ?? []) {
      if (!esObjeto(v) || !texto(v.VulnerabilityID) || !texto(v.PkgName) ||
          !texto(v.InstalledVersion)) fallo();
      hallazgos.push({
        component, package: v.PkgName, advisory: v.VulnerabilityID, scope: 'image',
        severity: severidad(v.Severity), versions: [v.InstalledVersion],
        fixes: texto(v.FixedVersion) ? [v.FixedVersion] : [],
        fixAvailable: texto(v.FixedVersion), majorFix: false,
        paths: [r.Target], location,
      });
    }
  }
  return deduplicar(hallazgos);
}

const ubicacion = p => p === 'Dockerfile' || /^deploy\/(?:[a-z0-9.-]+\/)*(?:docker-compose[.a-z0-9_-]*|compose[.a-z0-9_-]*)\.ya?ml$/i.test(p);
const obligatorios = ['deploy/docker-compose.mail.yml','deploy/docker-compose.standalone.yml','deploy/motor/stalwart-0.15/compose.yml','deploy/motor/stalwart-0.16/compose.yml','deploy/motor/stalwart-1/compose.yml'];
export function inventario(files, dockerfile) {
  if(obligatorios.some(p=>!Object.hasOwn(files,p))) fallo();
  const map=new Map();
  function add(component,location,image) {
    if(image==='mailway-panel:local') return;
    if(!/^[a-z0-9][a-z0-9._:/@-]{0,350}$/.test(image) ||
      !(/@sha256:[a-f0-9]{64}$/.test(image)||/:v?\d+\.\d+\.\d+(?:[.-][a-z0-9.]+)?$/.test(image))) fallo();
    const host=image.split('/')[0];
    if(image.includes('/')&&host.includes('.')&&!['ghcr.io','docker.io','registry-1.docker.io'].includes(host)) fallo();
    if(!map.has(image)) map.set(image,{component,location,image});
  }
  for(const [location,content] of Object.entries(files).sort()) {
    if(!ubicacion(location)) fallo();
    const prefix=location.includes('/motor/')?location.split('/')[2].replace(/\./g,'-'):location.includes('standalone')?'autonomo':'skyway';
    let service='', found=0;
    for(const line of content.split('\n')) {
      if(/^\s*#/.test(line)) continue;
      const svc=/^  ([a-z0-9-]+):\s*$/.exec(line); if(svc) service=svc[1];
      if(/[,{]\s*['"]?image['"]?\s*:/.test(line)) fallo();
      if(/^\s*['"]?image['"]?\s*:/.test(line)){
        const m=/^    image:\s*([^\s#]+)\s*(?:#.*)?$/.exec(line);
        if(!m||!service) fallo();
        add(prefix+'-'+service,location,m[1]); found++;
      }
    }
    if(!found) fallo();
  }
  for(const line of dockerfile.split('\n')) if(/^FROM\s/i.test(line)){
    const m=/^FROM\s+(\S+)(?:\s+AS\s+\S+)?\s*$/i.exec(line); if(!m) fallo();
    add('base-'+m[1].split(':')[0].replace(/[^a-z0-9_-]/g,'-'),'Dockerfile',m[1]);
  }
  if(![...map.values()].some(x=>x.location==='Dockerfile')||new Set([...map.values()].map(x=>x.component)).size!==map.size) fallo();
  return [...map.values()];
}
function git(args) {
  const r=spawnSync('git',args,{encoding:'utf8',timeout:30000,maxBuffer:32*1024*1024,env:{PATH:process.env.PATH??'',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'}});
  if(r.error||r.status!==0)fallo(); return r.stdout;
}
export function comprobarCobertura(esperadas,filas) {
  const keys=new Map(esperadas.map(x=>[x.component,x.location])); keys.set('panel','Dockerfile');
  if(keys.size!==esperadas.length+1||filas.length!==keys.size||new Set(filas.map(f=>f[0])).size!==keys.size)fallo();
  for(const [c,l,f] of filas)if(keys.get(c)!==l||!texto(f))fallo();
}

export function resumen(items) {
  const counts = Object.fromEntries(SEVERIDADES.map((s) => [s, 0]));
  const scopes = { runtime: 0, toolchain: 0, image: 0 };
  let conCorreccion = 0;
  let revision = 0;
  for (const f of items) {
    counts[f.severity]++;
    scopes[f.scope]++;
    if (f.fixAvailable) conCorreccion++;
    // Alto/critico en producción o crítico en cualquier ámbito no se ignora
    // por el hecho de no tener parche. UNKNOWN exige revisar la clasificación.
    if (f.severity === 'CRITICAL' || f.severity === 'UNKNOWN' ||
        (f.severity === 'HIGH' && f.scope !== 'toolchain')) revision++;
  }
  return { total: items.length, counts, scopes, conCorreccion, revision };
}

function lineaLock(lock, paths) {
  const lineas = lock.split('\n');
  for (const p of paths) {
    const n = lineas.findIndex((l) => l.trimStart().startsWith(`${JSON.stringify(p)}:`));
    if (n >= 0) return n + 1;
  }
  return 1;
}

export function sarif(items, tool, lock = '') {
  if (!['npm-audit', 'trivy-imagenes'].includes(tool)) fallo();
  const rules = [];
  const results = [];
  for (const f of items) {
    const huella = hash(JSON.stringify([f.component, f.package, f.advisory]));
    const ruleId = `${tool}/${huella}`;
    const severidadNumerica = ({ UNKNOWN: '5.0', INFO: '0.1', LOW: '2.0', MEDIUM: '5.0', HIGH: '8.0', CRITICAL: '9.5' })[f.severity];
    const level = ['CRITICAL', 'HIGH'].includes(f.severity) ? 'error' : ['MEDIUM', 'UNKNOWN'].includes(f.severity) ? 'warning' : 'note';
    rules.push({
      id: ruleId,
      shortDescription: { text: `Aviso de dependencia: ${f.package}` },
      defaultConfiguration: { level },
      // Banda de clasificación, no puntuación CVSS calculada.
      properties: { tags: ['security'], 'security-severity': severidadNumerica },
    });
    const text = [
      `Componente: ${f.component} · Paquete: ${f.package} · Aviso: ${f.advisory} · Ámbito: ${f.scope}`,
      `Severidad del escáner: ${f.severity}. Versión/rango afectado: ${f.versions.join(', ') || 'no indicado'}.`,
      f.fixAvailable ? `El escáner indica corrección disponible${f.fixes.length ? ': ' + f.fixes.join(', ') : ''}.${f.majorFix ? ' Requiere evaluar una versión mayor.' : ''}` : 'Sin corrección disponible indicada por el escáner.',
      'Comprobar aplicabilidad al componente, exposición y actualización antes de decidir.',
    ].join('\n');
    results.push({
      ruleId, level, message: { text },
      locations: [{ physicalLocation: { artifactLocation: { uri: f.location }, region: { startLine: f.location === 'package-lock.json' ? lineaLock(lock, f.paths) : 1 } } }],
      partialFingerprints: { primaryLocationLineHash: huella },
    });
  }
  return { version: '2.1.0', $schema: 'https://json.schemastore.org/sarif-2.1.0.json', runs: [{ tool: { driver: { name: tool, rules } }, results }] };
}

const groups=['dependencies','devDependencies','optionalDependencies','peerDependencies'];
const orden=v=>JSON.stringify(Object.fromEntries(Object.entries(v??{}).sort(([a],[b])=>a.localeCompare(b))));
export function validarLock(lock, manifests){
  if(lock.lockfileVersion!==3||!esObjeto(lock.packages)||manifests[''].name!=='mailway'||JSON.stringify(manifests[''].workspaces)!=='["server","web"]')fallo();
  for(const dir of ['', 'server','web']){
    const m=manifests[dir],p=lock.packages[dir];if(!esObjeto(m)||!esObjeto(p)||m.name!==p.name||m.version!==p.version)fallo();
    for(const g of groups)if(orden(m[g])!==orden(p[g]))fallo();
  }
  for(const [k,p] of Object.entries(lock.packages)){
    if(!esObjeto(p))fallo();
    if(p.link){if(!['server','web'].includes(p.resolved))fallo();}
    else if(p.resolved){let u;try{u=new URL(p.resolved)}catch{fallo()} if(u.protocol!=='https:'||u.host!=='registry.npmjs.org'||u.username||u.password||u.search||u.hash)fallo();}
    else if(k&&!['server','web'].includes(k)&&!p.inBundle)fallo();
    for(const g of groups)for(const spec of Object.values(p[g]??{}))if(typeof spec!=='string'||(!/^[a-zA-Z0-9@._+*~^<>= |,-]+$/.test(spec)&&!/^npm:(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+@[a-zA-Z0-9._+*~^<>= |,-]+$/i.test(spec)))fallo();
  }
}
export function entornoNpm(temp){return {PATH:process.env.PATH??'',HOME:temp,TMPDIR:temp,LANG:'C',NPM_CONFIG_USERCONFIG:path.join(temp,'user.npmrc'),NPM_CONFIG_GLOBALCONFIG:path.join(temp,'global.npmrc'),NPM_CONFIG_CACHE:path.join(temp,'cache'),NPM_CONFIG_REGISTRY:'https://registry.npmjs.org/',NPM_CONFIG_IGNORE_SCRIPTS:'true',NPM_CONFIG_UPDATE_NOTIFIER:'false',NPM_CONFIG_FETCH_RETRIES:'1',NPM_CONFIG_FETCH_TIMEOUT:'20000'};}
function ejecutarNpm(temp,omitDev){
  const r=spawnSync('npm',['audit','--json','--ignore-scripts','--package-lock-only','--audit-level=low','--registry=https://registry.npmjs.org/','--no-fund',...(omitDev?['--omit=dev']:['--include=dev'])],{cwd:temp,env:entornoNpm(temp),encoding:'utf8',timeout:120_000,maxBuffer:32*1024*1024,shell:false});
  if(r.error||r.signal||r.status==null)fallo();return [JSON.parse(r.stdout),r.status];
}
function npmDesdeCommit(){
  const lock=git(['show','HEAD:package-lock.json']),manifests={};
  for(const dir of ['', 'server','web'])manifests[dir]=JSON.parse(git(['show','HEAD:'+ (dir?dir+'/':'')+'package.json']));
  validarLock(JSON.parse(lock),manifests);
  const temp=mkdtempSync(path.join(tmpdir(),'mailway-audit-'));
  try{
    writeFileSync(path.join(temp,'package-lock.json'),lock,{mode:0o600});
    for(const [dir,m] of Object.entries(manifests)){if(dir)mkdirSync(path.join(temp,dir));const clean={name:m.name,version:m.version,private:true};if(m.workspaces)clean.workspaces=m.workspaces;for(const g of groups)if(m[g])clean[g]=m[g];writeFileSync(path.join(temp,dir,'package.json'),JSON.stringify(clean),{mode:0o600});}
    writeFileSync(path.join(temp,'user.npmrc'),'');writeFileSync(path.join(temp,'global.npmrc'),'');
    const [full,a]=ejecutarNpm(temp,false),[runtime,b]=ejecutarNpm(temp,true);
    return {items:combinarNpm(full,a,runtime,b),lock};
  }finally{rmSync(temp,{recursive:true,force:true});}
}

function publicarCifras(n) {
  const filas = SEVERIDADES.map((s) => `| ${s} | ${n.counts[s]} |`).join('\n');
  const msg = `## Revisión automática de dependencias\n\n| Nivel | Avisos únicos |\n| --- | ---: |\n${filas}\n\nTotal: ${n.total}. Con corrección indicada: ${n.conCorreccion}. Revisión prioritaria: ${n.revision}.\n\nEl detalle solo se envía al área Security, no al registro público.\n`;
  process.stdout.write(msg);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, msg);
}

function main() {
  const [modo, entrada, salida, extra] = process.argv.slice(2);
  let items, tool, lock = '', destino;
  if(modo==='lista-imagenes'&&!entrada){
    const files=git(['ls-tree','-r','--name-only','-z','HEAD']).split('\0').filter(p=>p!=='Dockerfile'&&ubicacion(p));
    const images=inventario(Object.fromEntries(files.map(p=>[p,git(['show','HEAD:'+p])])),git(['show','HEAD:Dockerfile']));
    for(const f of images)process.stdout.write(`${f.component}\t${f.location}\t${f.image}\n`);return;
  }
  if(modo==='npm'&&entrada&&!salida){({items,lock}=npmDesdeCommit());tool='npm-audit';destino=entrada;}
  else if(modo==='imagenes'&&entrada&&salida&&extra){
    const expected=readFileSync(entrada,'utf8').trim().split('\n').map(l=>l.split('\t')).map(([component,location,image])=>({component,location,image}));
    const filas=readFileSync(salida,'utf8').trim().split('\n').map(l=>l.split('\t'));
    comprobarCobertura(expected,filas);
    items=deduplicar(filas.flatMap(([c,l,p])=>leerImagen(JSON.parse(readFileSync(p,'utf8')),c,l)));
    tool='trivy-imagenes';destino=extra;
  }else fallo();
  const n = resumen(items);
  writeFileSync(destino, JSON.stringify(sarif(items, tool, lock)), { mode: 0o600, flag: 'wx' });
  publicarCifras(n);
  // 0 informe válido, sin prioridad; 2 válido, requiere revisión; 1 incompleto.
  process.exitCode = n.revision ? 2 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch {
    // Un error de red, formato o escritura no se confunde con un informe limpio.
    console.error('Revisión incompleta: no se pudo generar un informe válido. Repetir y revisar el escáner.');
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, 'Revisión incompleta: no se generó un informe válido.\n');
    process.exitCode = 1;
  }
}
