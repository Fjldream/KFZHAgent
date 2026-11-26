// modified by jinlong.feng at 2026-11-24 KF半成品方案接手
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Store } from './store.ts';
import { HttpError, identifier, type Context, type Evidence } from './shared.ts';
import {
  entryProject,
  inspectCatalog,
  labels,
  locator,
  optionalRead,
  project,
  readRoster,
  recommend,
  roles,
  type Member,
  type Reader,
  type Role,
} from './handoff-catalog.ts';
// modified by jinlong.feng at 2026-11-24 KF方案多工程清单
import { observationScope, progress, type Focus, type Step } from './handoff-progress.ts';
// end
import { existingReceipts } from './handoff-receipts.ts';
import { scriptProgress } from './handoff-scripts.ts';
import { stamp } from './connection-receipts.ts';

export function installHandoff(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS plan_handoffs(
    plan TEXT PRIMARY KEY REFERENCES plans(id),version INTEGER NOT NULL,members TEXT NOT NULL,extras TEXT NOT NULL,focus TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS handoff_observations(
    id INTEGER PRIMARY KEY,plan TEXT NOT NULL REFERENCES plans(id),step TEXT NOT NULL,signature TEXT NOT NULL,
    at TEXT NOT NULL,context TEXT NOT NULL,dependencies TEXT NOT NULL,receipt TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS handoff_observation_step ON handoff_observations(plan,step,id);`);
}
function readState(store: Store, owner: string, plan: string) {
  store.plan(owner, plan);
  const row = store.db.prepare('SELECT * FROM plan_handoffs WHERE plan=?').get(plan);
  return {
    version: Number(row?.version ?? 0),
    members: JSON.parse(String(row?.members ?? '[]')) as Member[],
    extras: JSON.parse(String(row?.extras ?? '[]')) as Member[],
    focus: JSON.parse(String(row?.focus ?? '{}')) as Focus,
  };
}
class HandoffChanged extends HttpError {
  constructor() {
    super(409, '方案或核对结果已更新，请重新读取后再确认。');
  }
}
const conflict = () => new HandoffChanged();
type Permit = (row: any) => Promise<boolean>;
type Input = {
  context: Context;
  action: string;
  version?: number;
  // modified by jinlong.feng at 2026-11-24 KF方案多工程清单
  members?: Partial<Record<Role, string | string[]>>;
  inspectProject?: { kind: Role; projectId: string };
  // end
  roster?: string;
  point?: string;
  output?: string;
  appId?: string;
  chatId?: string;
  ack?: string;
  signature?: string;
};
export async function handoff(
  reader: Reader,
  store: Store,
  owner: string,
  token: string,
  plan: string,
  input: Input,
  permitted: Permit,
) {
  const inspect = () => inspectHandoff(reader, store, owner, token, plan, input, permitted);
  try {
    return await inspect();
  } catch (e) {
    if (input.action === 'status' && e instanceof HandoffChanged) return inspect();
    throw e;
  }
}
async function inspectHandoff(
  reader: Reader,
  store: Store,
  owner: string,
  token: string,
  plan: string,
  input: Input,
  permitted: Permit,
) {
  const { action, context: entry } = input;
  const state = readState(store, owner, plan);
  const seed = entryProject(entry);
  if (!seed) throw new HttpError(400, '请先选择要接手的工程');
  await reader.require(token, entry);
  const all = [...state.members, ...state.extras];
  const inside = all.some((m) => locator(m) === locator(seed));
  if (action === 'status' && (!state.version || !inside))
    return { version: state.version, membership: state.version ? 'outside' : 'new' };
  if (action === 'bridge' && store.chat(owner, identifier(input.chatId)).plan !== plan)
    throw new HttpError(403, '对话不属于当前个人方案');
  const writes = ['confirm', 'include', 'focus', 'ack', 'bridge'].includes(action);
  if (writes && input.version !== state.version) throw conflict();
  if (['focus', 'ack', 'bridge'].includes(action) && !inside)
    throw new HttpError(409, '请先确认当前工程的方案归属');
  const discover = ['discover', 'confirm', 'include'].includes(action);
  const roster = readRoster(input.roster);
  const previousMembers = [...state.members];
  const before = Number(
    store.db.prepare('SELECT max(id) AS id FROM handoff_observations WHERE plan=?').get(plan)?.id ?? 0,
  );
  const c = await inspectCatalog(reader, token, entry, all, discover, roster);
  // modified by jinlong.feng at 2026-11-24 KF方案多工程清单
  const review = recommend(c, roster, all);
  // end
  if (action === 'discover' && state.version && !roster.length) {
    for (const row of review.choices) {
      const old = state.members.find((m) => m.kind === row.kind);
      row.selected = old && c.nodes.has(locator(old)) ? old.projectId : '';
      if (!inside && seed.kind === row.kind) row.selected = seed.projectId;
      if (old) row.ambiguous = false;
    }
  }
  if (action === 'discover')
    return {
      // modified by jinlong.feng at 2026-11-24 KF方案多工程清单
      ...review,
      choices: review.choices.map((row) => {
        const saved = row.options.filter((m) => all.some((old) => locator(old) === locator(m)));
        const selectedIds = new Set(saved.map((m) => m.projectId));
        for (const m of row.options) {
          if (m.listed || locator(m) === locator(seed) || (!state.version && m.savedReference))
            selectedIds.add(m.projectId);
        }
        if (!state.version && !selectedIds.size && row.selected) selectedIds.add(row.selected);
        return { ...row, selectedIds: [...selectedIds] };
      }),
      version: state.version,
      membership: inside ? 'inside' : state.version ? 'outside' : 'new',
      locked: [...new Set(all.filter((m) => !c.nodes.has(locator(m))).map((m) => m.kind))],
      // end
    };
  if (action === 'confirm') {
    // modified by jinlong.feng at 2026-11-24 KF方案多工程清单
    const selected: Member[] = [];
    const additional: Member[] = [];
    for (const kind of roles) {
      const inputIds = input.members?.[kind];
      if (typeof inputIds !== 'string' && !Array.isArray(inputIds))
        throw new HttpError(400, '请提交四类工程清单，未选择的类型可留空');
      const ids = Array.isArray(inputIds) ? inputIds : inputIds ? [inputIds] : [];
      const chosen = new Map<string, Member>();
      for (const id of ids) {
        const member = c.nodes.get(locator({ kind, projectId: identifier(id) }));
        if (!member) throw new HttpError(403, '候选已不可读或目录已变化');
        chosen.set(member.projectId, member);
      }
      const old = state.members.find((m) => m.kind === kind);
      const firstChecked = chosen.values().next().value;
      for (const member of all.filter((m) => m.kind === kind)) {
        if (!c.nodes.has(locator(member)) || (!Array.isArray(inputIds) && state.extras.includes(member)))
          chosen.set(member.projectId, member);
      }
      const active = Array.isArray(inputIds) && old && chosen.has(old.projectId)
        ? chosen.get(old.projectId) : firstChecked ?? chosen.values().next().value;
      if (active) {
        selected.push(active);
        chosen.delete(active.projectId);
        additional.push(...chosen.values());
      }
    }
    if (![...selected, ...additional].some((m) => locator(m) === locator(seed)))
      throw new HttpError(409, '工程清单需要包含当前打开的工程');
    state.members = selected;
    state.extras = additional;
    // end
  } else if (action === 'include' && !inside) {
    const m = c.nodes.get(locator(seed))!;
    if (!state.members.some((p) => p.kind === m.kind)) state.members.push(m);
    else state.extras.push(m);
  } else if (!['status', 'focus', 'ack', 'bridge'].includes(action)) throw new HttpError(400, '未知接手操作');
  // modified by jinlong.feng at 2026-11-24 KF方案多工程清单
  if (action === 'focus' && input.inspectProject) {
    const target = state.extras.find((m) => locator(m) === locator(input.inspectProject!));
    if (!target || !c.nodes.has(locator(target))) throw conflict();
    const previous = state.members.find((m) => m.kind === target.kind);
    state.members = [...state.members.filter((m) => m.kind !== target.kind), target];
    state.extras = state.extras.filter((m) => locator(m) !== locator(target));
    if (previous) state.extras.push(previous);
  }
  const changedRole = (kind: Role) =>
    previousMembers.find((m) => m.kind === kind)?.projectId !== state.members.find((m) => m.kind === kind)?.projectId;
  if (changedRole('collection')) {
    delete state.focus.point;
    delete state.focus.output;
  }
  if (state.focus.app && changedRole(state.focus.app.kind)) delete state.focus.app;
  // end
  const visible = state.members.filter((m) => c.nodes.has(locator(m)));
  const extras = state.extras.filter((m) => c.nodes.has(locator(m)));
  const snapshots = await Promise.all(
    visible.map(async (m) => {
      const available = await optionalRead(() => reader.runtimeAccess(token, project(m.kind, m.projectId)));
      return (available ?? []).map((a) => ({ ...a, kind: m.kind, projectId: m.projectId }));
    }),
  );
  const apps = snapshots.flat();
  // modified by jinlong.feng at 2026-11-24 KF方案多工程清单
  if (action === 'focus' && !input.inspectProject) {
  // end
    const p = progress(c, state.members, state.focus);
    for (const [field, access] of [
      ['point', 'read'],
      ['output', 'write'],
    ] as const) {
      if (typeof input[field] !== 'string' || input[field]!.length > 160)
        throw new HttpError(400, '点名无效');
      if (input[field] && p.points.filter((row) => row.name === input[field]).length !== 1) throw conflict();
      if (input[field] && !p.points.find((row) => row.name === input[field])?.[access]) throw conflict();
      state.focus[field] = input[field] || undefined;
    }
    const app = apps.find((a) => a.appId === input.appId);
    if (input.appId && !app) throw new HttpError(403, '当前实例不可用');
    state.focus.app = app && {
      kind: app.kind,
      projectId: app.projectId,
      appId: app.appId,
      nodeId: app.nodeId,
    };
  }
  const result = progress(c, state.members, state.focus);
  if (action === 'confirm' && !state.focus.point) {
    const selected =
      seed.kind === 'alarm' && entry.object
        ? result.alarmLinks.flatMap((l) => l.mapped).find((p) => p.id === entry.object)?.tag
        : undefined;
    state.focus.point = selected || result.point || undefined;
    if (selected) Object.assign(result, progress(c, state.members, state.focus));
  }
  const app = apps.find(
    (a) =>
      a.appId === state.focus.app?.appId &&
      a.projectId === state.focus.app?.projectId &&
      a.nodeId === state.focus.app?.nodeId,
  );
  const historyRows = store.db
    .prepare('SELECT * FROM handoff_observations WHERE plan=? ORDER BY id DESC')
    .all(plan);
  const history = [];
  const latest = new Map<string, (typeof historyRows)[number]>();
  for (const row of historyRows) {
    // modified by jinlong.feng at 2026-11-24 KF方案多工程清单
    const step = result.steps.find((s) => s.key === row.step);
    if (step && !latest.has(step.key)) {
      const saved = JSON.parse(String(row.receipt));
      const scope = saved.scopeId ?? observationScope(step.roles, [
        JSON.parse(String(row.context)), ...JSON.parse(String(row.dependencies)),
      ]);
      if (scope === step.scopeId) latest.set(step.key, row);
    }
    // end
    if (history.length < 48 && (await permitted(row)))
      history.push({ id: row.id, at: row.at, ...JSON.parse(String(row.receipt)) });
  }
  const observations: { step: Step; review: boolean; epoch: number }[] = [];
  const steps = result.steps.map((step) => {
    const prior = latest.get(step.key);
    const changed = prior && prior.signature !== step.signature;
    const seen = prior && JSON.parse(String(prior.receipt));
    let reviewNeeded = !!(changed ? seen.state === '已回读' || seen.review : seen?.review);
    if (action === 'ack' && input.ack === step.key) {
      if (input.signature !== step.signature || step.state !== '已回读') throw conflict();
      reviewNeeded = false;
    }
    const epoch = Number(seen?.epoch ?? 0) + (!prior || changed ? 1 : 0);
    if (!prior || changed || reviewNeeded !== seen.review)
      observations.push({ step, review: reviewNeeded, epoch });
    return { ...step, epoch, status: reviewNeeded ? '待复核' : step.state, review: reviewNeeded };
  });
  const runtimeReceipts = await existingReceipts(store, plan, result, permitted);
  const output = state.focus.output && result.points.find((p) => p.name === state.focus.output && p.write);
  const usable =
    result.exact &&
    result.calcLinks.length > 0 &&
    (!state.focus.output || !!output) &&
    !steps.some((s) => ['upstream', 'calculation', 'point'].includes(s.key) && s.status !== '已回读');
  const uses = usable
    ? [
        { sourceId: result.source!.projectId, point: result.point, direction: 'read' },
        ...(output ? [{ sourceId: result.source!.projectId, point: output.name, direction: 'write' }] : []),
      ]
    : [];
  const flow = { projects: visible.map((m) => project(m.kind, m.projectId)), uses };
  const bridgeKey = stamp([
    result.calc?.projectId,
    uses,
    steps
      .filter((s) => ['upstream', 'calculation', 'point'].includes(s.key))
      .map((s) => [s.signature, s.epoch]),
  ]);
  const calcStatus = await scriptProgress(reader, store, plan, token, result.calc, app, permitted, bridgeKey);
  const next = steps.find((s) => s.status !== '已回读');
  const target =
    state.focus.output && !output && result.io
      ? '到 ' + result.io.name + ' 核对写回点 ' + state.focus.output + ' 的当前名称和写权限，再保存核对目标。'
      : next
        ? next.review && next.state === '已回读'
          ? '核对变更后的 ' + next.detail + '，确认本跳回读。'
          : next.next
        : !output
          ? '到计算工程 ' + result.calc?.name + ' 核对写回点或数据词典变量，打开计算助手确认读写口径。'
          : '到计算工程 ' + result.calc?.name + ' 继续核对读写口径，按目标 App 取得业务回执。';
  const canBridge = usable && seed.kind === 'calculation' && seed.projectId === result.calc?.projectId;
  if (action === 'bridge' && !canBridge)
    // modified by jinlong.feng at 2026-11-24 KF方案多工程清单
    throw new HttpError(409, '请在当前核对的计算工程打开助手，核实实时源、数采工程和唯一可读输入点后继续。');
    // end
  for (const m of [...visible, ...extras]) await reader.require(token, project(m.kind, m.projectId));
  await reader.require(token, entry);
  if (
    app &&
    !(await permitted({
      context: JSON.stringify(project(app.kind, app.projectId)),
      dependencies: JSON.stringify([
        { ...project(app.kind, app.projectId), runtimeApp: app.appId, runtimeNode: app.nodeId },
      ]),
    }))
  )
    throw conflict();
  store.transaction(() => {
    if (
      readState(store, owner, plan).version !== state.version ||
      before !==
        Number(
          store.db.prepare('SELECT max(id) AS id FROM handoff_observations WHERE plan=?').get(plan)?.id ?? 0,
        )
    )
      throw conflict();
    const pinPoint = action === 'status' && !state.focus.point && result.exact;
    if (pinPoint) state.focus.point = result.point;
    if (pinPoint || ['confirm', 'include', 'focus'].includes(action)) {
      state.version++;
      store.db
        .prepare(
          'INSERT INTO plan_handoffs VALUES(?,?,?,?,?) ON CONFLICT(plan) DO UPDATE SET version=excluded.version,members=excluded.members,extras=excluded.extras,focus=excluded.focus',
        )
        .run(
          plan,
          state.version,
          JSON.stringify(state.members),
          JSON.stringify(state.extras),
          JSON.stringify(state.focus),
        );
    }
    if (action === 'confirm' || action === 'include') {
      const after = [...state.members, ...state.extras];
      const changes = [
        ...after.filter((m) => !all.some((old) => locator(old) === locator(m))),
        ...all.filter((old) => !after.some((m) => locator(old) === locator(m))),
      ];
      if (changes.length || stamp(previousMembers.map(locator)) !== stamp(state.members.map(locator))) {
        store.db.prepare('UPDATE plans SET revision=revision+1 WHERE id=? AND owner=?').run(plan, owner);
        for (const m of changes) {
          const added = after.some((p) => locator(p) === locator(m));
          const receipt = {
            key: 'member-' + m.kind,
            title: labels[m.kind] + '工程归属',
            state: added ? '已确认' : '已移出',
            detail: m.name + '（' + m.projectId + '）',
          };
          store.db
            .prepare(
              'INSERT INTO handoff_observations(plan,step,signature,at,context,dependencies,receipt) VALUES(?,?,?,?,?,?,?)',
            )
            .run(
              plan,
              receipt.key,
              stamp(receipt),
              new Date().toISOString(),
              JSON.stringify(project(m.kind, m.projectId)),
              '[]',
              JSON.stringify(receipt),
            );
        }
      }
    }
    const observedAt = new Date().toISOString();
    for (const { step, review, epoch } of observations) {
      const [ctx, ...deps] = step.dependencies;
      const saved = store.db
        .prepare(
          'INSERT INTO handoff_observations(plan,step,signature,at,context,dependencies,receipt) VALUES(?,?,?,?,?,?,?)',
        )
        .run(
          plan,
          step.key,
          step.signature,
          observedAt,
          JSON.stringify(ctx ?? entry),
          JSON.stringify(deps),
          JSON.stringify({
            key: step.key,
            title: step.title,
            state: step.state,
            detail: step.detail,
            review,
            epoch,
            // modified by jinlong.feng at 2026-11-24 KF方案多工程清单
            scopeId: step.scopeId,
            // end
          }),
        );
      history.unshift({
        id: Number(saved.lastInsertRowid),
        at: observedAt,
        key: step.key,
        title: step.title,
        state: step.state,
        detail: step.detail,
      });
    }
  });
  const runId = action === 'bridge' ? randomUUID() : undefined;
  if (runId) {
    const chat = identifier(input.chatId);
    if (store.chat(owner, chat).plan !== plan) throw new HttpError(403, '对话与当前个人方案不一致');
    const answer =
      flow.uses
        .map(
          (u) => (u.direction === 'read' ? '输入' : '写回') + ' · ' + result.source!.name + ' / ' + u.point,
        )
        .join('\n') + '\n在本段对话说明计算需求。数据词典、六类 JS 和目标 App 回执沿用计算助手。';
    const evidence: Evidence = {
      scope: 'solution',
      handoffKey: bridgeKey,
      id: runId,
      at: new Date().toISOString(),
      layer: 'saved',
      title: '方案计算交接',
      facts: [{ label: '已回读的引用', value: answer }],
      references: [],
      gaps: [],
    };
    store.start(owner, chat, runId, '将方案已核对的读写目标交给计算助手', entry, 'lookup');
    store.db
      .prepare('UPDATE runs SET dependencies=? WHERE id=?')
      .run(JSON.stringify(flow.projects.filter((m) => m.kind !== 'alarm')), runId);
    store.finish(runId, 'done', answer, evidence);
  }
  return {
    version: state.version,
    membership: 'inside',
    members: visible,
    extras,
    // modified by jinlong.feng at 2026-11-24 KF方案多工程清单
    locked: [...new Set([...state.members, ...state.extras].filter((m) => !c.nodes.has(locator(m))).map((m) => m.kind))],
    // end
    steps,
    history,
    next: target,
    point: result.io ? result.point : '',
    output: result.io ? state.focus.output : undefined,
    points: result.points,
    apps,
    app,
    appPending: !!state.focus.app && !app,
    calcStatus,
    runtimeReceipts,
    subscription: '待实测',
    flow,
    bridgeKey,
    runId,
    canBridge,
  };
}
// end
