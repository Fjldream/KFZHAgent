// modified by jinlong.feng at 2026-11-25 逐轮意图与答复依据校验
// Run with the authorized pilot model environment, an isolated service tree and an output filename.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const [tree, out] = process.argv.slice(2);
const datasets = [
  {
    point: 'OVEN_TEMP',
    device: 'KilnProbe',
    io: 'FurnaceIO',
    src: 'FurnaceLive',
    variable: 'RackTemp',
    script: 'FanTick',
    limit: 74,
    draft: 86,
    interval: 17,
    sample: 58,
  },
  {
    point: 'SILO_LV',
    device: 'BinSensor',
    io: 'SiloIO',
    src: 'SiloLive',
    variable: 'BinLevel',
    script: 'FeedPulse',
    limit: 61,
    draft: 79,
    interval: 23,
    sample: 43,
  },
];
const starts = '2026-11-25T01:02:03.000Z',
  ends = '2026-11-25T01:03:04.000Z';
const rows = [];
async function listen(handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
async function trial(d, i) {
  const dir = mkdtempSync(join(tmpdir(), 'kf-turn-replay-'));
  const ids = {
    alarm: 'alarm' + i,
    calculation: 'calc' + i,
    collection: 'collect' + i,
    datasource: 'source' + i,
  };
  const context = (kind) => ({
    kind,
    projectId: ids[kind],
    object: '',
    dirty: false,
    ...(kind === 'datasource' ? { group: 'group' } : {}),
  });
  const types = { alarm: 4, calculation: 0, collection: 2, datasource: 3 };
  const appNames = {
    alarm: 'AlarmApp' + i,
    calculation: 'CalcApp' + i,
    collection: 'IOApp' + i,
    datasource: d.src,
  };
  const app = await listen(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const packet = Array(36).fill('');
    for (const [n, v] of Object.entries({
      1: d.point,
      4: 'Restricted_High',
      12: 'high',
      13: 'term',
      15: 'RecoverEvent',
      16: starts,
      17: 'RecoverEvent',
      19: ends,
      26: appNames.alarm,
    }))
      packet[n] = v;
    res.end(
      JSON.stringify({
        error_code: 200,
        datas: JSON.parse(Buffer.concat(chunks)).operation === 'query_alarm' ? [packet.join(',')] : [],
      }),
    );
  });
  const appResource = Object.keys(ids).map((k, n) => ({
    projectId: ids[k],
    projectType: types[k],
    appId: k,
    appName: appNames[k],
    projectName: k,
    canOperate: true,
    port: k === 'alarm' ? app.address().port : 27000 + n,
    wsPort: 27500 + n,
  }));
  const source = {
    guid: ids.datasource,
    name: d.src,
    type: 'KingIOServer',
    config: { engineeringId: ids.collection, dataType: [1] },
  };
  const term = {
    ID: 'term',
    Name: d.point,
    Type: 2,
    DataSourceName: 'In',
    groupId: 'root',
    AlarmEnable: true,
    AlarmItem: {
      ID: 'term',
      AlarmEnable: true,
      LimitEnable: true,
      HiEnable: true,
      HiLimit: d.limit,
      LoEnable: false,
      LoLoEnable: false,
      HiHiEnable: false,
      LoLoLimit: 0,
      LimitAlarmDeadEnable: false,
      LimitAlarmDelayEnable: false,
    },
  };
  const center = await listen(async (req, res) => {
    if (req.headers.authorization !== 'Bearer fixture-ordinary') {
      res.writeHead(401);
      return res.end('{}');
    }
    const url = new URL(req.url, 'http://localhost');
    const q = url.searchParams;
    let value;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    const table = {
      '/api/user/userInfo': { tenantId: 7, userId: 9, userName: 'ordinary' },
      '/api/project/permissions': {
        items: (body.projects ?? []).map((p) => ({
          ...p,
          hasProjectPermission: Object.values(ids).includes(p.projectId),
        })),
      },
      '/api/projectGroup': [{ guid: 'group' }],
      '/api/dataSource/project': [{ ...source, projectData: source }],
      '/api/collect/project': [{ guid: ids.collection, name: d.io }],
      '/api/dataSource/getAllDataSource': [source],
      '/api/alarm/allProjects': [{ guid: ids.alarm, name: 'alarm' }],
      '/api/alarm/group': [{ groupId: 'root' }],
      '/api/alarm/tags': [term],
      '/api/alarm/allTags': [term],
      '/api/alarm/systemConfig': { saveAlarmData: true },
      '/api/collect/getProjectById': { name: d.io, osType: 'Linux', sysPlatform: 'ARM' },
      '/api/collect/devices': [
        {
          deviceId: 2,
          deviceName: d.device,
          driverName: 'Modbus',
          driverSeries: 'T',
          driverVersion: '4',
          active: 1,
        },
      ],
      '/api/collect/variables': [
        {
          tagName: d.point,
          deviceName: d.device,
          deviceId: 2,
          regName: 'Input',
          regAddress: d.interval,
          regDataType: 16,
          tagDataType: 32,
          accessType: 0,
          dataConvertType: 0,
          dataConvertCoefficient: 1,
          dataConvertDeviation: 0,
        },
      ],
      '/api/collect/registers': ['Input'],
      '/api/collect/registerdatatypes': [{ id: 16, text: 'Short' }],
      '/api/collect/getVarsProperty': {
        TagDataType: { editor: { options: { data: [{ id: 32, text: 'Float' }] } } },
      },
      '/api/collect/getMonitorVariables': [{ variableName: d.point }],
      '/api/calculation/scriptData': { context: 'await KIOQueryDatas("Input",["test"],[]);' },
      '/api/calculation/projectJsonData':
        {
          periods: [
            {
              GUID: 'period',
              name: d.script,
              periodType: 'interval',
              interval: d.interval,
              unit: 's',
              times: 0,
              whetherenable: true,
            },
          ],
          APIs: [{ GUID: 'read', name: 'FetchOne', whetherenable: true }],
          globalVars: [{ id: 'v', name: d.variable, type: 'Number', value: 0 }],
          dataAccess: [{ name: 'Input', connectName: d.src, type: 'KingIOServer' }],
        }[q.get('type')] ?? [],
      '/opscenter/api/v1/opsResourceData': {
        appResource,
        nodeProApp: [{ nodeId: 'node', appPros: appResource.map(({ appId }) => ({ appId })) }],
        nodeResource: [{ nodeId: 'node', address: '127.0.0.1' }],
      },
      '/opscenter/api/v1/displayAppListStatus': appResource.map(({ appId }) => ({
        appId,
        nodeId: 'node',
        appStatus: 'running',
        appDeployStatus: 1,
      })),
    };
    value = table[url.pathname];
    res.setHeader('content-type', 'application/json');
    if (value === undefined) {
      res.writeHead(404);
      return res.end('{}');
    }
    res.end(JSON.stringify({ errorCode: 0, data: value }));
  });
  const service = spawn(process.execPath, [resolve(tree, 'src/server.ts')], {
    env: {
      ...process.env,
      KF_AGENT_PORT: '0',
      KF_AGENT_DATA_DIR: dir,
      KF_CENTER_ORIGIN: 'http://127.0.0.1:' + center.address().port,
      KF_CENTER_CERT_SHA256: '',
      KF_OPENCODE_BINARY: resolve('dev/agent/node_modules/opencode-ai/bin/opencode.exe'),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let db;
  try {
    const line = String(
      (
        await Promise.race([
          once(service.stdout, 'data'),
          once(service, 'exit').then(() => {
            throw Error('service startup failed');
          }),
        ])
      )[0],
    );
    const base = line.match(/http:\/\/127\.0\.0\.1:\d+/)[0] + '/api/assistant/';
    const api = async (path, body) => {
      const res = await fetch(base + path, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: 'Bearer fixture-ordinary', 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      const text = await res.text();
      assert.ok(res.ok, path + ' ' + text);
      return path.endsWith('/events') ? null : JSON.parse(text);
    };
    db = new DatabaseSync(join(dir, 'assistant.sqlite'));
    const groups = {
      alarm: [
        [
          i ? '词典里 ' + d.point + ' 在哪些情况下报警？' : d.point + ' 已经保存的报警条件是什么？',
          'alarm-rule',
          'inspect_alarm_rule',
          [d.point, '限值 ' + d.limit],
        ],
        [
          i
            ? '用前面那一点写个自定义报警，大于' + d.draft + '触发，否则恢复。'
            : '为刚才那个点写一条自定义报警，超过' + d.draft + '报警，否则恢复。',
          'custom-alarm',
          'prepare_custom_alarm',
          ['```javascript', '$Alarm.' + d.point, String(d.draft)],
        ],
        [
          i ? '它实际是哪时发生又是哪时恢复的？' : '刚才那个点实际什么时候发生报警、什么时候恢复？',
          'alarm-events',
          'read_alarm_events',
          [d.point, '发生于', '恢复于'],
        ],
        [
          i ? '现在整个方案进展如何？' : '看一下方案进度。',
          'plan-progress',
          'plan_progress',
          ['草稿', '恢复时间'],
        ],
      ],
      calculation: [
        [i ? '词典现在建了哪些变量？' : '列一下已有变量。', 'variables', 'inspect_calc_config', [d.variable]],
        [
          i
            ? '写个请求式计算脚本，返回对象的 code 字段，值为 12。'
            : '写一段请求式脚本，响应只返回 code 字段，固定为 12。',
          'script',
          'check_script_drafts',
          ['OutParam', '12', 'endResponse'],
        ],
        [
          i ? '之前保存的 ' + d.script + ' 是按什么间隔执行的？' : '查已有脚本 ' + d.script + ' 何时触发。',
          'calc-trigger',
          'inspect_calc_config',
          [d.script, '固定间隔 ' + d.interval],
        ],
      ],
      collection: [
        [
          i ? d.point + ' 挂在哪台设备，寄存器地址是多少？' : '查一下 ' + d.point + ' 的设备和寄存器。',
          'collection-point',
          'inspect_collection_setup',
          [d.point, d.device, 'Input', String(d.interval)],
        ],
        [
          i ? '那一点现在读得到数吗？' : '它现在有值吗？',
          'point-value',
          'read_point_value',
          [d.point, appNames.collection, '值 ' + d.sample],
        ],
      ],
      datasource: [
        [
          i ? '这个源的数采目标是哪一个？' : '当前数据源绑定哪个数采工程？',
          'source-binding',
          'read_source_binding',
          [d.src, d.io],
        ],
        [
          i ? '订阅能收到实时更新吗？' : '那现在能实时订阅吗？',
          'source-subscription',
          'read_source_subscription',
          ['返回 1 行', '实时订阅待验证'],
        ],
      ],
    };
    groups.collection.push([
      i
        ? '请分别查 ' + d.point + ' 的寄存器地址，以及该点最近的实测值。'
        : '查 ' + d.point + ' 对应哪台设备，再查它最近的点值。',
      'multiple',
      'read_point_value',
      [d.device, d.point, appNames.collection, '值 ' + d.sample],
    ]);
    await Promise.all(
      Object.entries(groups).map(async ([kind, cases]) => {
        const { id, chatId } = await api('plans', { title: '开发回归 ' + kind });
        if (kind === 'collection') {
          const c = context(kind),
            dep = { ...c, runtimeApp: kind, runtimeNode: 'node' };
          db.prepare(
            'INSERT INTO handoff_observations(plan,step,signature,at,context,dependencies,receipt) VALUES(?,?,?,?,?,?,?)',
          ).run(
            id,
            'monitor',
            'fixture',
            starts,
            JSON.stringify(c),
            JSON.stringify([dep]),
            JSON.stringify({
              project: ids.collection,
              point: d.point,
              detail:
                appNames.collection +
                ' · ' +
                d.point +
                ' · 值 ' +
                d.sample +
                ' · 质量 Good · 源时间 ' +
                starts,
            }),
          );
        }
        if (kind === 'datasource') {
          const c = { kind: 'request', projectId: ids.calculation, object: 'read', dirty: false };
          const cap = await api('connection-captures/begin', {
            chatId,
            context: c,
            alias: 'Input',
            mode: 'runtime',
            appId: 'calculation',
          });
          await api('connection-captures/finish', {
            chatId,
            ticket: cap.ticket,
            observation: {
              url: cap.urls[0],
              type: 'normal',
              at: new Date(cap.start).toISOString(),
              method: 'POST',
              status: 200,
              output: { connectionRead: { alias: 'Input', code: 0, rows: [{ value: d.sample }] } },
            },
          });
        }
        for (const [n, [question, intent, tool, must]] of cases.entries()) {
          const requestId = randomUUID();
          await api('chats/' + chatId + '/turns', {
            requestId,
            question,
            context: context(kind),
            intent: 'ask',
          });
          await api('runs/' + requestId + '/events');
          const r = db.prepare('SELECT status,answer,answer_source FROM runs WHERE id=?').get(requestId);
          const source = JSON.parse(r.answer_source);
          const expectedObject = {
            alarm: d.point,
            collection: d.point,
            calculation: n === 0 ? d.variable : n === 2 ? d.script : undefined,
            datasource: d.src,
          }[kind];
          const multipart = intent === 'multiple';
          const score = {
            intent: multipart
              ? source.parts?.map((p) => p.delivery).join(',') === 'collection-point,point-value'
              : source.delivery === intent,
            object: expectedObject === undefined || r.answer.includes(expectedObject),
            evidence:
              (source.basis?.includes(tool) ?? false) &&
              (!multipart || source.basis?.includes('inspect_collection_setup')),
            delivery: r.status === 'done' && must.every((text) => r.answer.includes(text)),
          };
          rows.push({
            variant: i + 1,
            project: ids[kind],
            n: n + 1,
            question,
            expected: { intent, tool, must },
            source,
            answer: r.answer,
            status: r.status,
            score,
          });
          writeFileSync(out, JSON.stringify(rows, null, 2) + '\n');
          console.log(i + 1, kind, n + 1, r.status, source.delivery, JSON.stringify(score));
        }
      }),
    );
  } finally {
    service.kill();
    db?.close();
    center.close();
    app.close();
    await once(service, 'exit');
    rmSync(dir, { recursive: true, force: true });
  }
}
for (const [i, d] of datasets.entries()) await trial(d, i);
// end
