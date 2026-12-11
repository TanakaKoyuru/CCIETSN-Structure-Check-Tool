// SPDX-License-Identifier: Apache-2.0
export const MXR_LOCAL_STATION_MIN_FIRMWARE = 8;

export function isMXR(modelName?: string): boolean {
  return modelName?.startsWith('MXR') ?? false;
}
