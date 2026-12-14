// SPDX-License-Identifier: Apache-2.0
/// <reference types="vite/client" />

import { nanoid } from 'nanoid';
import type { Edge, Node } from 'reactflow';

import type { CspDeviceSummary } from '../types/csp';
import type { CommunicationMode, FlowNodeData, FlowSerializable } from '../types/flow';

import { detectTopology } from './autoLayout';
import { canChangeClass, getLocalRemoteDevice, getMasterDevice } from './deviceDefaults';
import { normalizeLegacyGenericModelName } from './genericDevice';
import { isMXR } from './mxrSupport';
import { getPortType } from './portTypeDict';

// CSP+ インデックスに無いマスタ局専用機器・汎用局は、パレットと同じ public/devices の画像を使う。
const paletteOnlyImagePattern = /^(MXF\d|RD78G|FX5-\d+SSC-G$|generic-(master|local|remote)$)/;

const getImageUrl = (deviceId: string, profile: CspDeviceSummary | undefined) => {
  const image = profile?.image ?? (paletteOnlyImagePattern.test(deviceId) ? `devices/${deviceId}.bmp` : undefined);
  return image ? import.meta.env.BASE_URL + image : undefined;
};

const linkDevices = [
  // RX/RY/RWr/RWw はマスタ局から見た方向。CSP+ の送信点数が RX/RWr に対応する。
  { name: 'RX', unit: 16, profileField: 's_b_defaultSize' },
  { name: 'RY', unit: 16, profileField: 'r_b_defaultSize' },
  { name: 'RWr', unit: 4, profileField: 's_w_defaultSize' },
  { name: 'RWw', unit: 4, profileField: 'r_w_defaultSize' },
  { name: 'LB', unit: 16, profileField: null },
  { name: 'LW', unit: 1, profileField: null }
] as const;

const columns = [
  ['No', '', '台数'],
  ['ObjectN', '', 'オブジェクト名'],
  ['ModelN', '', '形名'],
  ['STA#', '', '局番'],
  ['STAType', '', '局種別'],
  ['MotionControlSTA', '', 'モーション管理局'],
  ['NetworkLabel', '', 'ネットワークラベル'],
  ...linkDevices.flatMap(({ name, unit }) => {
    const group = `${name}設定(${unit}点単位)`;
    return [
      [`${name}_P`, group, '点数(10進数)'],
      [`${name}_S`, group, '先頭(16進数)'],
      [`${name}_E`, group, '最終(16進数)']
    ] as const;
  }),
  ['AutoParam', 'パラメータ自動設定', ''],
  ['AutoParamDetail', 'パラメータ自動設定', ''],
  ['PDOMapping', '', 'PDOマッピング設定'],
  ['IPAddress', '', 'IPアドレス(10進数)'],
  ['SubnetMask', '', 'サブネットマスク(10進数)'],
  ['DefaultGateway', '', 'デフォルトゲートウェイ(10進数)'],
  ['Reserved/ErrInvalidSTA', '', '予約/エラー無効局'],
  ['NetworkSynchronousCOM', '', 'ネットワーク同期通信設定'],
  ['COMPeriod_RXRYRWrRWw', '通信周期設定', 'RX/RY/RWr/RWw'],
  ['COMPeriod_LBLW', '通信周期設定', 'LB/LW'],
  ['Alias', '局情報', '機器名'],
  ['Comment', '局情報', 'コメント'],
  ['STA-SpecificMode', '局情報', '局固有モード設定'],
  ['CC-LinkIETSNClass', '', 'CC-Link IE TSN Class'],
  ['CyclicTransmissionDistribution', '', 'サイクリック伝送分散設定']
] as const;

type ColumnId = (typeof columns)[number][0];

// GX Works3はマスタ局の機種で列構成が変わる（MXRはモーション管理局の代わりにネットワークラベル、末尾に分散設定）。
const mxrOnlyColumns: readonly ColumnId[] = ['NetworkLabel', 'CyclicTransmissionDistribution'];
const nonMxrOnlyColumns: readonly ColumnId[] = ['MotionControlSTA'];

type StationRow = Partial<Record<ColumnId, string | number>>;

const cycleLabels = { LOW: '低速周期', BASIC: '基本周期', MID: '中速周期' } as const;
const stationTypeLabels = { master: 'マスタ局', local: 'ローカル局', remote: 'リモート局' } as const;
const modeLabels = {
  unicast: 'オンライン(ユニキャストモード)',
  multicast: 'オンライン(マルチキャストモード)'
} as const;
const classPrefix = 'CC-Link IE TSN Class ';

const genericStationModels = { local: '汎用ローカル局', remote: '汎用リモート局' } as const;

function getModelName(data: FlowNodeData) {
  const stationType = data.stationType;
  const isLocalOrRemote = stationType === 'local' || stationType === 'remote';
  const name = (data.modelName || (isLocalOrRemote ? data.label : undefined))?.trim();
  if (isLocalOrRemote
    && (name === `generic-${stationType}` || name === genericStationModels[stationType])) {
    return genericStationModels[stationType];
  }
  if (!name || /^generic-|^汎用(?:マスタ|ローカル|リモート)局$|[\t\r\n"]/.test(name)) {
    throw new Error(`${data.label || '局'}: GX Works3で使用する機器の形名が必要です。`);
  }
  return name;
}

function toHex(address: number) {
  return address.toString(16).toUpperCase().padStart(4, '0');
}

function isValidLinkPointCount(count: number, unit: number) {
  return Number.isSafeInteger(count) && count >= 0 && count % unit === 0;
}

export function createGxWorks3Csv(
  flow: { nodes: Node<FlowNodeData>[]; edges: Edge[]; communicationMode?: CommunicationMode },
  profiles: CspDeviceSummary[]
) {
  const masters = flow.nodes.filter(node => node.data?.stationType === 'master');
  if (masters.length !== 1) {
    throw new Error('GX Works3用のCSVを出力するには、マスタ局を1台配置してください。');
  }
  const master = masters[0].data;
  const masterModel = getModelName(master);
  const usedNumbers = new Set<number>();
  const profileByModel = new Map(profiles.map(profile => [profile.modelName, profile]));
  const stations = flow.nodes.flatMap(({ data }) => {
    const stationType = data?.stationType;
    if (stationType !== 'local' && stationType !== 'remote') return [];

    const { stationNumber } = data;
    const model = getModelName(data);
    if (stationNumber == null || !Number.isInteger(stationNumber) || stationNumber < 1 || stationNumber > 253) {
      throw new Error(`${model}: 1～253の局番を設定してください。`);
    }
    if (usedNumbers.has(stationNumber)) {
      throw new Error(`局番 ${stationNumber} が重複しています。`);
    }
    usedNumbers.add(stationNumber);
    const profile = profileByModel.get(model);
    return [{ data, stationType, stationNumber, model, profile }];
  }).sort((a, b) => a.stationNumber - b.stationNumber);

  const stationRows = stations.map(({ data, stationNumber, stationType, model }, index): StationRow => {
    const cycle = data.cycleSetting ? cycleLabels[data.cycleSetting] : '';
    return {
      No: index + 1,
      ObjectN: model,
      ModelN: model,
      'STA#': stationNumber,
      STAType: stationTypeLabels[stationType],
      MotionControlSTA: 0,
      NetworkLabel: 0,
      CyclicTransmissionDistribution: '分散しない',
      'Reserved/ErrInvalidSTA': '設定なし',
      NetworkSynchronousCOM: '同期しない',
      COMPeriod_RXRYRWrRWw: cycle,
      COMPeriod_LBLW: stationType === 'local' ? cycle : '',
      'CC-LinkIETSNClass': data.deviceClass ? classPrefix + data.deviceClass : ''
    };
  });

  for (const { name, unit, profileField } of linkDevices) {
    if (!profileField) continue;

    const points = stations.map(({ profile, stationNumber, model }) => {
      const count = profile?.[profileField];
      if (count !== undefined && !isValidLinkPointCount(count, unit)) {
        throw new Error(`No.${stationNumber} ${model}: ${name}の点数が${unit}点単位ではありません。`);
      }
      return count;
    });
    // 不明な局がある領域では、取り込み後の割付と重複しないようにアドレスを出さない。
    const canAllocate = points.every(count => count !== undefined);
    let address = 0;
    points.forEach((count, index) => {
      if (!count) return;
      const row = stationRows[index];
      row[`${name}_P`] = count;
      if (canAllocate) {
        row[`${name}_S`] = toHex(address);
        address += count;
        row[`${name}_E`] = toHex(address - 1);
      }
    });
  }

  const mxrMaster = isMXR(masterModel);
  const excluded = mxrMaster ? nonMxrOnlyColumns : mxrOnlyColumns;
  const outputColumns = columns.filter(([id]) => !excluded.includes(id));
  const localRow: StationRow = { No: 0, ObjectN: '自局', ModelN: '自局', 'STA#': 0, STAType: stationTypeLabels.master, NetworkLabel: 0 };
  const rows = [
    ['[FunctionN]', 'Exporting a list of stations'],
    ['[OutputType]', 'CSV'],
    ['[Version]', '1', '0'],
    ['[NetworkType]', 'CC-Link IE TSN'],
    ['[MasterStation]', masterModel],
    ['[IPAddressInputFormat]', '10'],
    ['[Language]', 'ja'],
    ['[Mode]', modeLabels[flow.communicationMode === 'multicast' ? 'multicast' : 'unicast']],
    ['[PathMethod]', detectTopology(flow.nodes, flow.edges) === 'RING' ? 'リング' : 'ライン/スター'],
    ['[CyclicTransmissionTime]', 'RX/RY/RWr/RWwと連動'],
    ['[Data]'],
    outputColumns.map(([id]) => `[${id}]`),
    outputColumns.map(([, group]) => group),
    outputColumns.map(([, , label]) => label),
    ...[localRow, ...stationRows].map(row => outputColumns.map(([id]) => row[id] ?? ''))
  ];

  const text = '\uFEFF' + rows.map(row => row.join('\t')).join('\r\n') + '\r\n';
  const bytes = new ArrayBuffer(text.length * 2);
  const view = new DataView(bytes);
  for (let i = 0; i < text.length; i++) {
    view.setUint16(i * 2, text.charCodeAt(i), true);
  }
  return bytes;
}

const requiredImportColumns = [
  'ModelN', 'STA#', 'STAType', 'CC-LinkIETSNClass', 'COMPeriod_RXRYRWrRWw', 'RX_P', 'RWr_P', 'LB_P', 'LW_P'
] satisfies ColumnId[];

export function parseGxWorks3Csv(bytes: ArrayBuffer, profiles: CspDeviceSummary[]) {
  const signature = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (signature[0] !== 0xff || signature[1] !== 0xfe || bytes.byteLength % 2 !== 0) {
    throw new Error('GX Works3の局一覧をUTF-16LE（BOM付き）で出力したCSVを選択してください。');
  }
  const text = new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
  const rows = text.split(/\r\n|\n|\r/).map(line => line.split('\t'));
  const dataIndex = rows.findIndex(row => row.length === 1 && row[0] === '[Data]');
  const metadata = new Map(rows.slice(0, dataIndex).map(([key, value]) => [key, value?.trim()]));
  if (dataIndex === -1 || metadata.get('[FunctionN]') !== 'Exporting a list of stations'
    || metadata.get('[NetworkType]') !== 'CC-Link IE TSN') {
    throw new Error('GX Works3のCC-Link IE TSN局一覧CSVではありません。');
  }

  const masterModelName = metadata.get('[MasterStation]') ?? '';
  const masterModel = getModelName({ label: masterModelName, modelName: masterModelName, stationType: 'master' });
  const mode = metadata.get('[Mode]');
  const communicationMode = (['unicast', 'multicast'] as const).find(value => modeLabels[value] === mode);
  if (!communicationMode) {
    throw new Error(`CSVの通信モードに対応していません: ${mode || '未設定'}`);
  }

  const [header, groups, labels, ...stationRows] = rows.slice(dataIndex + 1);
  const columnIndexes = new Map(header?.map((cell, index) => [cell, index]));
  if (!header || groups?.length !== header.length || labels?.length !== header.length
    || columnIndexes.size !== header.length || requiredImportColumns.some(id => !columnIndexes.has(`[${id}]`))) {
    throw new Error('局一覧の列見出しが不足しているか、形式が正しくありません。');
  }

  const profileByModel = new Map(profiles.map(profile => [profile.modelName, profile]));
  const numbers = new Set<number>();
  const stations: (FlowNodeData & { stationNumber: number })[] = [];
  let skippedExpansionUnits = 0;
  for (const [index, row] of stationRows.entries()) {
    if (row.length === 1 && !row[0].trim()) continue;
    const line = `${dataIndex + index + 5}行目`;
    if (row.length !== header.length) {
      throw new Error(`${line}: 局データの列数が見出しと一致しません。`);
    }

    const cell = (id: ColumnId) => row[columnIndexes.get(`[${id}]`) ?? -1]?.trim() ?? '';
    const modelName = cell('ModelN');
    const typeLabel = cell('STAType');
    const numberText = cell('STA#');
    if (modelName === '汎用増設ユニット' && typeLabel === '-' && numberText === '-') {
      skippedExpansionUnits++;
      continue;
    }

    const stationType = (['master', 'local', 'remote'] as const).find(type => stationTypeLabels[type] === typeLabel);
    if (!stationType) throw new Error(`${line}: 局種別に対応していません: ${typeLabel || '未設定'}`);
    const stationNumber = Number(numberText);
    if (!/^\d+$/.test(numberText) || (stationType === 'master'
      ? stationNumber !== 0
      : stationNumber < 1 || stationNumber > 253)) {
      throw new Error(`${line}: ${stationTypeLabels[stationType]}の局番が不正です: ${numberText || '未設定'}`);
    }
    if (numbers.has(stationNumber)) throw new Error(`${line}: 局番 ${stationNumber} が重複しています。`);
    numbers.add(stationNumber);

    const label = stationType === 'master' ? masterModel : getModelName({ label: modelName, stationType });
    const identification: Pick<FlowNodeData, 'modelName' | 'stationType'> = { modelName: label, stationType };
    normalizeLegacyGenericModelName(identification);
    // チェックツールに無い形名のローカル局/リモート局は、CSVの形名を名称にした汎用局として扱う。
    if (stationType !== 'master' && identification.modelName
      && !profileByModel.has(identification.modelName) && !getLocalRemoteDevice(identification.modelName)) {
      delete identification.modelName;
    }
    const deviceId = identification.modelName ?? `generic-${stationType}`;
    const defaults = stationType === 'master' ? getMasterDevice(deviceId) : getLocalRemoteDevice(deviceId);
    const profile = profileByModel.get(deviceId);

    const classText = cell('CC-LinkIETSNClass');
    const deviceClass = classText === classPrefix + 'A' ? 'A' : classText === classPrefix + 'B' ? 'B' : undefined;
    if (classText && !deviceClass) throw new Error(`${line}: CC-Link IE TSNクラスが不正です: ${classText}`);
    const cycleText = cell('COMPeriod_RXRYRWrRWw');
    const cycleSetting = (['LOW', 'BASIC', 'MID'] as const).find(value => cycleLabels[value] === cycleText);
    if (cycleText && !cycleSetting) throw new Error(`${line}: 通信周期が不正です: ${cycleText}`);

    let cyclicDataBytes: number | undefined;
    for (const { name, unit } of linkDevices) {
      if (name === 'RY' || name === 'RWw') continue;
      const pointsText = cell(`${name}_P`);
      if (!pointsText) continue;
      const points = Number(pointsText);
      if (!/^\d+$/.test(pointsText) || !isValidLinkPointCount(points, unit)) {
        throw new Error(`${line}: ${name}の点数は${unit}点単位の整数で指定してください。`);
      }
      const size = name === 'RX' || name === 'LB' ? points / 8 : points * 2;
      cyclicDataBytes = (cyclicDataBytes ?? 0) + size;
      if (!Number.isSafeInteger(cyclicDataBytes)) throw new Error(`${line}: リンク点数の合計が大きすぎます。`);
    }

    const deviceClassOptions: CspDeviceSummary['classOptions'] = canChangeClass(deviceId) ? ['A', 'B'] : profile?.classOptions;
    const deviceSpeedOptions = profile?.speedOptions;
    const data = {
      ...identification,
      label,
      stationNumber,
      isMaster: stationType === 'master',
      deviceClass: deviceClass ?? defaults?.defaultClass ?? profile?.classDefault ?? 'A',
      deviceClassOptions,
      speed: defaults?.speed ?? (deviceSpeedOptions?.includes('1G') ? '1G' : deviceSpeedOptions?.[0] ?? '1G'),
      deviceSpeedOptions,
      portType: getPortType(identification.modelName),
      imageUrl: getImageUrl(deviceId, profile),
      deviceTypeDetailNormalized: profile?.deviceTypeDetailNormalized,
      axisCount: profile?.axisCount,
      cycleSetting,
      cyclicDataBytes
    };
    stations.push(data);
  }
  if (!numbers.has(0)) throw new Error('局一覧に自局（マスタ局）がありません。');

  const nodes: Node<FlowNodeData>[] = stations.sort((a, b) => a.stationNumber - b.stationNumber)
    .map((data, index) => ({
      id: nanoid(),
      type: 'deviceClass',
      data,
      position: { x: 50 + (index % 3) * 230, y: 50 + Math.floor(index / 3) * 100 }
    }));
  const flow: FlowSerializable = { nodes, edges: [], version: 1, updatedAt: new Date().toISOString(), communicationMode };
  return { flow, skippedExpansionUnits };
}
