// SPDX-License-Identifier: Apache-2.0
import type { FlowSerializable } from '../types/flow';

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportAsJson(data: FlowSerializable, filename: string) {
  download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), filename);
}

export function exportAsGxWorks3Csv(bytes: ArrayBuffer) {
  download(new Blob([bytes], { type: 'text/csv;charset=utf-16le' }), 'GXWorks3_ConfigInfo.csv');
}

// PNG / SVG エクスポートは後続スプリントで実装予定
