import type { Edge, Node } from 'reactflow';

import type { CommunicationMode, FlowNodeData } from '../../types/flow';
import type { ValidationResult } from '../../types/validation';

import { hasLoop } from './graphUtils';

const VIMA_HW_ID = 'MVTFC1-0448-00';
const VIMA_PC_ID = 'MELSOFT-VIMA';

/**
 * マスタ局として使用可能な機器の接続可否（スプレッドシート判定）
 * ok: ◎ マニュアル記載 / warning: 〇・△・？ 確定しない / deny: × 不可
 * ローカル局・リモート局はClass Bであることのみチェックする
 */
const VIMA_MASTER_JUDGMENT: Record<string, 'ok' | 'warning' | 'deny'> = {
  RD78G4: 'ok',
  RD78G8: 'ok',
  RD78G16: 'ok',
  RD78G32: 'ok',
  RD78G64: 'ok',
  RD78GHV: 'ok',
  RD78GHW: 'ok',
  'MXR300-16': 'ok',
  'MXR300-32': 'ok',
  'MXR300-64': 'ok',
  'MXR500-128': 'ok',
  'MXR500-256': 'ok',
  'RJ71GN11-T2': 'warning',
  'RJ71GN11-SX': 'warning',
  'RJ71GN11-EIP(T+E)': 'warning',
  'FX5-CCLGN-MS': 'warning',
  'NZ81GN11-T2': 'warning',
  'NZ81GN11-SX': 'deny',
  'MXF100-8-N32': 'deny',
  'MXF100-8-P32': 'deny',
  'MXF100-16-N32': 'deny',
  'MXF100-16-P32': 'deny',
  'FX5-40SSC-G': 'deny',
  'FX5-80SSC-G': 'deny',
};

const isVimaPc = (node: Node<FlowNodeData>) => node.data.label === VIMA_PC_ID;
const isVimaHw = (node: Node<FlowNodeData>) => node.data.label === VIMA_HW_ID;
const isSwitch = (node: Node<FlowNodeData>) => node.data.stationType?.startsWith('switch') ?? false;
const isClassA = (node: Node<FlowNodeData>) =>
  node.data.deviceClass === 'A' || node.data.stationType === 'switch-classA';

function neighborIds(nodeId: string, edges: Edge[]): string[] {
  return edges
    .filter(e => e.source === nodeId || e.target === nodeId)
    .map(e => (e.source === nodeId ? e.target : e.source));
}

const GENERIC_MASTER_LABEL = '汎用マスタ局';
const GENERIC_MASTER_MAX_STATIONS = 121;
const GENERIC_MASTER_PORT_RANGE = { min: 1, max: 2 };

const isGenericMaster = (node: Node<FlowNodeData>) =>
  node.data.stationType === 'master' && node.data.label === GENERIC_MASTER_LABEL;

/** 汎用マスタ局: 表の判定ではなく、最大接続局数・ポート数の範囲で判定 */
function checkGenericMaster(node: Node<FlowNodeData>): ValidationResult[] {
  const results: ValidationResult[] = [];
  const { maxStations, portCount } = node.data;

  if (maxStations === undefined) {
    results.push({
      id: `vima-generic-maxstations-unset-${node.id}`,
      severity: 'warning',
      status: 'ALLOW_PENDING',
      message: `汎用マスタ局の最大接続局数が未設定です（1～${GENERIC_MASTER_MAX_STATIONS}局の範囲で設定してください）。`,
      nodeIds: [node.id],
    });
  } else if (maxStations < 1 || maxStations > GENERIC_MASTER_MAX_STATIONS) {
    results.push({
      id: `vima-generic-maxstations-range-${node.id}`,
      severity: 'error',
      status: 'DENY',
      message: `汎用マスタ局の最大接続局数（${maxStations}）がMELSOFT-VIMAの対象範囲（1～${GENERIC_MASTER_MAX_STATIONS}局）外です。`,
      nodeIds: [node.id],
    });
  }

  if (
    portCount !== undefined &&
    (portCount < GENERIC_MASTER_PORT_RANGE.min || portCount > GENERIC_MASTER_PORT_RANGE.max)
  ) {
    results.push({
      id: `vima-generic-ports-range-${node.id}`,
      severity: 'error',
      status: 'DENY',
      message: `汎用マスタ局のポート数（${portCount}）がMELSOFT-VIMAの対象範囲（${GENERIC_MASTER_PORT_RANGE.min}～${GENERIC_MASTER_PORT_RANGE.max}）外です。`,
      nodeIds: [node.id],
    });
  }

  return results;
}

/** マスタ局の接続可否（スプレッドシート判定）と、ファームウェア要件 */
function checkMasterJudgment(node: Node<FlowNodeData>): ValidationResult[] {
  const label = node.data.label;
  if (node.data.stationType !== 'master') return [];

  const level = VIMA_MASTER_JUDGMENT[label];

  if (level === undefined) {
    return [{
      id: `vima-master-unsupported-${node.id}`,
      severity: 'error',
      status: 'DENY',
      message: `マスタ局 ${label} はMELSOFT-VIMAのオンライン収集に対応していません。`,
      nodeIds: [node.id],
    }];
  }

  if (level === 'deny') {
    return [{
      id: `vima-master-denied-${node.id}`,
      severity: 'error',
      status: 'DENY',
      message: `マスタ局 ${label} はMELSOFT-VIMAとの接続に対応していません。`,
      nodeIds: [node.id],
    }];
  }

  const results: ValidationResult[] = [];

  if (level === 'warning') {
    results.push({
      id: `vima-master-uncertain-${node.id}`,
      severity: 'warning',
      status: 'ALLOW_PENDING',
      message: `マスタ局 ${label} はMELSOFT-VIMAとの接続可否が確定していません。動作しない可能性があります。`,
      nodeIds: [node.id],
    });
  }

  return results;
}

/**
 * MELSOFT-VIMAの構成依存関係・TSN接続制約をチェック（オンライン収集構成が対象）
 * 根拠: 導入ガイド 2.1, 3.2〜3.5 / ユーザーズマニュアル 8.1.2, 8.2.2, 9.3
 */
export function checkVimaDependency(
  nodes: Node<FlowNodeData>[],
  edges: Edge[] = [],
  communicationMode: CommunicationMode = 'unicast'
): ValidationResult[] {
  const hardwareNodes = nodes.filter(isVimaHw);
  const vimaNodes = nodes.filter(isVimaPc);

  if (vimaNodes.length === 0) {
    if (hardwareNodes.length > 0) {
      return [{
        id: 'vima-software-missing',
        severity: 'warning',
        status: 'ALLOW',
        message:
          'MVTFC1-0448-00が配置されていますが、MELSOFT-VIMA導入済みPCがありません。',
        nodeIds: hardwareNodes.map(node => node.id),
      }];
    }
    return [];
  }

  const results: ValidationResult[] = [];
  const vimaIds = vimaNodes.map(node => node.id);

  if (hardwareNodes.length === 0) {
    results.push({
      id: 'vima-hardware-required',
      severity: 'error',
      status: 'DENY',
      message: 'MELSOFT-VIMAのオンライン収集にはMVTFC1-0448-00が必要です。',
      nodeIds: vimaIds,
    });
  }

  if (vimaNodes.length > 1) {
    results.push({
      id: 'vima-single-instance',
      severity: 'error',
      status: 'DENY',
      message: `MELSOFT-VIMAは同一ネットワークに1台のみ接続できます（現在${vimaNodes.length}台）。`,
      nodeIds: vimaIds,
    });
  }

  const masterNode = nodes.find(n => n.data.stationType === 'master');

  for (const node of nodes) {
    if (isVimaPc(node) || isVimaHw(node)) continue;
    results.push(...(isGenericMaster(node) ? checkGenericMaster(node) : checkMasterJudgment(node)));
  }

  if (communicationMode !== 'multicast') {
    results.push({
      id: 'vima-multicast-required',
      severity: 'error',
      status: 'DENY',
      message: 'MELSOFT-VIMAを使用する場合、通信モードをマルチキャストに設定してください（マスタ局はマルチキャストのみ対応）。',
      nodeIds: [...vimaIds, ...(masterNode ? [masterNode.id] : [])],
    });
  }

  const speed100M = nodes.filter(n => n.data.speed === '100M');
  if (speed100M.length > 0) {
    results.push({
      id: 'vima-1g-only',
      severity: 'error',
      status: 'DENY',
      message: `MELSOFT-VIMAを含む構成は1Gbpsのみ対応です。100Mbpsの機器・設定が含まれています（${speed100M.map(n => n.data.label).join(', ')}）。`,
      nodeIds: speed100M.map(n => n.id),
    });
  }

  const classANodes = nodes.filter(n => !isVimaPc(n) && isClassA(n));
  if (classANodes.length > 0) {
    results.push({
      id: 'vima-class-b-only',
      severity: 'error',
      status: 'DENY',
      message: `MELSOFT-VIMAを含む構成はCC-Link IE TSN Class Bのみ対応です。Class Aの機器・スイッチが含まれています（${classANodes.map(n => n.data.label).join(', ')}）。`,
      nodeIds: classANodes.map(n => n.id),
    });
  }

  if (hasLoop(nodes, edges)) {
    results.push({
      id: 'vima-ring-unsupported',
      severity: 'error',
      status: 'DENY',
      message: 'MELSOFT-VIMAはリング構成に対応していません。TSNデータを収集できません。',
      nodeIds: vimaIds,
    });
  }

  const relayVima = vimaNodes.filter(n => neighborIds(n.id, edges).length > 1);
  if (relayVima.length > 0) {
    results.push({
      id: 'vima-terminal-only',
      severity: 'error',
      status: 'DENY',
      message: 'MELSOFT-VIMAはネットワークの終端（ライン・混在構成）またはスイッチの空きポートに接続してください。中継ノードとして使用できません。',
      nodeIds: relayVima.map(n => n.id),
    });
  }

  const vimaSwitches = nodes.filter(
    n => isSwitch(n) && neighborIds(n.id, edges).some(id => vimaIds.includes(id))
  );
  for (const sw of vimaSwitches) {
    const neighbors = neighborIds(sw.id, edges)
      .filter(id => !vimaIds.includes(id))
      .map(id => nodes.find(n => n.id === id))
      .filter((n): n is Node<FlowNodeData> => n !== undefined);

    const classANeighbors = neighbors.filter(isClassA);
    if (classANeighbors.length > 0) {
      results.push({
        id: `vima-switch-classA-${sw.id}`,
        severity: 'error',
        status: 'DENY',
        message: `MELSOFT-VIMAを接続したスイッチ（${sw.data.label}）にClass Aの機器を接続することはできません。`,
        nodeIds: [sw.id, ...classANeighbors.map(n => n.id)],
      });
    }

    const ethernetNeighbors = neighbors.filter(n => n.data.stationType === 'ethernet-device');
    if (ethernetNeighbors.length > 0) {
      results.push({
        id: `vima-switch-ethernet-${sw.id}`,
        severity: 'error',
        status: 'DENY',
        message: `MELSOFT-VIMAを接続したスイッチ（${sw.data.label}）に一般のEthernet機器を接続することはできません。`,
        nodeIds: [sw.id, ...ethernetNeighbors.map(n => n.id)],
      });
    }
  }

  return results;
}