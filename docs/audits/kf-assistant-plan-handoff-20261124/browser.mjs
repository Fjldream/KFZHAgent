// modified by jinlong.feng at 2026-11-24 KF半成品方案接手
// Run with the assistant's Node 24. Set KF_VITE_NODE when the frontend dependencies use another architecture.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { station } from '../../../dev/agent/test/fixtures/handoff-station.ts';
const base = process.cwd(),
  ui = resolve(base, 'devFront'),
  dir = mkdtempSync(join(tmpdir(), 'kf-handoff-ui-'));
const requireUI = createRequire(join(ui, 'package.json'));
const pw = createRequire(resolve(base, 'agent-app/package.json'))('@playwright/test');
const model = station(false);
const front = createServer(),
  backend = createServer();
let child, browser, assistant;
const entry = join(dir, 'mount.mjs');
const config = join(dir, 'vite.config.mjs');
const ids = model.ids;
const roles = { 0: 'calculation', 2: 'collection', 3: 'datasource', 4: 'alarm' };
const servers = {
  collection: 'collect',
  datasource: 'dataSource',
  calculation: 'calculation',
  alarm: 'alarm',
};
const start = async (s) => {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  return 'http://127.0.0.1:' + s.address().port;
};
try {
  const vue = resolve(ui, 'node_modules/vue/dist/vue.runtime.esm-bundler.js');
  writeFileSync(
    entry,
    `import {createApp,h} from ${JSON.stringify(vue)};
import Panel from ${JSON.stringify(join(ui, 'src/assistant/AssistantPanel.vue'))};
const p=new URLSearchParams(location.search);const kind=p.get('kind')||'alarm';
createApp({render:()=>h(Panel,{context:{kind,projectId:p.get('id')||'alarm',group:'group-3'},token:()=>'fixture'})}).mount('#app');`,
  );
  writeFileSync(
    config,
    `import vue from ${JSON.stringify(requireUI.resolve('@vitejs/plugin-vue'))};
export default {root:${JSON.stringify(ui)},plugins:[vue()],define:{'process.env.NODE_ENV':'"production"'},publicDir:false,build:{outDir:${JSON.stringify(join(dir, 'dist'))},lib:{entry:${JSON.stringify(entry)},formats:['es'],fileName:()=> 'fixture.js'},minify:false}};`,
  );
  execFileSync(
    process.env.KF_VITE_NODE || process.execPath,
    [join(ui, 'node_modules/vite/bin/vite.js'), 'build', '--configLoader', 'native', '--config', config],
    { cwd: ui, stdio: 'pipe' },
  );
  backend.on('request', async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer fixture');
      const url = new URL(req.url, 'http://localhost'),
        q = Object.fromEntries(url.searchParams),
        path = url.pathname.replace(/^\/api\//, '/');
      let data;
      if (path === '/user/userInfo') data = { userId: 42, tenantId: 3, userType: '03' };
      else if (path === '/project/permissions') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        data = {
          items: JSON.parse(raw).projects.map((p) => ({
            ...p,
            hasProjectPermission:
              !model.denied.has(p.projectId) &&
              model.catalog[servers[roles[p.projectType]]]?.some(([id]) => id === p.projectId),
          })),
        };
      } else if (path === '/opscenter/api/v1/opsResourceData') {
        const apps = Object.entries(ids).map(([kind, id]) => ({
          appId: id + '-app',
          appName: id + '-instance',
          projectId: id,
          projectType: Number(Object.keys(roles).find((k) => roles[k] === kind)),
          canOperate: true,
        }));
        data = { appResource: apps, nodeProApp: [{ nodeId: 'node-1', appPros: apps }] };
      } else {
        assert.equal(req.method, 'GET');
        data = await model.reader.call('ordinary', path, q);
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ errorCode: 0, data }));
    } catch (e) {
      res.writeHead(400).end(JSON.stringify({ message: e.message }));
    }
  });
  const origin = await start(backend);
  child = spawn(process.execPath, [join(base, 'dev/agent/src/server.ts')], {
    env: {
      ...process.env,
      KF_AGENT_ENABLE_MODEL: 'false',
      KF_AGENT_PORT: '0',
      KF_AGENT_DATA_DIR: join(dir, 'state'),
      KF_CENTER_ORIGIN: origin,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  assistant = String((await once(child.stdout, 'data'))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  front.on('request', async (req, res) => {
    if (req.url.startsWith('/api/assistant/')) {
      let body = '';
      for await (const c of req) body += c;
      const r = await fetch(assistant + req.url, {
        method: req.method,
        headers: { Authorization: req.headers.authorization, 'Content-Type': 'application/json' },
        body: body || undefined,
      });
      res.writeHead(r.status, { 'Content-Type': 'application/json' }).end(await r.text());
    } else if (req.url === '/fixture.js')
      res
        .writeHead(200, { 'Content-Type': 'text/javascript' })
        .end(readFileSync(join(dir, 'dist/fixture.js')));
    else if (req.url === '/fixture.css') {
      const css = readdirSync(join(dir, 'dist')).find((file) => file.endsWith('.css'));
      res.writeHead(200, { 'Content-Type': 'text/css' }).end(css ? readFileSync(join(dir, 'dist', css)) : '');
    } else
      res
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(
          '<meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="app"></div><script type="module" src="/fixture.js"></script>',
        );
  });
  const address = await start(front);
  // modified by jinlong.feng at 2026-11-24 新建方案与工程接手分离
  browser = await pw.chromium.launch({
    executablePath: process.env.KF_CHROMIUM || undefined,
    headless: true,
  });
  const context = await browser.newContext();
  context.on('page', (page) => page.on('pageerror', (e) => console.error(e.message)));
  const alarm = await context.newPage();
  await alarm.goto(address);
  await alarm.locator('.empty-state').getByRole('button', { name: '新建方案' }).click();
  await alarm.getByLabel('新方案名称').fill('供水站开发回归');
  const created = alarm.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/assistant/plans' && response.request().method() === 'POST',
  );
  const initialStatus = alarm.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/handoff') && response.request().postDataJSON()?.action === 'status',
  );
  await alarm.getByRole('button', { name: '创建', exact: true }).click();
  const response = await created;
  assert.equal(response.ok(), true);
  const plan = await response.json();
  assert.equal((await (await initialStatus).json()).membership, 'new');
  await alarm.getByRole('textbox', { name: '向开发助手提问' }).waitFor();
  assert.equal(await alarm.locator('.handoff-entry, .project-picker').count(), 0);
  await alarm.getByRole('button', { name: '方案清单', exact: true }).click();
  await alarm.getByRole('button', { name: '从当前工程接手半成品方案' }).click();
  // end
  // modified by jinlong.feng at 2026-11-24 KF方案多工程清单
  const picker = alarm.locator('.project-picker');
  await picker.getByRole('heading', { name: '「供水站开发回归」用到哪些工程？' }).waitFor();
  const calculation = picker.locator('.role-group').filter({
    has: alarm.locator('summary .role-name', {hasText: '计算工程'}),
  });
  await calculation.locator('input[value="calc"]').check();
  await calculation.locator('input[value="calc2"]').check();
  await picker.getByRole('button', { name: '保存工程清单（5）' }).click();
  await alarm.getByRole('button', { name: '切换核对工程到 WaterCalcBackup' }).click();
  await alarm.getByRole('button', { name: '切换核对工程到 WaterCalc' , exact: true }).click();
  await alarm.getByRole('button', {name:'调整工程清单'}).click();
  await calculation.locator('summary').first().click();
  assert.equal(await calculation.locator('input[value="calc2"]').isChecked(), true);
  await calculation.locator('input[value="calc2"]').uncheck();
  await picker.getByRole('button', {name:'保存工程清单（4）'}).click();
  // end
  await alarm.getByText('实时源 → 数采 · 待配置', { exact: true }).waitFor();
  await alarm.getByText('核对的点与目标实例', { exact: true }).click();
  await alarm.getByLabel('输入点', { exact: true }).selectOption('P_OUT');
  await alarm.getByLabel('写回点', { exact: true }).selectOption('P_AVG');
  await alarm.getByLabel('目标 App', { exact: true }).selectOption('calc-app');
  await alarm.getByRole('button', { name: '保存核对目标' }).click();
  await alarm.getByText(/正在核对 P_OUT.*calc-instance/).waitFor();
  model.fixture.upstream = 'io'; // Simulate a subsequent native save at the KF read boundary.
  const rt = await context.newPage();
  await rt.goto(address + '/?kind=datasource&id=rt');
  await rt.getByText(/正在核对 P_OUT.*calc-instance/).waitFor();
  await rt.reload();
  await rt.getByText(/正在核对 P_OUT.*calc-instance/).waitFor();
  await rt.getByRole('button', { name: '查看归属与回执' }).click();
  await rt.getByText('实时源 → 数采 · 已回读', { exact: true }).waitFor();
  const next = await rt.locator('.takeover p').filter({ hasText: '下一步' }).innerText();
  assert.match(next, /WaterCalc/);
  model.fixture.calc = true;
  model.fixture.alarm = true;
  await rt.goto(address + '/?kind=calculation&id=calc');
  await rt.getByRole('button', { name: '查看归属与回执' }).click();
  await rt.getByRole('button', { name: '将读写目标交给计算助手' }).click();
  await rt.getByText('输入 · WaterRT / P_OUT', { exact: false }).first().waitFor();
  const outsider = await context.newPage();
  await outsider.goto(address + '/?kind=calculation&id=other');
  await outsider.getByText('当前工程尚未加入此个人方案。').waitFor();
  console.log(
    JSON.stringify(
      {
        environment: '本机隔离 KF 接口样本，真实助手 HTTP、SQLite、Vue 和浏览器',
        entry: 'WaterAlarm',
        plan: plan.id,
        confirmed: ['WaterIO', 'WaterRT', 'WaterCalc', 'WaterAlarm'],
        question: '计算',
        nativeFixtureSave: 'WaterRT.config.engineeringId = io',
        afterNewTabAndReload: { point: 'P_OUT', app: 'calc-instance', node: 'node-1', next },
        handoff: ['P_OUT', 'P_AVG'],
        outside: '未加入',
        businessAppReceipt: null,
      },
      null,
      2,
    ),
  );
} catch (e) {
  for (const page of browser?.contexts()[0]?.pages() ?? [])
    console.error((await page.locator('body').innerText()).slice(-1500));
  throw e;
} finally {
  await browser?.close();
  if (child && child.exitCode === null) {
    const done = once(child, 'exit');
    child.kill();
    await done;
  }
  front.close();
  backend.close();
  model.store.db.close();
  rmSync(dir, { recursive: true, force: true });
}
// end
